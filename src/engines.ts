import madge from 'madge';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { once, publicEntries, sourceFiles, TEST_RE, type Context } from './context.js';
import { run } from './exec.js';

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

// knip's defaults miss Deno tests (x_test.ts) and scripts run on their own (deno run scripts/x.ts, node deploy/y.mjs)
function knipDefaults(ctx: Context): string | undefined {
  if (ctx.pkg?.knip || KNIP_CONFIGS.some((f) => existsSync(join(ctx.root, f)))) return undefined;
  const dir = mkdtempSync(join(tmpdir(), 'repodoctor-knip-'));
  const file = join(dir, 'knip.json');
  writeFileSync(
    file,
    JSON.stringify({
      entry: [`{index,cli,main}.${EXT}!`, `src/{index,cli,main}.${EXT}!`, `**/*_test.${EXT}`, `{scripts,deploy,bin,tools}/**/*.${EXT}`],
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
    const start = r.stdout.indexOf('{');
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
        for (const item of issue[key] ?? []) report[key].push({ name: item.name, file: issue.file });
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
    const out = mkdtempSync(join(tmpdir(), 'repodoctor-'));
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

const GRAPH_EXCLUDE = [/node_modules/, /(^|[\\/])(dist|build|out|coverage|\.next|\.nuxt)[\\/]/, /\.d\.ts$/];

export interface ImportGraph {
  // file -> files it imports, relative to the project root
  edges: Record<string, string[]>;
  cycles: string[][];
}

export function importGraph(ctx: Context): Promise<ImportGraph | null> {
  return once(ctx, 'graph', async () => {
    const tsConfig = join(ctx.root, 'tsconfig.json');
    // type-only imports are erased at compile time, so they can't form a runtime cycle
    const detective = { skipTypeImports: true };
    try {
      // the file list already respects .gitignore, unlike madge's own directory walk
      const files = sourceFiles(ctx).map((f) => join(ctx.root, f));
      if (!files.length) return { edges: {}, cycles: [] };
      const res = await madge(files, {
        baseDir: ctx.root,
        fileExtensions: ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts'],
        excludeRegExp: GRAPH_EXCLUDE,
        tsConfig: existsSync(tsConfig) ? tsConfig : undefined,
        detectiveOptions: { ts: detective, tsx: detective, es6: detective },
      });
      const slash = (f: string) => f.replace(/\\/g, '/');
      const edges: Record<string, string[]> = {};
      for (const [file, deps] of Object.entries(res.obj())) edges[slash(file)] = deps.map(slash);
      return { edges, cycles: res.circular().map((c) => c.map(slash)) };
    } catch {
      return null;
    }
  });
}
