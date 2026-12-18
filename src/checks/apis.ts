import { join, relative } from 'node:path';
import ts from 'typescript';
import { installed, projectDeps, readText, type Context } from '../context.js';
import type { Check, Issue } from '../types.js';
import { list, plural } from '../util.js';
import { appFiles, at, parse, walk } from './code.js';

// --- anything marked @deprecated, as the editor strikes it through -------------

interface Use {
  name: string;
  reason: string;
  places: string[];
}

const TIME_LIMIT = 120_000;

function configs(ctx: Context): string[] {
  const all = ctx.files.filter((f) => /(^|\/)tsconfig\.json$/.test(f));
  return all.length ? all : [];
}

function program(configFile: string): ts.Program | null {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    configFile,
    { noEmit: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  );
  if (!parsed) return null;
  return ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true, skipLibCheck: true } });
}

const isDeprecated = (decl: ts.Node | undefined): decl is ts.Declaration =>
  Boolean(decl && ts.getJSDocDeprecatedTag(decl as ts.Declaration));

function reasonOf(decl: ts.Declaration): string {
  const tag = ts.getJSDocDeprecatedTag(decl);
  return (ts.getTextOfJSDocComment(tag?.comment) ?? '')
    .replace(/\{@link(?:code|plain)?\s+([^}|\s]+)[^}]*\}/g, '$1')
    .replace(/(^|\n)\s*\*\s?/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// "node_modules/@types/node/url".parse → url.parse, React.FormEvent stays
function displayName(checker: ts.TypeChecker, symbol: ts.Symbol): string {
  const full = checker.getFullyQualifiedName(symbol);
  return full
    .replace(/^"([^"]+)"\./, (_, mod: string) => {
      const pkg = mod.split('node_modules/').pop()!.split('/');
      const name = mod.includes('node_modules/') ? (pkg[0].startsWith('@') ? pkg.slice(0, 2).join('/') : pkg[0]) : pkg.pop()!;
      return `${name.replace(/^@types\//, '')}.`;
    })
    .replace(/^__global\./, '');
}

// what this identifier points at, if that is deprecated; overloads count only when the chosen one is
function deprecatedTarget(checker: ts.TypeChecker, id: ts.Identifier): { symbol: ts.Symbol; decl: ts.Declaration } | null {
  let symbol = checker.getSymbolAtLocation(id);
  // <Button onClick> and { option: x }: the prop as the component or the function declares it
  const p = id.parent;
  const options =
    ts.isPropertyAssignment(p) && p.name === id && (ts.isCallExpression(p.parent.parent) || ts.isNewExpression(p.parent.parent));
  const holder = ts.isJsxAttribute(p) && p.name === id ? p.parent : options ? p.parent : undefined;
  if (holder) symbol = checker.getContextualType(holder as ts.Expression)?.getProperty(id.text) ?? symbol;
  if (!symbol) return null;
  if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const decls = symbol.declarations ?? [];
  if (!decls.some(isDeprecated)) return null;
  if (decls.every(isDeprecated)) return { symbol, decl: decls[0] };
  // a prop merged from several types (DOM attributes & the library's own): the library's word wins
  if (symbol.flags & ts.SymbolFlags.Property) return { symbol, decl: symbol.declarations!.find(isDeprecated)! };
  let call: ts.Node = id;
  if (ts.isPropertyAccessExpression(call.parent) && call.parent.name === call) call = call.parent;
  if ((ts.isCallExpression(call.parent) || ts.isNewExpression(call.parent)) && call.parent.expression === call) {
    const sig = checker.getResolvedSignature(call.parent);
    return isDeprecated(sig?.declaration) ? { symbol, decl: sig.declaration } : null;
  }
  return null;
}

const DECLARES: ((n: ts.Node) => boolean)[] = [
  ts.isVariableDeclaration,
  ts.isFunctionDeclaration,
  ts.isClassDeclaration,
  ts.isInterfaceDeclaration,
  ts.isTypeAliasDeclaration,
  ts.isMethodDeclaration,
  ts.isPropertyDeclaration,
  ts.isPropertySignature,
  ts.isMethodSignature,
  ts.isParameter,
  ts.isEnumMember,
  ts.isImportSpecifier,
  ts.isImportClause,
  ts.isExportSpecifier,
];

export async function deprecatedUses(ctx: Context): Promise<{ uses: Use[]; complete: boolean }> {
  const wanted = new Set(appFiles(ctx));
  const uses = new Map<string, Use>();
  const started = Date.now();
  const done = new Set<string>();
  let complete = true;
  // the deepest tsconfig first: in a monorepo each app has its own paths and libs
  for (const config of configs(ctx).sort((a, b) => b.split('/').length - a.split('/').length)) {
    const prog = program(join(ctx.root, config));
    if (!prog) continue;
    const checker = prog.getTypeChecker();
    for (const sf of prog.getSourceFiles()) {
      const file = relative(ctx.root, sf.fileName).replace(/\\/g, '/');
      if (!wanted.has(file) || done.has(file)) continue;
      if (Date.now() - started > TIME_LIMIT) {
        complete = false;
        break;
      }
      done.add(file);
      // checking takes seconds; let timers and output breathe between files
      await new Promise((r) => setImmediate(r));
      walk(sf, (n) => {
        if (!ts.isIdentifier(n)) return;
        const p = n.parent;
        // the declaration itself, or an import line: the use further down is what counts
        if (DECLARES.some((is) => is(p)) && (p as ts.NamedDeclaration).name === n) return;
        const hit = deprecatedTarget(checker, n);
        if (!hit) return;
        const tag = ts.isJsxAttribute(n.parent) ? n.parent.parent.parent.tagName.getText(sf) : undefined;
        const name = tag ? `<${tag} ${n.text}>` : displayName(checker, hit.symbol);
        let use = uses.get(name);
        if (!use) {
          use = { name, reason: reasonOf(hit.decl), places: [] };
          uses.set(name, use);
        }
        use.places.push(at(sf, n).replace(sf.fileName, file));
      });
    }
    if (!complete) break;
  }
  return { uses: [...uses.values()].sort((a, b) => b.places.length - a.places.length), complete };
}

export const deprecatedApis: Check = {
  id: 'deprecated-apis',
  level: 'project',
  category: 'dependencies',
  slow: true,
  async run(ctx) {
    if (!ctx.typescript || !configs(ctx).length) return { status: 'skip', summary: 'Needs a TypeScript project' };
    if (!installed(ctx)) return { status: 'skip', summary: 'Needs installed dependencies to read their types' };
    const { uses, complete } = await deprecatedUses(ctx);
    const scope = complete ? '' : ' (stopped early, the project is big)';
    if (!uses.length) return { status: 'ok', summary: `No deprecated APIs in use${scope}` };
    const count = uses.reduce((s, u) => s + u.places.length, 0);
    const issues: Issue[] = uses.map((u) => ({
      file: u.places[0],
      message: `${u.name} is deprecated${u.reason ? `: ${u.reason.length > 140 ? `${u.reason.slice(0, 137)}…` : u.reason}` : ''}${u.places.length > 1 ? ` (${u.places.length} places)` : ''}`,
    }));
    return {
      status: 'warn',
      summary: `${plural(uses.length, 'deprecated API')} used in ${plural(count, 'place')}${scope}`,
      issues,
      advice: `Move off deprecated APIs before the next major removes them, starting with ${uses[0].name}`,
      minutes: 5 * Math.min(count, 20),
      score: Math.max(0.4, 1 - uses.length * 0.05),
    };
  },
};

// --- what TypeScript doesn't flag: removed or ignored by the framework --------------

const major = (v?: string) => Number(v?.replace(/^[^\d]*/, '').split('.')[0]) || 0;
const IN_APP_DIR = /(^|\/)app\//;
const REACT_DOM_REMOVED = /^(render|hydrate|unmountComponentAtNode|findDOMNode|unstable_renderSubtreeIntoContainer)$/;

export const legacyApis: Check = {
  id: 'legacy-apis',
  level: 'project',
  category: 'dependencies',
  async run(ctx) {
    const deps = projectDeps(ctx);
    const react = major(deps.react);
    const next = 'next' in deps;
    const files = appFiles(ctx);
    if (!files.length) return { status: 'skip', summary: 'No source files' };
    const issues: Issue[] = [];
    for (const f of files) {
      const text = readText(ctx, f);
      if (!/Buffer|defaultProps|next\/|react-dom|getServerSideProps|getStaticProps|legacyBehavior|propTypes/.test(text)) continue;
      const sf = parse(ctx, f);
      if (!sf) continue;
      const appDir = next && IN_APP_DIR.test(f);
      for (const s of sf.statements) {
        if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
        const from = s.moduleSpecifier.text;
        if (appDir && from === 'next/router')
          issues.push({ file: at(sf, s), message: 'next/router in the app router: it throws there, use next/navigation' });
        if (next && from === 'next/legacy/image') issues.push({ file: at(sf, s), message: 'next/legacy/image: switch to next/image' });
        if (
          react >= 18 &&
          /^react-dom(\/client)?$/.test(from) &&
          s.importClause?.namedBindings &&
          ts.isNamedImports(s.importClause.namedBindings)
        ) {
          for (const el of s.importClause.namedBindings.elements)
            if (REACT_DOM_REMOVED.test(el.name.text))
              issues.push({
                file: at(sf, el),
                message: `${el.name.text} from react-dom ${react >= 19 ? 'is gone in React 19' : 'is deprecated'}: use createRoot / hydrateRoot`,
              });
        }
      }
      walk(sf, (n) => {
        if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'Buffer')
          issues.push({ file: at(sf, n), message: 'new Buffer() is deprecated and unsafe: use Buffer.from or Buffer.alloc' });
        // Card.defaultProps = {...} on a function component: React 19 ignores it
        if (
          react >= 19 &&
          ts.isBinaryExpression(n) &&
          n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(n.left) &&
          /^(defaultProps|propTypes)$/.test(n.left.name.text) &&
          /^[A-Z]/.test(n.left.expression.getText(sf)) &&
          !/class\s+\w+\s+extends\s+(React\.)?(Pure)?Component/.test(text)
        ) {
          issues.push({
            file: at(sf, n),
            message:
              n.left.name.text === 'defaultProps'
                ? `${n.left.getText(sf)} is ignored in React 19: use default values in the parameters`
                : `${n.left.getText(sf)} is ignored in React 19: TypeScript types do the job`,
          });
        }
        if (appDir && (ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n)) && n.name && ts.isIdentifier(n.name)) {
          if (/^(getServerSideProps|getStaticProps|getStaticPaths|getInitialProps)$/.test(n.name.text))
            issues.push({
              file: at(sf, n),
              message: `${n.name.text} does nothing in the app router: fetch in the server component instead`,
            });
        }
        if (next && ts.isJsxAttribute(n) && n.name.getText(sf) === 'legacyBehavior')
          issues.push({ file: at(sf, n), message: 'Link legacyBehavior is deprecated: put the props on Link itself' });
      });
    }
    if (!issues.length) return { status: 'ok', summary: 'No removed or ignored framework APIs' };
    const broken = issues.filter((i) => /does nothing|is ignored|is gone|it throws/.test(i.message));
    return {
      status: broken.length ? 'error' : 'warn',
      summary: `${plural(issues.length, 'outdated API')}${broken.length ? `, ${broken.length} that no longer work` : ''}`,
      issues,
      advice: `Update outdated framework APIs: ${list([...new Set(issues.map((i) => i.message.split(':')[0]))], 3)}`,
      minutes: 5 * Math.min(issues.length, 20),
      score: Math.max(0, 1 - broken.length * 0.2 - (issues.length - broken.length) * 0.05),
    };
  },
};
