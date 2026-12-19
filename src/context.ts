import { closeSync, existsSync, openSync, readFileSync, readdirSync, readSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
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

// lockfiles to delete so only the one of `pm` is left
export function extraLockfiles(lockfiles: string[], pm: string): string[] {
  const extra = lockfiles.filter((f) => LOCKFILES[f] !== pm);
  if (extra.length !== lockfiles.length - 1 && pm === 'npm' && lockfiles.includes('npm-shrinkwrap.json')) {
    // npm reads the shrinkwrap and ignores package-lock.json when both are there
    return [...extra, 'package-lock.json'].filter((f) => lockfiles.includes(f));
  }
  return extra;
}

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
  '.doctor-project',
  // agents keep whole checkouts of the project here
  '.claude',
  '.worktrees',
]);

export function readJson<T = unknown>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

// a library may keep express in devDependencies just to run a test server
const RUNTIME_ONLY = new Set(['express', 'fastify', '@nestjs/core']);

export function frameworksOf(pkg: PackageJson | null): string[] {
  const deps = allDeps(pkg);
  return FRAMEWORKS.filter(([dep]) => (RUNTIME_ONLY.has(dep) ? dep in (pkg?.dependencies ?? {}) : dep in deps)).map(([, name]) => name);
}

// every package.json in the project, the root one first
export function manifests(ctx: Context): PackageJson[] {
  let list = ctx.cache.get('manifests') as PackageJson[] | undefined;
  if (!list) {
    const nested = ctx.files.filter((f) => f.endsWith('/package.json') && !f.includes('node_modules/'));
    list = [ctx.pkg, ...nested.map((f) => readJson<PackageJson>(join(ctx.root, f)))].filter((p): p is PackageJson => Boolean(p));
    ctx.cache.set('manifests', list);
  }
  return list;
}

// dependencies of the whole project: in a monorepo the tools often live in the apps, not the root
export function projectDeps(ctx: Context): Record<string, string> {
  return Object.assign({}, ...manifests(ctx).map(allDeps));
}

const BUILD_DIRS = new Set(['dist', 'distribution', 'build', 'lib', 'out', 'esm', 'cjs']);

// source files behind a published package's main/exports: "./dist/index.js" comes from src/index.ts, source/index.ts or index.ts
export function publicEntries(ctx: Context): Set<string> {
  const pkg = ctx.pkg;
  if (!pkg || pkg.private === true) return new Set();
  const targets: string[] = [];
  const collect = (v: unknown) => {
    if (typeof v === 'string') targets.push(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(collect);
  };
  collect([pkg.main, pkg.module, pkg.types, pkg.typings, pkg.exports, pkg.bin]);
  const stems = new Set<string>();
  for (const t of targets) {
    const parts = t
      .replace(/^\.\//, '')
      .replace(/(\.d)?\.[mc]?[jt]sx?$/, '')
      .split('/');
    stems.add(parts.join('/'));
    if (BUILD_DIRS.has(parts[0])) {
      stems.add(parts.slice(1).join('/'));
      for (const dir of ['src', 'source', 'lib']) stems.add([dir, ...parts.slice(1)].join('/'));
    }
  }
  const files = sourceFiles(ctx);
  const api = new Set(files.filter((f) => stems.has(f.replace(/\.[mc]?[jt]sx?$/, ''))));
  // whatever the entry re-exports is public too
  const byStem = new Map(files.map((f) => [f.replace(/\.[mc]?[jt]sx?$/, ''), f]));
  const queue = [...api];
  while (queue.length) {
    const file = queue.pop()!;
    for (const m of readText(ctx, file).matchAll(/^export\s[^;]*?from\s+['"](\.{1,2}\/[^'"]+)['"]/gm)) {
      const stem = posix.join(posix.dirname(file), m[1]).replace(/\.[mc]?[jt]sx?$/, '');
      const target = byStem.get(stem) ?? byStem.get(`${stem}/index`);
      if (target && !api.has(target)) {
        api.add(target);
        queue.push(target);
      }
    }
  }
  return api;
}

export function installed(ctx: Context): boolean {
  return existsSync(join(ctx.root, 'node_modules'));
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
      const sub = join(dir, e.name);
      // another checkout or repo inside: a worktree, a submodule, a cloned example
      if (!SKIP_DIRS.has(e.name) && !existsSync(join(sub, '.git'))) walk(root, sub, out);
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
  const byConfig = matcher(config.ignore);
  const generatedFiles = new Set(files.filter((f) => generated(root, f)));
  // code nobody writes by hand: Prisma and GraphQL clients, protobuf, OpenAPI
  const ignored = (file: string) => byConfig(file) || generatedFiles.has(file.replace(/:\d+(-\d+)?$/, ''));
  files = files.filter((f) => !ignored(f));

  return {
    root,
    pkg,
    pm,
    lockfiles,
    typescript: 'typescript' in deps || files.some((f) => /(^|\/)tsconfig\.json$/.test(f) || /\.(m|c)?tsx?$/.test(f)),
    frameworks: frameworksOf(pkg),
    monorepo: Boolean(pkg?.workspaces) || pnpmWorkspace(root) || existsSync(join(root, 'lerna.json')),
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

const GENERATED_PATH = /(^|\/)(__generated__|generated|\.source)\/|\.generated\.|\.gen\.[cm]?[jt]sx?$|_pb\.(js|d\.ts)$/;
const GENERATED_MARK = /@generated|do not edit|auto-?generated|this (file|code) (is|was) generated|generated by /i;

function generated(root: string, file: string): boolean {
  if (!SOURCE_RE.test(file)) return false;
  if (GENERATED_PATH.test(file)) return true;
  let fd: number | undefined;
  try {
    fd = openSync(join(root, file), 'r');
    const head = Buffer.alloc(400);
    const n = readSync(fd, head, 0, head.length, 0);
    return GENERATED_MARK.test(head.toString('utf8', 0, n));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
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

// pnpm-workspace.yaml also holds settings (catalogs, onlyBuiltDependencies) in single-package projects
function pnpmWorkspace(root: string): boolean {
  try {
    return /^packages:[ \t]*(\r?\n[ \t]*-|\[[ \t]*[^\]\s])/m.test(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'));
  } catch {
    return false;
  }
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
// x.test.ts, x.spec.ts, and Deno's x_test.ts
export const TEST_RE = /(\.|\/|_)(test|spec)\.(m|c)?(j|t)sx?$|(^|\/)(__tests__|test|tests|test-d|e2e)\/|\.test-d\.tsx?$/;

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
