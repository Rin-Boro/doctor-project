import ts from 'typescript';
import { projectDeps, readText, sourceFiles, TEST_RE } from '../context.js';
import type { Check, Issue } from '../types.js';
import { list, plural } from '../util.js';
import { appFiles, at, calleeName, parse, walk } from './code.js';
import { envUsage } from './security.js';

// --- leftovers: debugger, console.log in the browser, localhost urls --------

const CONFIG_FILE = /(^|\/)[^/]*\.config\.[cm]?[jt]s$|(^|\/)(playwright|vitest|jest|cypress)\b/;
const CLIENT_DIR = /(^|\/)(components|hooks|features|views|ui|pages|app)\//;
const SERVER_FILE = /(^|\/)(api|server)\/|(^|\/)route\.[jt]s$|(^|\/)middleware\.[jt]s$|\.server\.[jt]sx?$/;

function isClient(file: string, text: string): boolean {
  if (/^\s*['"]use client['"]/.test(text)) return true;
  if (SERVER_FILE.test(file) || /^\s*['"]use server['"]/.test(text)) return false;
  return /\.[jt]sx$/.test(file) || CLIENT_DIR.test(file);
}

const isFallback = (n: ts.Node) =>
  ts.isBinaryExpression(n.parent) &&
  n.parent.right === n &&
  [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(n.parent.operatorToken.kind);

const URL_NAME = /(url|uri|endpoint|host|origin|base|api|server|socket|ws)$/i;
const URL_CALL =
  /^(fetch|axios|get|post|put|patch|delete|request|WebSocket|EventSource|URL|io|connect|createClient|HttpLink|GraphQLWsLink|createHttpLink|ky|ofetch|\$fetch|got)$/;

// only where it's used as an address: lesson text or a log line that mentions localhost is fine
function usedAsAddress(node: ts.Node): boolean {
  let n = node;
  while (ts.isTemplateExpression(n.parent) || ts.isParenthesizedExpression(n.parent) || ts.isAsExpression(n.parent)) n = n.parent;
  const p = n.parent;
  if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p))
    return ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? URL_NAME.test(p.name.text) : false;
  if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    return URL_NAME.test(p.left.getText().split('.').pop()!);
  if (ts.isCallExpression(p) || ts.isNewExpression(p)) {
    const e = p.expression;
    const name = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : '';
    return URL_CALL.test(name);
  }
  return false;
}

const LOCAL_URL = /\b(https?|wss?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?/;

export const leftovers: Check = {
  id: 'leftovers',
  heuristic: true,
  level: 'project',
  category: 'structure',
  async run(ctx) {
    const files = appFiles(ctx).filter((f) => !CONFIG_FILE.test(f));
    if (!files.length) return { status: 'skip', summary: 'No source files' };
    // a CLI talks to people through console.log
    const cli = Boolean(ctx.pkg?.bin);
    const debuggers: Issue[] = [];
    const logs: Issue[] = [];
    const urls: Issue[] = [];
    for (const f of files) {
      const text = readText(ctx, f);
      if (!/debugger|console\.(log|debug)|localhost|127\.0\.0\.1|0\.0\.0\.0/.test(text)) continue;
      const sf = parse(ctx, f);
      if (!sf) continue;
      const client = !cli && isClient(f, text);
      let count = 0;
      let first: ts.Node | undefined;
      walk(sf, (n) => {
        if (n.kind === ts.SyntaxKind.DebuggerStatement) debuggers.push({ file: at(sf, n), message: 'debugger statement' });
        else if (
          client &&
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          n.expression.expression.getText(sf) === 'console' &&
          /^(log|debug)$/.test(n.expression.name.text)
        ) {
          count++;
          first ??= n;
        } else if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n)) && LOCAL_URL.test(n.text)) {
          const host = ts.isTemplateHead(n) ? n.parent : n;
          if (!cli && !isFallback(host) && usedAsAddress(host))
            urls.push({ file: at(sf, n), message: `hardcoded ${n.text.match(LOCAL_URL)![0]}: breaks once deployed, read it from env` });
        }
      });
      if (first) logs.push({ file: at(sf, first), message: `${plural(count, 'console.log')} in code that runs in the browser` });
    }
    const issues = [...debuggers, ...urls, ...logs];
    if (!issues.length) return { status: 'ok', summary: 'No debugger, stray console.log or hardcoded localhost' };
    const logCount = logs.reduce((s, i) => s + Number(i.message.match(/^\d+/)?.[0] ?? 1), 0);
    const parts = [
      debuggers.length && plural(debuggers.length, 'debugger statement'),
      urls.length && `${plural(urls.length, 'hardcoded localhost url')}`,
      logCount && `${plural(logCount, 'console.log')} in browser code`,
    ].filter(Boolean);
    const big = debuggers.length + urls.length;
    return {
      status: big || logCount > 5 ? 'warn' : 'ok',
      summary: parts.join(', '),
      issues,
      advice: debuggers.length
        ? `Remove debugger statements, starting with ${debuggers[0].file}`
        : urls.length
          ? `Read service urls from environment variables, starting with ${urls[0].file}`
          : logCount > 5
            ? 'Remove console.log from browser code or put it behind a logger that is quiet in production'
            : undefined,
      minutes: 2 * Math.min(issues.length, 15),
      score: Math.max(0.4, 1 - debuggers.length * 0.15 - urls.length * 0.1 - Math.min(logCount, 20) * 0.01),
    };
  },
};

// --- promises nobody waits for, express 4 handlers that drop errors ---------

// prisma queries are lazy: without await or .then they never even run
const LAZY = /^(create|createMany|update|updateMany|upsert|delete|deleteMany|findMany|findFirst|findUnique|count|aggregate)$/;

function chain(call: ts.CallExpression): string[] {
  const names: string[] = [];
  let cur: ts.Expression = call;
  while (ts.isCallExpression(cur) && ts.isPropertyAccessExpression(cur.expression)) {
    names.push(cur.expression.name.text);
    cur = cur.expression.expression;
  }
  if (ts.isCallExpression(cur)) names.push(calleeName(cur));
  return names;
}

function outsideTry(node: ts.Node, fn: ts.Node): boolean {
  for (let n = node.parent; n && n !== fn; n = n.parent) {
    if (ts.isTryStatement(n) && n.tryBlock.pos <= node.pos && node.end <= n.tryBlock.end) return false;
    if (ts.isFunctionLike(n)) return false;
  }
  return true;
}

const ROUTE_METHOD = /^(get|post|put|patch|delete|all|use)$/;

export const asyncErrors: Check = {
  id: 'async-errors',
  heuristic: true,
  level: 'project',
  category: 'structure',
  async run(ctx) {
    const files = appFiles(ctx);
    if (!files.length) return { status: 'skip', summary: 'No source files' };
    const express = projectDeps(ctx).express;
    // express 5 passes a rejected handler to the error middleware; 4 leaves the request hanging
    const express4 = Boolean(express && /^[\^~]?[34]\./.test(express));
    const patched = express4 && sourceFiles(ctx).some((f) => /express-async-errors|express-async-handler/.test(readText(ctx, f)));
    const floating: Issue[] = [];
    const lazy: Issue[] = [];
    const handlers: Issue[] = [];
    for (const f of files) {
      const text = readText(ctx, f);
      if (!/\.then\(|prisma|async/.test(text)) continue;
      const sf = parse(ctx, f);
      if (!sf) continue;
      walk(sf, (n) => {
        if (ts.isExpressionStatement(n) && ts.isCallExpression(n.expression)) {
          const call = n.expression;
          const names = chain(call);
          if (names.includes('then') && !names.includes('catch')) {
            const then = names.indexOf('then');
            // .then(ok, fail) handles the rejection too
            let cur: ts.Expression = call;
            for (let i = 0; i < then; i++) cur = ((cur as ts.CallExpression).expression as ts.PropertyAccessExpression).expression;
            if ((cur as ts.CallExpression).arguments.length < 2)
              floating.push({ file: at(sf, n), message: '.then() without .catch(): a failure here is an unhandled rejection' });
          } else if (
            ts.isPropertyAccessExpression(call.expression) &&
            LAZY.test(call.expression.name.text) &&
            /prisma|\bdb\b|\btx\b/i.test(call.expression.expression.getText(sf).split('.')[0])
          ) {
            lazy.push({
              file: at(sf, n),
              message: `${call.expression.getText(sf)}() without await never runs: Prisma queries start when awaited`,
            });
          }
        }
        if (
          express4 &&
          !patched &&
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          ROUTE_METHOD.test(n.expression.name.text) &&
          /^(app|router|\w+Router|api|routes?)$/.test(n.expression.expression.getText(sf))
        ) {
          const fn = n.arguments[n.arguments.length - 1];
          if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return;
          if (!fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return;
          let bare: ts.Node | undefined;
          walk(fn.body, (x) => {
            if (!bare && ts.isAwaitExpression(x) && outsideTry(x, fn)) bare = x;
          });
          if (bare)
            handlers.push({
              file: at(sf, bare),
              message: 'await outside try/catch in an express 4 route: if it throws, the request hangs',
            });
        }
      });
    }
    const issues = [...lazy, ...handlers, ...floating];
    if (!issues.length) return { status: 'ok', summary: 'Promises are awaited or handled' };
    const parts = [
      lazy.length && `${plural(lazy.length, 'Prisma query')} never awaited`,
      handlers.length && `${plural(handlers.length, 'express route')} without error handling`,
      floating.length && `${plural(floating.length, 'promise chain')} without .catch`,
    ].filter(Boolean);
    return {
      status: lazy.length || handlers.length ? 'error' : 'warn',
      summary: parts.join(', '),
      issues,
      advice: lazy.length
        ? `Await the Prisma calls that never run, starting with ${lazy[0].file}`
        : handlers.length
          ? 'Wrap async express handlers in try/catch, or add express-async-errors (or move to express 5)'
          : `Add .catch() to promise chains, or await them in a try, starting with ${floating[0].file}`,
      command: handlers.length && !lazy.length ? `${ctx.pm === 'npm' ? 'npm install' : `${ctx.pm} add`} express-async-errors` : undefined,
      minutes: 3 * Math.min(issues.length, 20),
      score: Math.max(0, 1 - lazy.length * 0.25 - handlers.length * 0.1 - floating.length * 0.05),
    };
  },
};

// --- .env.example in step with the code -------------------------------------

const EXAMPLE_RE = /(^|\/)\.env\.(example|sample|template|dist)$/;
// read by libraries and platforms, not by your own code
const IMPLICIT =
  /^(AUTH_|NEXTAUTH_|SENTRY_|VERCEL|NODE_|NPM_|NEXT_TELEMETRY|TURBO_|DATABASE_URL$|DIRECT_URL$|SHADOW_DATABASE_URL$|PORT$|HOST$|HOSTNAME$|TZ$|LOG_LEVEL$|DEBUG$|CI$)/;
const TEXT = /\.([cm]?[jt]sx?|json|ya?ml|prisma|toml|vue|svelte|astro|sh|dockerfile)$|(^|\/)Dockerfile$/i;

export function exampleKeys(text: string): string[] {
  return [...text.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map((m) => m[1]);
}

export const envExample: Check = {
  id: 'env-example',
  level: 'project',
  category: 'docs',
  async run(ctx) {
    const examples = ctx.files.filter((f) => EXAMPLE_RE.test(f));
    if (!examples.length) return { status: 'skip', summary: 'No .env.example' };
    const corpus = ctx.files
      .filter((f) => TEXT.test(f) && !EXAMPLE_RE.test(f) && !TEST_RE.test(f) && !/(^|\/)\.env/.test(f))
      .map((f) => readText(ctx, f))
      .join('\n');
    // in a monorepo each app documents its own variables: an example covers its folder, minus subfolders with their own
    const dirOf = (f: string) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/') + 1) : '');
    const dirs = [...new Set(examples.map(dirOf))];
    const issues: Issue[] = [];
    let missingCount = 0;
    let unusedCount = 0;
    for (const dir of dirs) {
      const here = examples.filter((e) => dirOf(e) === dir);
      const deeper = dirs.filter((d) => d !== dir && d.startsWith(dir));
      // a compose file that sets a variable documents it as well as an example does
      const compose = ctx.files.filter((f) => f.startsWith(dir) && /(^|\/)(docker-)?compose[\w.-]*\.ya?ml$/.test(f));
      const listed = new Set([
        ...here.flatMap((f) => exampleKeys(readText(ctx, f))),
        ...compose.flatMap((f) => [...readText(ctx, f).matchAll(/^\s*-?\s*([A-Z_][A-Z0-9_]*)\s*[:=]/gm)].map((m) => m[1])),
      ]);
      const { vars } = envUsage(ctx, (f) => f.startsWith(dir) && !deeper.some((d) => f.startsWith(d)), true);
      const missing = vars.filter((v) => !listed.has(v));
      const unused = [...listed].filter((k) => !IMPLICIT.test(k) && !new RegExp(`\\b${k}\\b`).test(corpus));
      missingCount += missing.length;
      unusedCount += unused.length;
      issues.push(
        ...missing.map((v) => ({ file: here[0], message: `${v} is read in code but missing from ${here[0]}` })),
        ...unused.map((v) => ({ file: here[0], message: `${v} is in ${here[0]} but nothing reads it` })),
      );
    }
    if (!issues.length) return { status: 'ok', summary: `${list(examples, 2)} ${examples.length > 1 ? 'match' : 'matches'} the code` };
    const first = issues[0];
    return {
      status: missingCount ? 'warn' : 'ok',
      summary: [
        missingCount && `${plural(missingCount, 'variable')} missing from env examples`,
        unusedCount && `${unusedCount} no longer used`,
      ]
        .filter(Boolean)
        .join(', '),
      issues,
      advice: missingCount
        ? `Add the missing variables to ${list([...new Set(issues.filter((x) => x.message.includes('missing')).map((x) => x.file!))])}`
        : `Remove unused variables from ${first.file}`,
      minutes: 5,
      score: Math.max(0.5, 1 - missingCount * 0.1 - unusedCount * 0.03),
    };
  },
};
