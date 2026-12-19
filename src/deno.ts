import { posix } from 'node:path';
import ts from 'typescript';
import { readText, TEST_RE, type Context } from './context.js';

const CODE = /\.[cm]?[jt]sx?$/;
const MAPS = /(^|\/)(deno\.jsonc?|import[_-]map\.json)$/;
const CI_FILES =
  /^(\.github\/workflows\/.+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/.+\.ya?ml|azure-pipelines\.yml|bitbucket-pipelines\.yml|\.drone\.yml)$/;

// a test for another runner may still mention Deno.test, in a fixture for one
const OTHER_RUNNER = /from\s+['"](vitest|@jest\/globals|node:test|mocha|ava|bun:test)['"]/;
const callsDenoTest = (text: string) => text.includes('Deno.test(') && !OTHER_RUNNER.test(text);

// x_test.ts, and test files that call Deno.test: tests/x.test.ts run by deno, which vitest or jest never pick up
export function denoTests(ctx: Context): string[] {
  return ctx.files.filter((f) => CODE.test(f) && (/_test\.[cm]?[jt]sx?$/.test(f) || (TEST_RE.test(f) && callsDenoTest(readText(ctx, f)))));
}

function readJsonc(ctx: Context, file: string): any {
  const r = ts.parseConfigFileTextToJson(file, readText(ctx, file));
  return r.error ? null : r.config;
}

// files an import map swaps in for something else: nothing imports them by their own name
export function importMapTargets(ctx: Context): string[] {
  const known = new Set(ctx.files);
  const out = new Set<string>();
  const maps = ctx.files.filter((f) => MAPS.test(f));
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file) || !known.has(file)) return;
    seen.add(file);
    const j = readJsonc(ctx, file);
    if (!j || typeof j !== 'object') return;
    const dir = posix.dirname(file);
    for (const table of [j.imports, ...Object.values(j.scopes ?? {})]) {
      for (const to of Object.values(table ?? {})) {
        if (typeof to !== 'string' || !/^\.\.?\//.test(to) || to.endsWith('/')) continue;
        const target = posix.normalize(posix.join(dir, to));
        if (known.has(target)) out.add(target);
      }
    }
    if (typeof j.importMap === 'string') visit(posix.normalize(posix.join(dir, j.importMap)));
  };
  maps.forEach(visit);
  return [...out];
}

function denoTasks(ctx: Context): Record<string, string> {
  const file = ['deno.json', 'deno.jsonc'].find((f) => ctx.files.includes(f));
  const tasks = file ? readJsonc(ctx, file)?.tasks : undefined;
  if (!tasks || typeof tasks !== 'object') return {};
  return Object.fromEntries(
    Object.entries(tasks).map(([k, v]) => [k, typeof v === 'string' ? v : String((v as { command?: string })?.command ?? '')]),
  );
}

// follows CI steps into package scripts, deno tasks and the script files they run, a few levels deep
export function ciRunsDenoTest(ctx: Context): boolean {
  const scripts: Record<string, string> = { ...denoTasks(ctx), ...(ctx.pkg?.scripts ?? {}) };
  const known = new Set(ctx.files);
  const seen = new Set<string>();
  const runs = (text: string, depth: number): boolean => {
    if (/\bdeno\s+test\b|["'`]deno["'`]\s*,\s*\[\s*["'`]test["'`]/.test(text)) return true;
    if (depth >= 4) return false;
    for (const m of text.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:.-]+)|\bdeno\s+task\s+([\w:.-]+)/g)) {
      const name = m[1] ?? m[2];
      if (!scripts[name] || seen.has(`script:${name}`)) continue;
      seen.add(`script:${name}`);
      if (runs(scripts[name], depth + 1)) return true;
    }
    for (const m of text.matchAll(/(?:^|[\s"'`])((?:\.\/)?[\w./-]+\.(?:[cm]?[jt]s|sh))\b/g)) {
      const file = posix.normalize(m[1]);
      if (!known.has(file) || seen.has(file)) continue;
      seen.add(file);
      if (runs(readText(ctx, file), depth + 1)) return true;
    }
    return false;
  };
  return ctx.files.filter((f) => CI_FILES.test(f)).some((f) => runs(readText(ctx, f), 0));
}
