import { posix } from 'node:path';
import ts from 'typescript';
import { readText, sourceFiles, TEST_RE, type Context } from '../context.js';
import type { Check, Issue } from '../types.js';
import { plural } from '../util.js';

const KINDS: Record<string, ts.ScriptKind> = { '.tsx': ts.ScriptKind.TSX, '.jsx': ts.ScriptKind.JSX, '.js': ts.ScriptKind.JSX };

export function parse(ctx: Context, file: string): ts.SourceFile | null {
  const key = `ast:${file}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key) as ts.SourceFile | null;
  const text = readText(ctx, file);
  const sf = text ? ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, KINDS[posix.extname(file)] ?? ts.ScriptKind.TS) : null;
  ctx.cache.set(key, sf);
  return sf;
}

export const appFiles = (ctx: Context) =>
  sourceFiles(ctx).filter((f) => !TEST_RE.test(f) && !/(^|\/)(scripts|seed|migrations?|e2e|docs)\//.test(f));

export const lineOf = (sf: ts.SourceFile, node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
export const at = (sf: ts.SourceFile, node: ts.Node) => `${sf.fileName}:${lineOf(sf, node)}`;

export function walk(node: ts.Node, visit: (n: ts.Node) => void) {
  visit(node);
  node.forEachChild((c) => walk(c, visit));
}

export const calleeName = (call: ts.CallExpression) => {
  const e = call.expression;
  return ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : '';
};

// --- render loops -----------------------------------------------------------

type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

function componentName(fn: Fn): string | undefined {
  if (ts.isFunctionDeclaration(fn)) return fn.name?.text;
  const parent = fn.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  // memo(function Card() {}), forwardRef((props) => ...) assigned to a const
  if (ts.isCallExpression(parent) && ts.isVariableDeclaration(parent.parent) && ts.isIdentifier(parent.parent.name))
    return parent.parent.name.text;
  if (ts.isFunctionExpression(fn) && fn.name) return fn.name.text;
  return undefined;
}

const isComponentName = (n?: string): n is string => Boolean(n && /^[A-Z][A-Za-z0-9]*$/.test(n));

// state setters from const [x, setX] = useState(...)
function setters(body: ts.Node): Map<string, string> {
  const out = new Map<string, string>();
  for (const stmt of ts.isBlock(body) ? body.statements : []) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const d of stmt.declarationList.declarations) {
      if (!d.initializer || !ts.isCallExpression(d.initializer) || !/^use(State|Reducer)$/.test(calleeName(d.initializer))) continue;
      if (!ts.isArrayBindingPattern(d.name)) continue;
      const [value, setter] = d.name.elements;
      if (setter && ts.isBindingElement(setter) && ts.isIdentifier(setter.name)) {
        const v = value && ts.isBindingElement(value) && ts.isIdentifier(value.name) ? value.name.text : '';
        out.set(setter.name.text, v);
      }
    }
  }
  return out;
}

const exits = (n: ts.Node): boolean => {
  if (ts.isReturnStatement(n) || ts.isThrowStatement(n)) return true;
  if (ts.isFunctionLike(n)) return false;
  return ts.forEachChild(n, exits) ?? false;
};

// a call that runs every time the enclosing function does: not behind if, &&, ?:, a loop, a nested function or an early return
function unconditional(node: ts.Node, stop: ts.Node): boolean {
  for (let child: ts.Node = node, n = node.parent; n && child !== stop; child = n, n = n.parent) {
    // if (done) return; above the call means it only runs sometimes
    if (ts.isBlock(n) || ts.isSourceFile(n)) {
      for (const st of n.statements) {
        if (st === child) break;
        if (ts.isIfStatement(st) && exits(st)) return false;
      }
    }
    if (n === stop) break;
    if (
      ts.isIfStatement(n) ||
      ts.isConditionalExpression(n) ||
      ts.isSwitchStatement(n) ||
      ts.isTryStatement(n) ||
      ts.isIterationStatement(n, false) ||
      ts.isFunctionLike(n) ||
      (ts.isBinaryExpression(n) &&
        [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(
          n.operatorToken.kind,
        ))
    ) {
      return false;
    }
  }
  return true;
}

function renderLoops(sf: ts.SourceFile, issues: Issue[]) {
  walk(sf, (node) => {
    if (!(ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) || !node.body) return;
    const name = componentName(node);
    if (!isComponentName(name) || !ts.isBlock(node.body)) return;
    const body = node.body;
    const sets = setters(body);

    for (const stmt of body.statements) {
      // setX(...) right in the component body: every render schedules another one
      if (ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression) && sets.has(calleeName(stmt.expression))) {
        issues.push({ file: at(sf, stmt), message: `${name} calls ${calleeName(stmt.expression)}() while rendering: endless re-renders` });
      }
    }

    walk(body, (n) => {
      if (!ts.isCallExpression(n) || !/^use(Layout)?Effect$/.test(calleeName(n))) return;
      const [effect, deps] = n.arguments;
      if (!effect || !(ts.isArrowFunction(effect) || ts.isFunctionExpression(effect))) return;
      const depNames = deps && ts.isArrayLiteralExpression(deps) ? deps.elements.map((e) => e.getText(sf)) : null;
      walk(effect.body, (c) => {
        if (!ts.isCallExpression(c) || !sets.has(calleeName(c)) || !unconditional(c, effect)) return;
        const setter = calleeName(c);
        if (!depNames) {
          issues.push({
            file: at(sf, c),
            message: `${name}: effect without a dependency array calls ${setter}(): it runs after every render and causes the next one`,
          });
        } else if (depNames.includes(sets.get(setter)!) && sets.get(setter)) {
          issues.push({
            file: at(sf, c),
            message: `${name}: effect depends on ${sets.get(setter)} and sets it every time: it can loop forever`,
          });
        }
      });
    });

    // <Tree /> inside Tree with nothing to stop it
    walk(body, (n) => {
      if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText(sf) === name) {
        const owner = ts.isJsxOpeningElement(n) ? n.parent : n;
        if (unconditional(owner, node) && !insideMap(owner, node)) {
          issues.push({ file: at(sf, n), message: `${name} renders itself with no condition: endless recursion` });
        }
      }
    });
  });
}

// children.map(c => <Tree />) ends when the data does
function insideMap(node: ts.Node, stop: ts.Node): boolean {
  for (let n = node.parent; n && n !== stop; n = n.parent) {
    if (ts.isCallExpression(n) && /^(map|flatMap|forEach|filter)$/.test(calleeName(n))) return true;
  }
  return false;
}

export const renderLoopsCheck: Check = {
  id: 'render-loops',
  heuristic: true,
  level: 'project',
  category: 'performance',
  async run(ctx) {
    const files = appFiles(ctx).filter((f) => /\.[jt]sx$/.test(f) || /\.[jt]s$/.test(f));
    if (!files.some((f) => /\.[jt]sx$/.test(f))) return { status: 'skip', summary: 'No React components' };
    const issues: Issue[] = [];
    for (const f of files) {
      const text = readText(ctx, f);
      if (!/use(State|Reducer)|<[A-Z]/.test(text)) continue;
      const sf = parse(ctx, f);
      if (sf) renderLoops(sf, issues);
    }
    if (!issues.length) return { status: 'ok', summary: 'No render loops' };
    return {
      status: 'error',
      summary: `${plural(issues.length, 'render loop')}`,
      issues,
      advice: `Fix the render loop in ${issues[0].file}`,
      minutes: 10 * issues.length,
      score: Math.max(0, 1 - issues.length * 0.3),
    };
  },
};

// --- requests in loops ------------------------------------------------------

const REQUEST =
  /^(fetch|axios|ky|got|request|query|execute|findUnique|findFirst|findOne|findById|findByPk|findMany|findAll|find|create|update|upsert|delete|insert|select|get|post|put|patch|rpc)$/;
const CLIENTS =
  /^(axios|ky|got|prisma|db|tx|knex|pool|client|sql|supabase|api|http|redis|repo|repository|.*(Repo|Repository|Model|Service|Client|Api))$/i;

// the request a call makes, if it looks like one: fetch(), axios.get(), prisma.user.findUnique(), db.query()
function requestOf(call: ts.CallExpression, sf: ts.SourceFile): string | undefined {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text === 'fetch' ? 'fetch' : undefined;
  if (!ts.isPropertyAccessExpression(e) || !REQUEST.test(e.name.text)) return undefined;
  let root: ts.Expression = e.expression;
  while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root))
    root = ts.isCallExpression(root) ? root.expression : root.expression;
  const base = ts.isIdentifier(root) ? root.text : root.kind === ts.SyntaxKind.ThisKeyword ? 'this' : '';
  if (!CLIENTS.test(base) && !(/^[A-Z]/.test(base) && !/^(Promise|Object|Array|Math|JSON|Reflect|Date|Number|String|Map|Set)$/.test(base)))
    return undefined;
  return e.getText(sf).replace(/\s+/g, '');
}

function loopOf(node: ts.Node): ts.Node | undefined {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n)) {
      // items.map(async (x) => await fetch(...)), items.forEach(...)
      const call = n.parent;
      if (
        ts.isCallExpression(call) &&
        /^(map|forEach|flatMap|reduce)$/.test(calleeName(call)) &&
        call.arguments.includes(n as ts.Expression)
      )
        return call;
      return undefined;
    }
    // for (attempt...) and while are retries and polling; one request per item is a walk over a collection
    if (ts.isForOfStatement(n) || ts.isForInStatement(n)) return n;
    if (ts.isForStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)) return undefined;
  }
  return undefined;
}

export const requestsInLoops: Check = {
  id: 'queries-in-loops',
  heuristic: true,
  level: 'project',
  category: 'performance',
  async run(ctx) {
    const files = appFiles(ctx);
    if (!files.length) return { status: 'skip', summary: 'No source files' };
    const issues: Issue[] = [];
    for (const f of files) {
      const text = readText(ctx, f);
      if (!/await|\.then\(/.test(text) || !/fetch|axios|prisma|db\.|query|find|supabase|knex|client/i.test(text)) continue;
      const sf = parse(ctx, f);
      if (!sf) continue;
      walk(sf, (n) => {
        if (!ts.isAwaitExpression(n) || !ts.isCallExpression(n.expression)) return;
        const what = requestOf(n.expression, sf);
        const loop = what && loopOf(n);
        if (!loop) return;
        const parallel = ts.isCallExpression(loop) && ts.isCallExpression(loop.parent) && /^all(Settled)?$/.test(calleeName(loop.parent));
        issues.push({
          file: at(sf, n),
          message: parallel
            ? `${what} once per item, all at once: one batched request (where id in [...]) is lighter`
            : `${what} once per item, one after another: load them in one request`,
        });
      });
    }
    if (!issues.length) return { status: 'ok', summary: 'No requests inside loops' };
    const serial = issues.filter((i) => i.message.includes('one after another')).length;
    return {
      status: serial ? 'warn' : 'ok',
      summary: `${plural(issues.length, 'request')} inside loops${serial ? `, ${serial} one after another` : ''}`,
      issues,
      advice: serial
        ? `Batch the requests made in a loop, starting with ${issues.find((i) => i.message.includes('one after another'))!.file}`
        : undefined,
      minutes: 15 * Math.min(serial, 4),
      score: Math.max(0.3, 1 - serial * 0.15),
    };
  },
};

// --- pagination -------------------------------------------------------------

const hasKey = (obj: ts.Expression | undefined, keys: RegExp) =>
  Boolean(obj && ts.isObjectLiteralExpression(obj) && obj.properties.some((p) => p.name && keys.test(p.name.getText())));

// the chain a call is part of: db.select().from(users).where(...).limit(10)
function chainCalls(call: ts.CallExpression): string[] {
  let top: ts.Node = call;
  while (
    (ts.isPropertyAccessExpression(top.parent) && ts.isCallExpression(top.parent.parent) && top.parent.parent.expression === top.parent) ||
    ts.isAwaitExpression(top.parent)
  ) {
    top = ts.isAwaitExpression(top.parent) ? top.parent : top.parent.parent;
  }
  const names: string[] = [];
  walk(top, (n) => {
    if (ts.isCallExpression(n)) names.push(calleeName(n));
  });
  return names;
}

function scoped(arg: ts.Expression | undefined): boolean {
  // find(filter) where const filter = { userId: ... }
  if (arg && ts.isIdentifier(arg)) {
    let init: ts.Expression | undefined;
    walk(arg.getSourceFile(), (n) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === arg.text && n.initializer) init ??= n.initializer;
    });
    return init ? scoped(init) : false;
  }
  if (!arg || !ts.isObjectLiteralExpression(arg)) return false;
  const where = arg.properties.find((p) => p.name?.getText() === 'where');
  const obj = where && ts.isPropertyAssignment(where) ? where.initializer : arg;
  return hasKey(obj, /(^id|Id|_id|ID)$/);
}

// User, WorldHexModel: PascalCase, not a SCREAMING_CASE constant array, in a file that uses mongoose or names it a model
function isModel(name: string, sf: ts.SourceFile): boolean {
  if (!/^[A-Z][a-z]\w*$/.test(name)) return false;
  return name.endsWith('Model') || /from ['"]mongoose['"]|require\(['"]mongoose['"]\)/.test(sf.text);
}

function unbounded(call: ts.CallExpression, sf: ts.SourceFile): string | undefined {
  const e = call.expression;
  if (!ts.isPropertyAccessExpression(e)) return undefined;
  const method = e.name.text;
  const receiver = e.expression.getText(sf);
  const [arg] = call.arguments;
  // prisma.post.findMany({ where }) without take
  if (method === 'findMany' && /^(prisma|db|tx|this\.prisma|ctx\.(db|prisma))\.\w+$/.test(receiver)) {
    // where: { userId } lists one owner's rows, bounded by what one user does
    if (hasKey(arg, /^(take|cursor)$/) || scoped(arg)) return undefined;
    return `${receiver}.findMany() without take`;
  }
  // Sequelize User.findAll(), TypeORM repo.find()
  if (method === 'findAll' && /^[A-Z]\w*$/.test(receiver))
    return hasKey(arg, /^limit$/) ? undefined : `${receiver}.findAll() without limit`;
  if ((method === 'find' || method === 'findAndCount') && /(repo|repository)$/i.test(receiver)) {
    return hasKey(arg, /^take$/) ? undefined : `${receiver}.${method}() without take`;
  }
  // Mongoose Model.find() without .limit()
  if (method === 'find' && isModel(receiver, sf) && !scoped(arg) && !chainCalls(call).includes('limit'))
    return `${receiver}.find() without .limit()`;
  // drizzle db.select().from(table) and supabase.from('x').select()
  if (method === 'from' && /^(db|tx)\.select\(/.test(receiver)) {
    const chain = chainCalls(call);
    return chain.some((c) => /^(limit|findFirst)$/.test(c)) || chain.includes('count')
      ? undefined
      : `${receiver}.from(${call.arguments[0]?.getText(sf) ?? ''}) without .limit()`;
  }
  // .delete().eq(...).select() returns the rows it changed, not a list
  if (method === 'select' && /^supabase\.from\(/.test(receiver) && !/\.(insert|update|upsert|delete)\(/.test(receiver)) {
    const chain = chainCalls(call);
    return chain.some((c) => /^(range|limit|single|maybeSingle)$/.test(c)) || hasKey(call.arguments[1], /^(count|head)$/)
      ? undefined
      : `${receiver}.select() without .range() or .limit()`;
  }
  return undefined;
}

export const pagination: Check = {
  id: 'pagination',
  heuristic: true,
  level: 'project',
  category: 'performance',
  async run(ctx) {
    const files = appFiles(ctx);
    const issues: Issue[] = [];
    let queries = 0;
    for (const f of files) {
      const text = readText(ctx, f);
      if (!/findMany|findAll|\.find\(|\.from\(|findAndCount/.test(text)) continue;
      const sf = parse(ctx, f);
      if (!sf) continue;
      walk(sf, (n) => {
        if (!ts.isCallExpression(n)) return;
        if (/^(findMany|findAll|find|findAndCount|from|select)$/.test(calleeName(n))) {
          const problem = unbounded(n, sf);
          if (problem) issues.push({ file: at(sf, n), message: `${problem}: returns every row, slower as the table grows` });
          if (problem || /findMany|findAll/.test(calleeName(n))) queries++;
        }
      });
    }
    if (!queries && !issues.length) return { status: 'skip', summary: 'No database list queries found' };
    if (!issues.length) return { status: 'ok', summary: 'List queries are limited' };
    return {
      status: 'warn',
      summary: `${plural(issues.length, 'list query')} without a limit`,
      issues,
      advice: `Paginate list queries (take/limit and a cursor or page), starting with ${issues[0].file}`,
      minutes: 10 * Math.min(issues.length, 6),
      score: Math.max(0.3, 1 - issues.length * 0.1),
    };
  },
};

// --- pages nobody links to --------------------------------------------------

interface Route {
  file: string;
  path: string;
  re: RegExp;
}

const SPECIAL_PAGES = /^(_app|_document|_error|404|500|index)$/;

function nextRoutes(ctx: Context): Route[] {
  const routes: Route[] = [];
  for (const f of sourceFiles(ctx)) {
    let m = f.match(/^(?:.*\/)?(?:src\/)?app\/(.*?)\/?page\.[jt]sx?$/);
    let segs: string[] | null = null;
    if (m && !f.includes('node_modules/')) segs = m[1] ? m[1].split('/') : [];
    m = f.match(/^(?:.*\/)?(?:src\/)?pages\/(.*)\.[jt]sx?$/);
    if (!segs && m && !m[1].startsWith('api/') && !/(^|\/)_/.test(m[1]) && !TEST_RE.test(f)) {
      segs = m[1].split('/');
      if (segs.at(-1) === 'index') segs.pop();
      if (segs.length === 1 && SPECIAL_PAGES.test(segs[0])) continue;
    }
    if (!segs) continue;
    // (group) and @slot don't show in the url
    const visible = segs.filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@'));
    if (visible.some((s) => s.startsWith('_'))) continue;
    const path = `/${visible.join('/')}`;
    const pattern = visible
      .map((s) => (/^\[\[?\.\.\./.test(s) ? '(?:/.*)?' : s.startsWith('[') ? '/[^/]+' : `/${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
      .join('');
    routes.push({ file: f, path, re: new RegExp(`^${pattern || '/'}/?$`) });
  }
  return routes;
}

// "/lesson/" + id, `/lesson/${id}`, href="/about", router.push('/x'), { path: '/x' }
function linkTargets(ctx: Context): string[] {
  const out = new Set<string>();
  for (const f of appFiles(ctx)) {
    const text = readText(ctx, f);
    for (const m of text.matchAll(/(["'])(\/[\w\-./[\]]*)\1/g)) out.add(m[2]);
    // `/roles/${role}/project/${id}`: every ${} stands for one segment
    for (const m of text.matchAll(/`(\/[^`]*)`/g)) out.add(m[1].replace(/\$\{[^}]*\}/g, 'x'));
    // "/lesson/" + id
    for (const m of text.matchAll(/(["'])(\/[\w\-./]*\/)\1\s*\+/g)) out.add(`${m[2]}x`);
  }
  for (const f of ctx.files.filter((x) => /\.(mdx?|json)$/.test(x) && !x.includes('node_modules/'))) {
    for (const m of readText(ctx, f).matchAll(/\]\((\/[\w\-./]*)\)|"(\/[\w\-./]+)"/g)) out.add(m[1] ?? m[2]);
  }
  return [...out];
}

export const unlinkedPages: Check = {
  id: 'unlinked-pages',
  heuristic: true,
  level: 'project',
  category: 'structure',
  async run(ctx) {
    if (!ctx.frameworks.includes('next') && !ctx.monorepo) return { status: 'skip', summary: 'Not a Next.js app' };
    const routes = nextRoutes(ctx);
    if (routes.length < 2) return { status: 'skip', summary: 'No pages to compare' };
    const targets = linkTargets(ctx).map((t) => t.split(/[?#]/)[0]);
    const linked = (r: Route) =>
      r.path === '/' ||
      targets.some((t) => {
        const clean = t.replace(/\/$/, '') || '/';
        return r.re.test(clean);
      });
    const lonely = routes.filter((r) => !linked(r));
    if (!lonely.length) return { status: 'ok', summary: `All ${routes.length} pages are linked from somewhere` };
    return {
      status: 'warn',
      summary: `${plural(lonely.length, 'page')} nothing links to`,
      issues: lonely.map((r) => ({ file: r.file, message: `${r.path}: no link, redirect or router.push points here` })),
      advice: `Link or remove pages nobody can reach, starting with ${lonely[0].path}`,
      minutes: 5 * Math.min(lonely.length, 6),
      score: Math.max(0.5, 1 - (lonely.length / routes.length) * 0.8),
    };
  },
};
