import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { once, publicEntries, TEST_RE, type Context } from './context.js';
import { denoTests, importMapTargets } from './deno.js';
import { run } from './exec.js';
import { buildGraph, type ImportGraph } from './graph.js';

const require = createRequire(import.meta.url);

// some packages don't export ./package.json, so walk up from the entry point
function binOf(pkg: string, rel: string): string {
  let dir = dirname(require.resolve(pkg));
  while (!existsSync(join(dir, 'package.json')) || JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name !== pkg) {
    const up = dirname(dir);
    if (up === dir) throw new Error(`cannot find ${pkg}`);
    dir = up;
  }
  return join(dir, rel);
}

interface KnipItem {
  name: string;
  line?: number;
}

export interface KnipReport {
  files: string[];
  dependencies: { name: string; file: string }[];
  devDependencies: { name: string; file: string }[];
  unlisted: { name: string; file: string }[];
  exports: { name: string; file: string; line?: number }[];
}

interface KnipRawIssue {
  file: string;
  files?: KnipItem[];
  dependencies?: KnipItem[];
  devDependencies?: KnipItem[];
  unlisted?: KnipItem[];
  exports?: KnipItem[];
  types?: KnipItem[];
}

const KNIP_CONFIGS = ['knip.json', 'knip.jsonc', '.knip.json', '.knip.jsonc', 'knip.ts', 'knip.js', 'knip.config.ts', 'knip.config.js'];
const EXT = '{js,mjs,cjs,jsx,ts,tsx,mts,cts}';
const DENO_SCHEMES = new Set(['npm', 'jsr', 'node', 'https', 'http']);

// knip's defaults miss Deno tests (x_test.ts) and scripts run on their own (deno run scripts/x.ts, node deploy/y.mjs)
function knipDefaults(ctx: Context): string | undefined {
  if (ctx.pkg?.knip || KNIP_CONFIGS.some((f) => existsSync(join(ctx.root, f)))) return undefined;
  const dir = mkdtempSync(join(tmpdir(), 'doctor-project-knip-'));
  const file = join(dir, 'knip.json');
  writeFileSync(
    file,
    JSON.stringify({
      entry: [
        `{index,cli,main}.${EXT}!`,
        `src/{index,cli,main}.${EXT}!`,
        `**/*_test.${EXT}`,
        `{scripts,deploy,bin,tools}/**/*.${EXT}`,
        ...denoTests(ctx),
        ...importMapTargets(ctx),
      ],
      ignore: ['docs/**'],
    }),
  );
  return file;
}

export function knip(ctx: Context): Promise<KnipReport | null> {
  return once(ctx, 'knip', async () => {
    const config = knipDefaults(ctx);
    const r = await run(
      process.execPath,
      [binOf('knip', 'bin/knip.js'), ...(config ? ['--config', config] : []), '--reporter', 'json', '--no-progress', '--no-exit-code'],
      { cwd: ctx.root, timeout: 120_000 },
    ).finally(() => config && rmSync(dirname(config), { recursive: true, force: true }));
    // configs knip loads may print first, braces included: dotenv's tips say "{ quiet: true }" now and then
    const start = r.stdout.search(/^\{"/m);
    if (start < 0) return null;
    let raw: { files?: string[]; issues?: KnipRawIssue[] };
    try {
      raw = JSON.parse(r.stdout.slice(start));
    } catch {
      return null;
    }
    const report: KnipReport = { files: [], dependencies: [], devDependencies: [], unlisted: [], exports: [] };
    const files = new Set(raw.files ?? []);
    for (const issue of raw.issues ?? []) {
      for (const f of issue.files ?? []) files.add(f.name || issue.file);
      for (const key of ['dependencies', 'devDependencies', 'unlisted'] as const) {
        // Deno's npm:x and jsr:@std/x come back as packages named npm and jsr
        for (const item of issue[key] ?? [])
          if (key !== 'unlisted' || !DENO_SCHEMES.has(item.name)) report[key].push({ name: item.name, file: issue.file });
      }
      for (const item of issue.exports ?? []) report.exports.push({ name: item.name, file: issue.file, line: item.line });
      for (const item of issue.types ?? []) report.exports.push({ name: item.name, file: issue.file, line: item.line });
    }
    report.files = [...files].map((f) => f.replace(/\\/g, '/')).filter((f) => !ctx.ignored(f) && !TEST_RE.test(f));
    for (const key of ['dependencies', 'devDependencies', 'unlisted', 'exports'] as const) {
      report[key] = report[key].filter((d) => !ctx.ignored(d.file)) as never;
    }
    // a library's entry exports are its API, used by whoever installs it
    const api = publicEntries(ctx);
    report.exports = report.exports.filter((e) => !api.has(e.file));
    return report;
  });
}

// outside a git repo jscpd has no .gitignore to go by
const IGNORE = [
  '**/node_modules/**',
  '**/generated/**',
  '**/__generated__/**',
  '**/.source/**',
  '**/*.generated.*',
  '**/.claude/**',
  '**/.worktrees/**',
  '**/dist/**',
  '**/build/**',
  '**/out/**',
  '**/.next/**',
  '**/.nuxt/**',
  '**/coverage/**',
  '**/*.min.js',
  '**/*.test.*',
  '**/*.spec.*',
  '**/__tests__/**',
  '**/test/**',
  '**/tests/**',
  '**/e2e/**',
  '**/fixtures/**',
].join(',');

export interface Clone {
  lines: number;
  a: string;
  b: string;
}

export interface CpdReport {
  percentage: number;
  clones: Clone[];
}

export function jscpd(ctx: Context): Promise<CpdReport | null> {
  return once(ctx, 'jscpd', async () => {
    const out = mkdtempSync(join(tmpdir(), 'doctor-project-'));
    try {
      await run(
        process.execPath,
        // under 10 lines it's mostly imports, props and JSX boilerplate, not something worth extracting
        [
          binOf('jscpd', 'run-jscpd.js'),
          '.',
          '-r',
          'json',
          '-o',
          out,
          '-s',
          '--min-lines',
          '10',
          '-f',
          'javascript,typescript,jsx,tsx',
          '-i',
          [IGNORE, ...(ctx.config.ignore ?? []).map((g) => `**/${g.replace(/\/+$/, '')}/**`)].join(','),
        ],
        { cwd: ctx.root, timeout: 60_000 },
      );
      const report = JSON.parse(readFileSync(join(out, 'jscpd-report.json'), 'utf8'));
      const loc = (f: { name: string; start: number; end: number }) => `${f.name.replace(/\\/g, '/')}:${f.start}-${f.end}`;
      return {
        percentage: report.statistics?.total?.percentage ?? 0,
        clones: (report.duplicates ?? [])
          .map((d: any) => ({ lines: d.lines, a: loc(d.firstFile), b: loc(d.secondFile) }))
          .filter((c: Clone) => !ctx.ignored(c.a) && !ctx.ignored(c.b)),
      };
    } catch {
      return null;
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
}

export type { ImportGraph } from './graph.js';

// our own resolver over the nearest tsconfig: madge took minutes on big monorepos and missed per-app aliases
export function importGraph(ctx: Context): Promise<ImportGraph | null> {
  return once(ctx, 'graph', async () => {
    try {
      return buildGraph(ctx);
    } catch {
      return null;
    }
  });
}
