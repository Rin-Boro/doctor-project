import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit, type Vulnerability } from '../checks/audit.js';
import type { Context } from '../context.js';
import { run } from '../exec.js';
import { compare, parse, sameLine, satisfies } from '../semver.js';
import { list, plural } from '../util.js';
import type { Fix } from './fixers.js';

export interface Bump {
  name: string;
  from: string;
  to: string;
  severity: string;
}

export interface VulnPlan {
  // in package.json: the spec moves to the fixed version
  direct: (Bump & { spec: string; next: string })[];
  // deeper in the tree: the lockfile is refreshed, as far as the parents' ranges allow
  nested: Bump[];
  // no fixed version without a breaking upgrade
  stuck: { name: string; version: string }[];
}

// the first release after this version, on the same line, that no advisory covers
export function fixedVersion(version: string, range: string, published: string[]): string | undefined {
  return published
    .filter((p) => !parse(p)?.[3] && compare(p, version) > 0 && sameLine(p, version) && !satisfies(p, range))
    .sort(compare)[0];
}

// "^5.4.1" → "^5.4.21"; anything that isn't a plain version range is left to a person
export function bumpSpec(spec: string, to: string): string | undefined {
  const m = /^(\^|~|>=|=)?\s*v?(\d+(?:\.\d+){0,2})$/.exec(spec.trim());
  if (!m || compare(m[2], to) >= 0) return undefined;
  return `${m[1] ?? ''}${to}`;
}

export function planVulnFixes(vulns: Vulnerability[], specs: Record<string, string>, published: Record<string, string[]>): VulnPlan {
  const plan: VulnPlan = { direct: [], nested: [], stuck: [] };
  for (const v of vulns) {
    if (!v.range || v.severity === 'info') continue;
    for (const version of (v.installed ?? []).filter((x) => satisfies(x, v.range!))) {
      const to = fixedVersion(version, v.range, published[v.name] ?? []);
      if (!to) {
        plan.stuck.push({ name: v.name, version });
        continue;
      }
      const spec = specs[v.name];
      const next = spec && bumpSpec(spec, to);
      // the version package.json asks for is the one to move; nested copies of the same package follow their parents
      if (next && sameLine(spec.replace(/^[\^~>=v\s]+/, ''), version)) {
        if (!plan.direct.some((d) => d.name === v.name))
          plan.direct.push({ name: v.name, from: version, to, severity: v.severity, spec, next });
      } else plan.nested.push({ name: v.name, from: version, to, severity: v.severity });
    }
  }
  // a copy that leaves with its parent's update isn't stuck
  const moving = new Set(plan.direct.map((d) => d.name));
  const fixedBy = new Map(vulns.map((v) => [v.name, v.fixedBy]));
  plan.stuck = plan.stuck.filter((s) => !moving.has(fixedBy.get(s.name) ?? ''));
  return plan;
}

// package.json is edited as text, so its formatting and key order stay as they were
export function rewriteSpecs(text: string, bumps: { name: string; spec: string; next: string }[]): string {
  let out = text;
  for (const b of bumps) {
    const name = b.name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    const spec = b.spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`("${name}"\\s*:\\s*")${spec}(")`, 'g'), `$1${b.next}$2`);
  }
  return out;
}

// yarn 1 has no command to refresh a nested package: dropping its entries makes the next install resolve them again
export function dropFromYarnLock(text: string, names: Set<string>): string {
  const blocks = text.split(/\n(?=\S)/);
  return blocks
    .filter((block) => {
      const header = block.split('\n')[0];
      if (header.startsWith('#') || !header.endsWith(':')) return true;
      const specs = header
        .slice(0, -1)
        .split(/,\s*/)
        .map((s) => s.replace(/^"|"$/g, ''));
      return !specs.every((s) => names.has(s.slice(0, s.lastIndexOf('@'))));
    })
    .join('\n');
}

async function publishedVersions(ctx: Context, names: string[]): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  const queue = [...names];
  const worker = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const r = await run('npm', ['view', name, 'versions', '--json'], { cwd: ctx.root, timeout: 30_000 });
      try {
        const v = JSON.parse(r.stdout);
        out[name] = Array.isArray(v) ? v : [v];
      } catch {}
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return out;
}

const yarnClassic = (ctx: Context) => {
  try {
    return readFileSync(join(ctx.root, 'yarn.lock'), 'utf8').slice(0, 200).includes('yarn lockfile v1');
  } catch {
    return false;
  }
};

async function sh(ctx: Context, cmd: string, args: string[]) {
  const r = await run(cmd, args, { cwd: ctx.root, timeout: 600_000 });
  if (r.code !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
}

const install = (ctx: Context): [string, string[]] => [ctx.pm === 'bun' ? 'bun' : ctx.pm, ['install']];

export async function vulnFixes(ctx: Context): Promise<Fix[]> {
  if (!ctx.pkg || !ctx.lockfiles.length) return [];
  const r = await audit(ctx);
  if ('skip' in r || !r.vulns.length) return [];
  const names = [...new Set(r.vulns.filter((v) => v.range && v.installed?.length).map((v) => v.name))];
  if (!names.length) return [];
  const specs = { ...ctx.pkg.devDependencies, ...ctx.pkg.dependencies } as Record<string, string>;
  const plan = planVulnFixes(r.vulns, specs, await publishedVersions(ctx, names));
  const fixes: Fix[] = [];

  if (plan.direct.length) {
    const [cmd, args] = install(ctx);
    fixes.push({
      id: 'vulnerabilities',
      title: `Update ${list(plan.direct.map((d) => d.name))} to fixed versions in package.json`,
      preview: [...plan.direct.map((d) => `"${d.name}": "${d.spec}" → "${d.next}"  (${d.severity})`), `$ ${cmd} ${args.join(' ')}`],
      // same major, so nothing should break; the install still runs scripts, so it's checked like any other change
      safe: true,
      async apply() {
        const file = join(ctx.root, 'package.json');
        writeFileSync(file, rewriteSpecs(readFileSync(file, 'utf8'), plan.direct));
        await sh(ctx, cmd, args);
      },
    });
  }

  if (plan.nested.length) {
    const refresh = nestedRefresh(ctx, plan.nested);
    if (refresh) fixes.push(refresh);
  }

  if (plan.stuck.length) {
    const target = fixes.at(-1);
    const note = `Not fixed without a major upgrade: ${list([...new Set(plan.stuck.map((s) => `${s.name} ${s.version}`))], 6)}`;
    if (target) target.preview.push(note);
  }
  return fixes;
}

function nestedRefresh(ctx: Context, bumps: Bump[]): Fix | null {
  const names = [...new Set(bumps.map((b) => b.name))];
  const preview = bumps.map((b) => `${b.name} ${b.from} → ${b.to} or what its parents allow  (${b.severity})`);
  const title = `Refresh ${plural(names.length, 'nested package')} in the lockfile: ${list(names, 4)}`;
  if (ctx.pm === 'npm')
    return {
      id: 'vulnerabilities',
      title,
      preview: [...preview, `$ npm update ${names.join(' ')}`],
      safe: true,
      apply: () => sh(ctx, 'npm', ['update', ...names]),
    };
  if (ctx.pm === 'yarn' && yarnClassic(ctx))
    return {
      id: 'vulnerabilities',
      title,
      preview: [...preview, `yarn.lock: their entries are dropped and resolved again`, '$ yarn install'],
      safe: true,
      async apply() {
        const file = join(ctx.root, 'yarn.lock');
        writeFileSync(file, dropFromYarnLock(readFileSync(file, 'utf8'), new Set(names)));
        await sh(ctx, 'yarn', ['install']);
      },
    };
  if (ctx.pm === 'yarn')
    return {
      id: 'vulnerabilities',
      title,
      preview: [...preview, `$ yarn up -R ${names.join(' ')}`],
      safe: true,
      apply: () => sh(ctx, 'yarn', ['up', '-R', ...names]),
    };
  if (ctx.pm === 'pnpm' && existsSync(join(ctx.root, 'pnpm-lock.yaml'))) {
    // pnpm keeps nested versions where they are; an override per vulnerable line moves them, and only within that line
    const overrides = Object.fromEntries(bumps.map((b) => [`${b.name}@>=${lineStart(b.from)} <${b.to}`, `^${b.to}`]));
    return {
      id: 'vulnerabilities',
      title,
      preview: [...preview, ...Object.entries(overrides).map(([k, v]) => `pnpm.overrides "${k}": "${v}"`), '$ pnpm install'],
      // overrides stay in package.json after the fix, and someone has to remove them one day
      safe: false,
      async apply() {
        const file = join(ctx.root, 'package.json');
        const pkg = JSON.parse(readFileSync(file, 'utf8'));
        pkg.pnpm = { ...pkg.pnpm, overrides: { ...pkg.pnpm?.overrides, ...overrides } };
        const indent = /^(\s+)"/m.exec(readFileSync(file, 'utf8'))?.[1] ?? '  ';
        writeFileSync(file, `${JSON.stringify(pkg, null, indent)}\n`);
        await sh(ctx, 'pnpm', ['install']);
      },
    };
  }
  return null;
}

const lineStart = (v: string) => {
  const p = parse(v)!;
  return p[0] > 0 ? `${p[0]}.0.0` : `0.${p[1]}.0`;
};
