import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { allDeps, manifests, readJson, type Context, type PackageJson } from '../context.js';
import type { Check, Issue } from '../types.js';
import { list, plural } from '../util.js';
import { removeCmd } from './dependencies.js';

// what people move to when the message doesn't say
const REPLACEMENTS: Record<string, string> = {
  request: 'fetch (built into Node 18+), undici or ky',
  'request-promise': 'fetch (built into Node 18+), undici or ky',
  'request-promise-native': 'fetch (built into Node 18+), undici or ky',
  'node-sass': 'sass',
  tslint: 'eslint with typescript-eslint',
  'babel-eslint': '@babel/eslint-parser',
  'eslint-plugin-node': 'eslint-plugin-n',
  'eslint-config-prettier': '',
  querystring: 'URLSearchParams',
  mkdirp: 'fs.mkdir(dir, { recursive: true })',
  'node-fetch': 'fetch (built into Node 18+)',
  'core-js': '',
  'react-scripts': 'Vite or Next.js',
  'apollo-server': '@apollo/server',
  'apollo-server-express': '@apollo/server',
  'subscriptions-transport-ws': 'graphql-ws',
  '@next/font': 'next/font',
  'popper.js': '@floating-ui/dom',
  moment: 'date-fns or dayjs',
};

export interface Deprecation {
  name: string;
  version: string;
  message: string;
  // the newest version is deprecated too: updating won't help
  dead: boolean;
  latest?: string;
  // the closest version that isn't deprecated: same major when there is one
  fix?: string;
  // a @types package for a library that ships its own types
  stub?: boolean;
}

function npmrcRegistry(root: string): { registry: string; scoped: Set<string> } {
  let registry = 'https://registry.npmjs.org/';
  const scoped = new Set<string>();
  for (const file of [join(homedir(), '.npmrc'), join(root, '.npmrc')]) {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(@[\w-]+:)?registry\s*=\s*(\S+)/);
      if (!m) continue;
      if (m[1]) scoped.add(m[1].slice(0, -1));
      else registry = m[2].endsWith('/') ? m[2] : `${m[2]}/`;
    }
  }
  return { registry, scoped };
}

function installedVersion(ctx: Context, name: string, dirs: string[]): string | undefined {
  for (const dir of dirs) {
    const v = readJson<PackageJson>(join(ctx.root, dir, 'node_modules', name, 'package.json'))?.version;
    if (typeof v === 'string') return v;
  }
  const lock = readJson<{ packages?: Record<string, { version?: string }> }>(join(ctx.root, 'package-lock.json'));
  return lock?.packages?.[`node_modules/${name}`]?.version;
}

const parts = (v: string) => v.split(/[.+-]/).slice(0, 3).map(Number);
const newer = (a: string, b: string) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

// without node_modules or a lockfile: the newest release a ^ or ~ range would pick
export function pickVersion(range: string, versions: string[]): string | undefined {
  const base = range.replace(/^[\^~>=v\s]+/, '').split(/\s/)[0];
  if (!/^\d+(\.\d+){0,2}$/.test(base)) return undefined;
  if (versions.includes(base) && !/^[\^~]/.test(range)) return base;
  const [maj, min] = parts(base);
  const fits = versions.filter((v) => {
    if (/-/.test(v)) return false;
    const [a, b] = parts(v);
    return a === maj && (!range.startsWith('~') || b === min) && !newer(base, v);
  });
  return fits.sort((a, b) => (newer(a, b) ? -1 : 1))[0];
}

async function registryInfo(registry: string, name: string) {
  const url = `${registry}${name.replace('/', '%2F')}`;
  const res = await fetch(url, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return null;
  return (await res.json()) as { 'dist-tags'?: { latest?: string }; versions?: Record<string, { deprecated?: string }> };
}

// a library with its own .d.ts makes its @types package pointless
function shipsTypes(ctx: Context, name: string, dirs: string[]): boolean {
  for (const dir of dirs) {
    const base = join(ctx.root, dir, 'node_modules', name);
    const pkg = readJson<PackageJson & { types?: string; typings?: string; exports?: unknown }>(join(base, 'package.json'));
    if (!pkg) continue;
    if (pkg.types || pkg.typings || existsSync(join(base, 'index.d.ts'))) return true;
    if (JSON.stringify(pkg.exports ?? '').includes('"types"')) return true;
  }
  return false;
}

const typesTarget = (name: string) => {
  const bare = name.slice('@types/'.length);
  return bare.includes('__') ? `@${bare.replace('__', '/')}` : bare;
};

export async function findDeprecated(ctx: Context): Promise<Deprecation[] | null> {
  const deps = new Map<string, string>();
  for (const pkg of manifests(ctx)) {
    for (const [name, range] of Object.entries({ ...pkg.devDependencies, ...pkg.dependencies })) {
      if (/^(workspace|file|link|git|github|https?|npm):/.test(range) || deps.has(name)) continue;
      deps.set(name, range);
    }
  }
  if (!deps.size) return [];
  const nested = ctx.files.filter((f) => f.endsWith('/package.json') && !f.includes('node_modules/'));
  const dirs = ['.', ...nested.map((f) => dirname(f))];
  const { registry, scoped } = npmrcRegistry(ctx.root);

  const out: Deprecation[] = [];
  let failures = 0;
  const names = [...deps.keys()];
  // a handful at a time: some registries rate-limit
  for (let i = 0; i < names.length; i += 8) {
    await Promise.all(
      names.slice(i, i + 8).map(async (name) => {
        if (name.startsWith('@types/')) {
          const target = typesTarget(name);
          if (deps.has(target) && shipsTypes(ctx, target, dirs)) {
            out.push({ name, version: '', message: `${target} ships its own types`, dead: true, stub: true });
            return;
          }
        }
        // private scopes need auth we don't have; they're the owner's business anyway
        const scope = name.startsWith('@') ? name.split('/')[0] : '';
        if (scope && scoped.has(scope)) return;
        const info = await registryInfo(registry, name).catch(() => {
          failures++;
          return null;
        });
        if (!info?.versions) return;
        const versions = Object.keys(info.versions);
        const version = installedVersion(ctx, name, dirs) ?? pickVersion(deps.get(name)!, versions);
        if (!version) return;
        const message = info.versions[version]?.deprecated;
        if (!message) return;
        const latest = info['dist-tags']?.latest;
        const ok = versions.filter((v) => !/-/.test(v) && !info.versions![v].deprecated && newer(v, version));
        const best = (list: string[]) => list.sort((a, b) => (newer(a, b) ? -1 : 1))[0];
        const fix = best(ok.filter((v) => parts(v)[0] === parts(version)[0])) ?? best(ok);
        out.push({ name, version, message: message.trim(), dead: Boolean(latest && info.versions[latest]?.deprecated), latest, fix });
      }),
    );
  }
  if (failures && failures === names.length) return null;
  return out.sort((a, b) => Number(b.dead) - Number(a.dead) || a.name.localeCompare(b.name));
}

const short = (s: string) => (s.length > 160 ? `${s.slice(0, 157)}…` : s);

export const deprecatedDeps: Check = {
  id: 'deps-deprecated',
  level: 'project',
  category: 'dependencies',
  slow: true,
  async run(ctx) {
    if (!ctx.pkg) return { status: 'skip', summary: 'No package.json' };
    const found = await findDeprecated(ctx);
    if (found === null) return { status: 'skip', summary: "The registry didn't answer, deprecations weren't checked" };
    if (!found.length) return { status: 'ok', summary: 'No deprecated dependencies' };

    const stubs = found.filter((d) => d.stub);
    const dead = found.filter((d) => d.dead && !d.stub);
    const old = found.filter((d) => !d.dead);
    const issues: Issue[] = found.map((d) => {
      if (d.stub) return { message: `${d.name} is not needed: ${d.message}` };
      const instead = REPLACEMENTS[d.name] ? `; people move to ${REPLACEMENTS[d.name]}` : '';
      return d.dead
        ? { message: `${d.name} is deprecated: ${short(d.message)}${instead}` }
        : { message: `${d.name}@${d.version} is deprecated${d.fix ? `, ${d.fix} is fine` : ''}: ${short(d.message)}` };
    });
    const bits = [
      dead.length && `${plural(dead.length, 'package')} no longer maintained`,
      old.length && `${plural(old.length, 'deprecated version')}`,
      stubs.length && `${stubs.length} unneeded @types`,
    ].filter(Boolean);
    const update = { npm: 'npm install', pnpm: 'pnpm add', yarn: 'yarn add', bun: 'bun add' }[ctx.pm];
    return {
      status: dead.length || old.length ? 'warn' : 'ok',
      summary: bits.join(', '),
      issues,
      advice: dead.length
        ? `Replace ${list(dead.map((d) => d.name))}: they get no more fixes, security ones included`
        : old.length
          ? `Update ${list(old.map((d) => (d.fix ? `${d.name} to ${d.fix}` : d.name)))}${
              old.some((d) => d.fix && parts(d.fix)[0] > parts(d.version)[0])
                ? old.length > 1
                  ? ' (some are major upgrades, read their migration guides)'
                  : ' (a major upgrade, read its migration guide)'
                : ''
            }`
          : `Remove ${list(stubs.map((d) => d.name))}`,
      command: dead.length
        ? undefined
        : old.length
          ? // in a monorepo the package may live in a workspace; a root install would put it in the wrong place
            old.every((d) => d.fix && allDeps(ctx.pkg)[d.name])
            ? `${update} ${old.map((d) => `${d.name}@${d.fix}`).join(' ')}`
            : undefined
          : removeCmd(
              ctx,
              stubs.map((d) => d.name),
            ),
      minutes: dead.length * 30 + old.length * 5 + stubs.length,
      score: Math.max(0.3, 1 - dead.length * 0.12 - old.length * 0.05 - stubs.length * 0.02),
    };
  },
};
