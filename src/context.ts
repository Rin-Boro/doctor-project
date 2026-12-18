import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import picomatch from 'picomatch';
import { loadConfig, type Config } from './config.js';
import { run } from './exec.js';

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export interface PackageJson {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  workspaces?: string[] | { packages?: string[] };
  engines?: Record<string, string>;
  [key: string]: unknown;
}

export interface Context {
  root: string;
  pkg: PackageJson | null;
  pm: PackageManager;
  lockfiles: string[];
  typescript: boolean;
  frameworks: string[];
  monorepo: boolean;
  git: boolean;
  // project files (relative, forward slashes), gitignore respected when in a git repo
  files: string[];
  tracked: Set<string>;
  quick: boolean;
  config: Config;
  configError?: string;
  // true for files the config tells us to leave alone
  ignored: (file: string) => boolean;
  cache: Map<string, unknown>;
}

const LOCKFILES: Record<string, PackageManager> = {
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'bun.lockb': 'bun',
  'bun.lock': 'bun',
};

const FRAMEWORKS: [string, string][] = [
  ['next', 'next'],
  ['@nestjs/core', 'nest'],
  ['nuxt', 'nuxt'],
  ['@remix-run/react', 'remix'],
  ['astro', 'astro'],
  ['@sveltejs/kit', 'sveltekit'],
  ['vite', 'vite'],
  ['react', 'react'],
  ['vue', 'vue'],
  ['svelte', 'svelte'],
  ['express', 'express'],
  ['fastify', 'fastify'],
];

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  'coverage',
  '.turbo',
  '.cache',
  '.repodoctor',
]);

export function readJson<T = unknown>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function frameworksOf(pkg: PackageJson | null): string[] {
  const deps = allDeps(pkg);
  return FRAMEWORKS.filter(([dep]) => dep in deps).map(([, name]) => name);
}

export function allDeps(pkg: PackageJson | null): Record<string, string> {
  return { ...pkg?.dependencies, ...pkg?.devDependencies };
}

function walk(root: string, dir = root, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(root, join(dir, e.name), out);
    } else if (e.isFile()) {
      out.push(relative(root, join(dir, e.name)).split(sep).join('/'));
    }
  }
  return out;
}

async function gitFiles(root: string, args: string[]): Promise<string[]> {
  const r = await run('git', ['ls-files', '-z', ...args], { cwd: root });
  return r.stdout.split('\0').filter(Boolean);
}

export async function createContext(root: string, opts: { quick?: boolean } = {}): Promise<Context> {
  const pkg = readJson<PackageJson>(join(root, 'package.json'));
  const lockfiles = Object.keys(LOCKFILES).filter((f) => existsSync(join(root, f)));

  const deps = allDeps(pkg);
  let pm: PackageManager = lockfiles.length ? LOCKFILES[lockfiles[0]] : 'npm';
  const declared = typeof pkg?.packageManager === 'string' ? pkg.packageManager.split('@')[0] : '';
  if (declared === 'npm' || declared === 'pnpm' || declared === 'yarn' || declared === 'bun') pm = declared;

  const git = (await run('git', ['rev-parse', '--show-toplevel'], { cwd: root })).code === 0;

  let files: string[];
  let tracked = new Set<string>();
  if (git) {
    const [all, t] = await Promise.all([gitFiles(root, ['--cached', '--others', '--exclude-standard']), gitFiles(root, [])]);
    // deleted-but-staged files still show up in ls-files
    files = [...new Set(all)].filter((f) => existsSync(join(root, f)));
    tracked = new Set(t);
  } else {
    files = walk(root);
  }

  let config: Config = {};
  let configError: string | undefined;
  try {
    config = loadConfig(root)?.config ?? {};
  } catch (err) {
    configError = (err as Error).message;
  }
  const ignored = matcher(config.ignore);
  files = files.filter((f) => !ignored(f));

  return {
    root,
    pkg,
    pm,
    lockfiles,
    typescript: 'typescript' in deps || files.some((f) => /(^|\/)tsconfig\.json$/.test(f) || /\.(m|c)?tsx?$/.test(f)),
    frameworks: frameworksOf(pkg),
    monorepo: Boolean(pkg?.workspaces) || existsSync(join(root, 'pnpm-workspace.yaml')) || existsSync(join(root, 'lerna.json')),
    git,
    files,
    tracked,
    quick: Boolean(opts.quick),
    config,
    configError,
    ignored,
    cache: new Map(),
  };
}

// "src/gen" and "src/gen/**" both mean the whole folder; issue paths may end in :line
export function matcher(globs: string[] | undefined): (file: string) => boolean {
  if (!globs?.length) return () => false;
  const m = picomatch(
    globs.flatMap((g) => [g, `${g.replace(/\/+$/, '')}/**`]),
    { dot: true },
  );
  return (file) => m(file.replace(/:\d+(-\d+)?$/, ''));
}

// run something once per context and share the result between checks
export function once<T>(ctx: Context, key: string, fn: () => Promise<T>): Promise<T> {
  let p = ctx.cache.get(key) as Promise<T> | undefined;
  if (!p) {
    p = fn();
    ctx.cache.set(key, p);
  }
  return p;
}

const SOURCE_RE = /\.(m|c)?(j|t)sx?$/;
export const TEST_RE = /(\.|\/)(test|spec)\.(m|c)?(j|t)sx?$|(^|\/)__tests__\//;

export function sourceFiles(ctx: Context): string[] {
  return ctx.files.filter((f) => SOURCE_RE.test(f) && !f.endsWith('.d.ts'));
}

const MAX_READ = 512 * 1024;

export function readText(ctx: Context, file: string): string {
  const key = `file:${file}`;
  let text = ctx.cache.get(key) as string | undefined;
  if (text === undefined) {
    try {
      const buf = readFileSync(join(ctx.root, file));
      text = buf.length > MAX_READ || buf.includes(0) ? '' : buf.toString('utf8');
    } catch {
      text = '';
    }
    ctx.cache.set(key, text);
  }
  return text;
}
