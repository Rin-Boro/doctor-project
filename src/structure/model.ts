import { existsSync } from 'node:fs';
import { join } from 'node:path';
import picomatch from 'picomatch';
import ts from 'typescript';
import { loadConfig, type Kind, type Rule, type StructureConfig } from '../config.js';
import { readText, sourceFiles, TEST_RE, type Context } from '../context.js';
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

export function structure(ctx: Context): Structure | null {
  const key = 'structure';
  if (ctx.cache.has(key)) return ctx.cache.get(key) as Structure | null;

  let result: Structure | null = null;
  const loaded = loadConfig(ctx.root);
  const user = loaded?.config.structure;
  if (user) {
    const base = user.preset ? preset(ctx, user.preset) : null;
    if (user.preset && !base) throw new Error(`Unknown structure preset "${user.preset}"`);
    result = buildStructure(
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
  } else {
    const name = detectPreset(ctx);
    const config = name ? preset(ctx, name) : null;
    if (config) result = buildStructure(ctx, config, false);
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
  if (info.components.length) return 'component';
  if (info.hooks.length) return 'hook';
  return null;
}

export function structureFiles(ctx: Context): string[] {
  return sourceFiles(ctx).filter((f) => !/(^|\/)(node_modules|dist|build)\//.test(f));
}
