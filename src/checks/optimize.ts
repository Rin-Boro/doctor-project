import { posix } from 'node:path';
import ts from 'typescript';
import { projectDeps, readText, type Context } from '../context.js';
import type { Check, Issue } from '../types.js';
import { hasDirective, list, plural } from '../util.js';
import { appFiles, at, calleeName, parse, walk } from './code.js';

const major = (v?: string) => Number(v?.replace(/^[^\d]*/, '').split('.')[0]) || 0;
const isClientFile = (file: string, text: string) =>
  hasDirective(text, 'use client') || (!/(^|\/)app\//.test(file) && /\.[jt]sx$/.test(file));
const react = (ctx: Context) => 'react' in projectDeps(ctx);

// --- heavy libraries pulled into the first load ---------------------------------

// libraries of a few hundred KB that only some screens need
const HEAVY = new Map<string, string>([
  ['recharts', 'charts'],
  ['chart.js', 'charts'],
  ['react-chartjs-2', 'charts'],
  ['apexcharts', 'charts'],
  ['react-apexcharts', 'charts'],
  ['echarts', 'charts'],
  ['echarts-for-react', 'charts'],
  ['@nivo/core', 'charts'],
  ['plotly.js', 'charts'],
  ['react-plotly.js', 'charts'],
  ['monaco-editor', 'code editor'],
  ['@monaco-editor/react', 'code editor'],
  ['codemirror', 'code editor'],
  ['@uiw/react-codemirror', 'code editor'],
  ['@tiptap/react', 'rich text editor'],
  ['quill', 'rich text editor'],
  ['react-quill', 'rich text editor'],
  ['draft-js', 'rich text editor'],
  ['three', '3D'],
  ['@react-three/fiber', '3D'],
  ['@react-three/drei', '3D'],
  ['pixi.js', '2D engine'],
  ['@pixi/react', '2D engine'],
  ['phaser', 'game engine'],
  ['mapbox-gl', 'maps'],
  ['leaflet', 'maps'],
  ['react-leaflet', 'maps'],
  ['pdfjs-dist', 'PDF'],
  ['react-pdf', 'PDF'],
  ['@react-pdf/renderer', 'PDF'],
  ['jspdf', 'PDF'],
  ['xlsx', 'spreadsheets'],
  ['exceljs', 'spreadsheets'],
  ['mermaid', 'diagrams'],
  ['shiki', 'syntax highlighting'],
  ['highlight.js', 'syntax highlighting'],
  ['katex', 'math'],
  ['lottie-web', 'animation'],
  ['lottie-react', 'animation'],
  ['@xyflow/react', 'diagrams'],
  ['reactflow', 'diagrams'],
]);
const ICON_SETS =
  /^(lucide-react|react-icons(\/\w+)?|@heroicons\/react(\/.*)?|@tabler\/icons-react|@phosphor-icons\/react|@mui\/icons-material)$/;

export const heavyClientImports: Check = {
  id: 'heavy-imports',
  heuristic: true,
  level: 'project',
  category: 'performance',
  async run(ctx) {
    if (!react(ctx)) return { status: 'skip', summary: 'Not a React project' };
    const next = 'next' in projectDeps(ctx);
    const byLib = new Map<string, string[]>();
    const icons: Issue[] = [];
    const files = appFiles(ctx);
    // modules something already loads with dynamic() or lazy(): they're split out
    const lazy = new Set<string>();
    for (const f of files)
      for (const m of readText(ctx, f).matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g))
        lazy.add(posix.basename(m[1]).replace(/\.[cm]?[jt]sx?$/, ''));
    for (const f of files) {
      const text = readText(ctx, f);
      if (!/^\s*import\b/m.test(text) || !isClientFile(f, text)) continue;
      if (lazy.has(posix.basename(f).replace(/\.[cm]?[jt]sx?$/, ''))) continue;
      const sf = parse(ctx, f);
      if (!sf) continue;
      for (const s of sf.statements) {
        if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || s.importClause?.isTypeOnly) continue;
        const from = s.moduleSpecifier.text;
        const pkg = from.startsWith('@') ? from.split('/').slice(0, 2).join('/') : from.split('/')[0];
        if ((HEAVY.has(pkg) || HEAVY.has(from)) && !(byLib.get(pkg) ?? []).some((p) => p.startsWith(`${f}:`)))
          byLib.set(pkg, [...(byLib.get(pkg) ?? []), at(sf, s)]);
        const ns = s.importClause?.namedBindings;
        if (ICON_SETS.test(from) && ns && ts.isNamespaceImport(ns))
          icons.push({ file: at(sf, s), message: `import * from ${from} pulls in every icon: import the ones you use by name` });
      }
    }
    const loader = next ? 'next/dynamic' : 'React.lazy';
    const issues: Issue[] = [
      ...[...byLib].map(([lib, places]) => ({
        file: places[0],
        message: `${lib} (${HEAVY.get(lib)}) is in the bundle of ${plural(places.length, 'file')}: load the component that uses it with ${loader}`,
      })),
      ...icons,
    ];
    if (!issues.length) return { status: 'ok', summary: 'No heavy libraries loaded up front' };
    return {
      status: 'warn',
      summary: `${plural(byLib.size, 'heavy library')} loaded up front${icons.length ? `, ${plural(icons.length, 'whole icon set')}` : ''}`,
      issues,
      advice: byLib.size
        ? `Load ${list([...byLib.keys()])} with ${loader} so they download only on the screens that use them`
        : 'Import icons by name',
      minutes: 10 * Math.min(issues.length, 8),
      score: Math.max(0.4, 1 - byLib.size * 0.1 - icons.length * 0.1),
    };
  },
};

// --- barrel files ----------------------------------------------------------------

export const barrels: Check = {
  id: 'barrels',
  level: 'project',
  category: 'performance',
  async run(ctx) {
    const files = appFiles(ctx);
    const found: { file: string; count: number; users: number }[] = [];
    for (const f of files) {
      if (!/(^|\/)index\.[cm]?[jt]sx?$/.test(f)) continue;
      const text = readText(ctx, f);
      const reexports = (text.match(/^\s*export\s+(\*|\{[^}]*\})\s+from\s+['"]/gm) ?? []).length;
      const other = text
        .split('\n')
        .filter((l) => l.trim() && !/^\s*(export\s+(\*|\{[^}]*\}|type\s+\{[^}]*\})\s+from|\/\/|\/\*|\*)/.test(l)).length;
      if (reexports >= 8 && other <= 2) found.push({ file: f, count: reexports, users: 0 });
    }
    if (!found.length) return { status: 'ok', summary: 'No big barrel files' };
    // how many files import through each barrel
    for (const f of files) {
      const text = readText(ctx, f);
      for (const b of found) {
        const dir = posix.dirname(b.file);
        const name = posix.basename(dir);
        if (f !== b.file && new RegExp(`from\\s+['"][^'"]*/${name}(/index)?['"]`).test(text)) b.users++;
      }
    }
    const used = found.filter((b) => b.users >= 3).sort((a, b) => b.users - a.users);
    if (!used.length) return { status: 'ok', summary: 'Barrel files are barely used' };
    return {
      status: used.some((b) => b.count >= 20) ? 'warn' : 'ok',
      summary: `${plural(used.length, 'barrel file')} re-exporting ${used.reduce((s, b) => s + b.count, 0)} modules`,
      issues: used.map((b) => ({
        file: b.file,
        message: `re-exports ${b.count} modules, imported in ${b.users} files: each import loads all of them in dev and can defeat tree-shaking`,
      })),
      advice: `Import straight from the module instead of ${used[0].file}${'next' in projectDeps(ctx) ? ', or list the folder in experimental.optimizePackageImports' : ''}`,
      minutes: 20,
      score: 0.8,
    };
  },
};

// --- Next.js fetch without caching ---------------------------------------------

export const nextFetchCache: Check = {
  id: 'next-fetch-cache',
  heuristic: true,
  level: 'project',
  category: 'performance',
  async run(ctx) {
    const nextVersion = projectDeps(ctx).next;
    // before 15, fetch in server components was cached unless told otherwise
    if (!nextVersion || major(nextVersion) < 15) return { status: 'skip', summary: 'Needs Next.js 15 or newer' };
    const issues: Issue[] = [];
    for (const f of appFiles(ctx)) {
      if (!/(^|\/)app\//.test(f) || /(^|\/)route\.[jt]s$/.test(f)) continue;
      const text = readText(ctx, f);
      if (
        !/\bfetch\(/.test(text) ||
        isClientFile(f, text) ||
        /export\s+const\s+(revalidate|fetchCache|dynamic)\b/.test(text) ||
        /['"]use cache['"]/.test(text)
      )
        continue;
      const sf = parse(ctx, f);
      if (!sf) continue;
      walk(sf, (n) => {
        if (!ts.isCallExpression(n) || calleeName(n) !== 'fetch' || !ts.isIdentifier(n.expression)) return;
        const opts = n.arguments[1];
        const cached =
          opts && ts.isObjectLiteralExpression(opts) && opts.properties.some((p) => p.name && /^(cache|next)$/.test(p.name.getText(sf)));
        // a request to your own api or with a body is usually meant to run every time
        if (cached || (opts && !ts.isObjectLiteralExpression(opts))) return;
        if (opts && ts.isObjectLiteralExpression(opts) && opts.properties.some((p) => p.name && /^(method|body)$/.test(p.name.getText(sf))))
          return;
        issues.push({ file: at(sf, n), message: 'fetch without cache options: since Next 15 it runs on every request' });
      });
    }
    if (!issues.length) return { status: 'ok', summary: 'Server fetches say how long to cache' };
    return {
      status: issues.length > 2 ? 'warn' : 'ok',
      summary: `${plural(issues.length, 'server fetch')} with no caching`,
      issues,
      advice: "Add next: { revalidate: 3600 } (or cache: 'force-cache') to fetches whose data doesn't change per request",
      minutes: 3 * Math.min(issues.length, 10),
      score: Math.max(0.5, 1 - issues.length * 0.05),
    };
  },
};

// --- memo and context undone by a new object every render -------------------------

const fresh = (e: ts.Expression | undefined) =>
  Boolean(e && (ts.isObjectLiteralExpression(e) || ts.isArrayLiteralExpression(e) || ts.isArrowFunction(e) || ts.isFunctionExpression(e)));

export const memoBreakers: Check = {
  id: 'memo-breakers',
  heuristic: true,
  level: 'project',
  category: 'performance',
  async run(ctx) {
    if (!react(ctx)) return { status: 'skip', summary: 'Not a React project' };
    const files = appFiles(ctx).filter((f) => /\.[jt]sx$/.test(f));
    // components wrapped in memo, by name
    const memoized = new Set<string>();
    for (const f of files) {
      const text = readText(ctx, f);
      for (const m of text.matchAll(/(?:const|let)\s+([A-Z]\w*)\s*=\s*(?:React\.)?memo\(/g)) memoized.add(m[1]);
      for (const m of text.matchAll(/export\s+default\s+(?:React\.)?memo\(\s*([A-Z]\w*)/g)) memoized.add(m[1]);
    }
    const issues: Issue[] = [];
    for (const f of files) {
      const text = readText(ctx, f);
      if (!/value=\{\{|Provider|<[A-Z]/.test(text)) continue;
      const sf = parse(ctx, f);
      if (!sf) continue;
      walk(sf, (n) => {
        if (!ts.isJsxSelfClosingElement(n) && !ts.isJsxOpeningElement(n)) return;
        const tag = n.tagName.getText(sf);
        const provider = /\.Provider$|Context$/.test(tag);
        if (!provider && !memoized.has(tag)) return;
        for (const a of n.attributes.properties) {
          if (!ts.isJsxAttribute(a) || !a.initializer || !ts.isJsxExpression(a.initializer)) continue;
          const name = a.name.getText(sf);
          if (
            provider
              ? name !== 'value' || !fresh(a.initializer.expression)
              : !fresh(a.initializer.expression) || /^(children|key|className|style)$/.test(name)
          )
            continue;
          issues.push({
            file: at(sf, a),
            message: provider
              ? `<${tag} value={...}> builds a new object every render: every component reading this context re-renders; wrap it in useMemo`
              : `<${tag} ${name}={...}> gets a new ${ts.isArrowFunction(a.initializer.expression!) || ts.isFunctionExpression(a.initializer.expression!) ? 'function' : 'object'} every render, so memo never skips: useCallback / useMemo it`,
          });
          break;
        }
      });
    }
    if (!issues.length) return { status: 'ok', summary: 'memo and context values are stable' };
    return {
      status: issues.length > 2 ? 'warn' : 'ok',
      summary: `${plural(issues.length, 'prop')} that defeat memo or re-render a whole context`,
      issues,
      advice: `Keep context values and props of memo components stable with useMemo / useCallback, starting with ${issues[0].file}`,
      minutes: 5 * Math.min(issues.length, 10),
      score: Math.max(0.5, 1 - issues.length * 0.05),
    };
  },
};

// --- GraphQL field resolvers that query once per parent -------------------------

const DB_CALL = /^(findById|findOne|findUnique|findFirst|findMany|find|findAll|findByPk|count|aggregate|query)$/;
const ROOT_TYPES = /^(Query|Mutation|Subscription)$/;

export const graphqlNPlusOne: Check = {
  id: 'graphql-n-plus-one',
  heuristic: true,
  level: 'project',
  category: 'performance',
  async run(ctx) {
    const deps = projectDeps(ctx);
    if (!Object.keys(deps).some((d) => /graphql|apollo|type-graphql|@nestjs\/graphql|pothos|nexus/.test(d)))
      return { status: 'skip', summary: 'No GraphQL server' };
    if ('dataloader' in deps || '@pothos/plugin-dataloader' in deps) return { status: 'ok', summary: 'DataLoader batches field lookups' };
    const issues: Issue[] = [];
    for (const f of appFiles(ctx)) {
      const text = readText(ctx, f);
      if (!/FieldResolver|ResolveField|resolvers|Resolvers/.test(text)) continue;
      const sf = parse(ctx, f);
      if (!sf) continue;
      const dbIn = (body: ts.Node) => {
        let hit: ts.Node | undefined;
        walk(body, (n) => {
          if (!hit && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && DB_CALL.test(n.expression.name.text))
            hit = n;
        });
        return hit;
      };
      walk(sf, (n) => {
        // type-graphql and Nest: @FieldResolver() / @ResolveField() methods
        if (
          ts.isMethodDeclaration(n) &&
          n.body &&
          ts.getDecorators(n)?.some((d) => /^(FieldResolver|ResolveField)\b/.test(d.expression.getText(sf)))
        ) {
          const hit = dbIn(n.body);
          if (hit)
            issues.push({
              file: at(sf, hit),
              message: `${n.name.getText(sf)} runs a query for every parent in a list: batch it with DataLoader`,
            });
        }
        // resolver maps: { Player: { guild: (parent) => db.guild.findUnique(...) } }
        if (
          ts.isPropertyAssignment(n) &&
          ts.isObjectLiteralExpression(n.initializer) &&
          /^[A-Z]\w*$/.test(n.name.getText(sf)) &&
          !ROOT_TYPES.test(n.name.getText(sf))
        ) {
          const parentMap = n.parent;
          if (!ts.isObjectLiteralExpression(parentMap) || !parentMap.properties.some((p) => p.name && ROOT_TYPES.test(p.name.getText(sf))))
            return;
          for (const field of n.initializer.properties) {
            const fn = ts.isPropertyAssignment(field) ? field.initializer : ts.isMethodDeclaration(field) ? field : undefined;
            if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn)) || !fn.body) continue;
            const hit = dbIn(fn.body);
            if (hit)
              issues.push({
                file: at(sf, hit),
                message: `${n.name.getText(sf)}.${field.name!.getText(sf)} runs a query for every parent in a list: batch it with DataLoader`,
              });
          }
        }
      });
    }
    if (!issues.length) return { status: 'ok', summary: 'No field resolvers querying per item' };
    return {
      status: 'warn',
      summary: `${plural(issues.length, 'field resolver')} with a query per parent (N+1)`,
      issues,
      advice: 'Batch field lookups with DataLoader: one query per request instead of one per item',
      command: `${ctx.pm === 'npm' ? 'npm install' : `${ctx.pm} add`} dataloader`,
      minutes: 15 * Math.min(issues.length, 6),
      score: Math.max(0.4, 1 - issues.length * 0.1),
    };
  },
};
