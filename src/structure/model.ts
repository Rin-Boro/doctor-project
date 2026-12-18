import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import picomatch from 'picomatch';
import ts from 'typescript';
import { loadConfig, type Kind, type Rule, type StructureConfig } from '../config.js';
import { frameworksOf, readJson, readText, sourceFiles, TEST_RE, type Context, type PackageJson } from '../context.js';
import { detectPreset, preset } from './presets.js';

export interface Structure {
  preset: string | null;
  // true when the rules come from the user's config, not a guessed preset
  explicit: boolean;
  config: StructureConfig;
  layers: string[];
  rules: Rule[];
  layerOf(file: string): string | null;
  isRoute(file: string): boolean;
  baseOf(layer: string): string;
}

const asArray = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

// "src/{components,ui}/**" -> "src/components"
export function globBase(glob: string): string {
  const first = glob.replace(/\{([^,}]*)[^}]*\}/g, '$1');
  return picomatch.scan(first).base;
}

export function buildStructure(ctx: Context, config: StructureConfig, explicit: boolean): Structure {
  let layers = Object.entries(config.layers ?? {}).map(([name, globs]) => ({ name, globs: asArray(globs) }));
  if (!explicit) {
    // a guessed preset only talks about folders the project actually has
    layers = layers.filter((l) => l.globs.some((g) => existsSync(join(ctx.root, globBase(g)))));
  }
  const names = new Set(layers.map((l) => l.name));
  const matchers = layers.map((l) => ({ name: l.name, match: picomatch(l.globs, { dot: true }) }));
  const routeMatch = config.routes?.length ? picomatch(config.routes, { dot: true }) : () => false;

  const rules = (config.rules ?? []).flatMap((rule): Rule[] => {
    if (explicit) return [rule];
    if ('kind' in rule) {
      // no hooks/ folder means the project hasn't picked a home for hooks, so don't push one
      if (!names.has(rule.in[0])) return [];
      return [{ ...rule, in: rule.in.filter((l) => names.has(l)) }];
    }
    if ('from' in rule) {
      const deny = rule.deny.filter((l) => names.has(l));
      return names.has(rule.from) && deny.length ? [{ ...rule, deny }] : [];
    }
    if ('slices' in rule) return names.has(rule.slices) ? [rule] : [];
    return [rule];
  });

  return {
    preset: config.preset ?? null,
    explicit,
    config,
    layers: layers.map((l) => l.name),
    rules,
    layerOf: (file) => matchers.find((m) => m.match(file))?.name ?? null,
    isRoute: (file) => routeMatch(file),
    baseOf: (layer) => globBase(asArray(config.layers?.[layer])[0] ?? layer),
  };
}

// the config file, or the preset that fits the stack
function single(ctx: Context): Structure | null {
  const loaded = loadConfig(ctx.root);
  const user = loaded?.config.structure;
  if (user) {
    const base = user.preset ? preset(ctx, user.preset) : null;
    if (user.preset && !base) throw new Error(`Unknown structure preset "${user.preset}"`);
    return buildStructure(
      ctx,
      {
        ...base,
        ...user,
        layers: { ...base?.layers, ...user.layers },
        routes: user.routes ?? base?.routes,
        rules: [...(base?.rules ?? []), ...(user.rules ?? [])],
      },
      true,
    );
  }
  const name = detectPreset(ctx);
  const config = name ? preset(ctx, name) : null;
  return config ? buildStructure(ctx, config, false) : null;
}

function workspaceGlobs(ctx: Context): string[] {
  const ws = ctx.pkg?.workspaces;
  const globs = Array.isArray(ws) ? ws : (ws?.packages ?? []);
  const pnpm = join(ctx.root, 'pnpm-workspace.yaml');
  if (existsSync(pnpm)) {
    for (const m of readFileSync(pnpm, 'utf8').matchAll(/^\s*-\s*['"]?([^'"#\n]+?)['"]?\s*$/gm)) globs.push(m[1]);
  }
  return globs.filter((g) => !g.startsWith('!'));
}

// a workspace seen as a project of its own: its package.json, its files, its folders
function subContext(ctx: Context, dir: string): Context {
  const pkg = readJson<PackageJson>(join(ctx.root, dir, 'package.json'));
  const files = ctx.files.filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1));
  return { ...ctx, root: join(ctx.root, dir), pkg, frameworks: frameworksOf(pkg), files, cache: new Map() };
}

// "ui" in apps/web becomes "web/ui", and every path gets the apps/web/ prefix
function scoped(s: Structure, dir: string): Structure {
  const name = posix.basename(dir);
  const rename = (layer: string) => `${name}/${layer}`;
  const inner = (file: string) => (file.startsWith(`${dir}/`) ? file.slice(dir.length + 1) : null);
  return {
    ...s,
    preset: `${name}: ${s.preset}`,
    layers: s.layers.map(rename),
    rules: s.rules.map((r): Rule => {
      if ('kind' in r) return { ...r, in: r.in.map(rename) };
      if ('from' in r) return { from: rename(r.from), deny: r.deny.map(rename) };
      if ('slices' in r) return { slices: rename(r.slices) };
      return { ...r, files: `${dir}/${r.files}` };
    }),
    layerOf: (file) => {
      const f = inner(file);
      const layer = f && s.layerOf(f);
      return layer ? rename(layer) : null;
    },
    isRoute: (file) => {
      const f = inner(file);
      return f ? s.isRoute(f) : false;
    },
    baseOf: (layer) => `${dir}/${s.baseOf(layer.slice(name.length + 1))}`,
  };
}

function merged(parts: Structure[]): Structure {
  const owner = (layer: string) => parts.find((p) => p.layers.includes(layer));
  return {
    preset: parts.map((p) => p.preset).join(', '),
    explicit: parts.some((p) => p.explicit),
    config: {
      unknownDirs: parts.some((p) => p.explicit && p.config.unknownDirs !== false),
      ignoreDirs: parts.flatMap((p) => p.config.ignoreDirs ?? []),
    },
    layers: parts.flatMap((p) => p.layers),
    rules: parts.flatMap((p) => p.rules),
    layerOf: (file) => parts.map((p) => p.layerOf(file)).find(Boolean) ?? null,
    isRoute: (file) => parts.some((p) => p.isRoute(file)),
    baseOf: (layer) => owner(layer)?.baseOf(layer) ?? layer,
  };
}

export function structure(ctx: Context): Structure | null {
  const key = 'structure';
  if (ctx.cache.has(key)) return ctx.cache.get(key) as Structure | null;

  let result = single(ctx);
  // a monorepo root rarely has components of its own; each app has its own stack and layout
  if (!result && ctx.monorepo) {
    const match = picomatch(workspaceGlobs(ctx));
    const dirs = ctx.files
      .filter((f) => f.endsWith('/package.json') && !f.includes('node_modules/'))
      .map((f) => posix.dirname(f))
      .filter((d) => match(d));
    const parts = dirs.flatMap((dir) => {
      const s = single(subContext(ctx, dir));
      return s ? [scoped(s, dir)] : [];
    });
    if (parts.length) result = merged(parts);
  }
  ctx.cache.set(key, result);
  return result;
}

export interface FileInfo {
  components: string[];
  hooks: string[];
  defaultExport: string | null;
}

const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const HOOK = /^use[A-Z0-9]/;

function hasJsx(node: ts.Node): boolean {
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return true;
  return ts.forEachChild(node, hasJsx) ?? false;
}

function isExported(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);
}

function isDefault(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false);
}

// arrow functions, function expressions, memo(...)/forwardRef(...) wrappers
function isFunctionLike(init: ts.Expression | undefined): boolean {
  if (!init) return false;
  return ts.isArrowFunction(init) || ts.isFunctionExpression(init) || ts.isCallExpression(init) || ts.isClassExpression(init);
}

export function fileInfo(ctx: Context, file: string): FileInfo {
  const key = `info:${file}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key) as FileInfo;

  const text = readText(ctx, file);
  const kind = file.endsWith('x')
    ? ts.ScriptKind.TSX
    : file.endsWith('.js') || file.endsWith('.mjs')
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const jsx = hasJsx(sf);

  const functions = new Set<string>();
  const exported: string[] = [];
  let defaultExport: string | null = null;

  for (const st of sf.statements) {
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) {
      functions.add(st.name.text);
      if (isExported(st)) {
        if (isDefault(st)) defaultExport = st.name.text;
        else exported.push(st.name.text);
      }
    } else if (ts.isFunctionDeclaration(st) && isDefault(st)) {
      defaultExport = 'default';
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !isFunctionLike(d.initializer)) continue;
        functions.add(d.name.text);
        if (isExported(st)) exported.push(d.name.text);
      }
    } else if (ts.isExportAssignment(st) && !st.isExportEquals) {
      defaultExport = ts.isIdentifier(st.expression) ? st.expression.text : 'default';
    } else if (
      ts.isExportDeclaration(st) &&
      !st.isTypeOnly &&
      !st.moduleSpecifier &&
      st.exportClause &&
      ts.isNamedExports(st.exportClause)
    ) {
      for (const el of st.exportClause.elements) {
        if (el.isTypeOnly) continue;
        const local = (el.propertyName ?? el.name).text;
        if (el.name.text === 'default') defaultExport = local;
        else if (functions.has(local)) exported.push(el.name.text);
      }
    }
  }

  const info: FileInfo = {
    components: jsx ? exported.filter((n) => PASCAL.test(n)) : [],
    hooks: exported.filter((n) => HOOK.test(n)),
    defaultExport,
  };
  // a named default export counts too; anonymous ones are usually routes
  if (jsx && defaultExport && defaultExport !== 'default' && PASCAL.test(defaultExport)) info.components.push(defaultExport);
  ctx.cache.set(key, info);
  return info;
}

export function kindOf(ctx: Context, s: Structure, file: string): Kind | null {
  if (TEST_RE.test(file) || /\.(stories|story)\.[jt]sx?$/.test(file)) return null;
  if (s.isRoute(file)) return 'page';
  const info = fileInfo(ctx, file);
  // a context module (GameProvider + useGame) is wiring, not UI: context/ or lib/ is a fine home for it
  if (info.components.length && info.components.every((c) => /(Provider|Context)$/.test(c))) return null;
  if (info.components.length) return 'component';
  if (info.hooks.length) return 'hook';
  return null;
}

export function structureFiles(ctx: Context): string[] {
  return sourceFiles(ctx).filter((f) => !/(^|\/)(node_modules|dist|build)\//.test(f));
}
