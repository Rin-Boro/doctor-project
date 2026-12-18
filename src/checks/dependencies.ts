import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { allDeps, installed as hasModules, readJson, type Context, type PackageJson } from '../context.js';
import { knip } from '../engines.js';
import { migrationFor } from './migrations.js';
import { run } from '../exec.js';
import type { Check } from '../types.js';
import { list, plural } from '../util.js';

export function removeCmd(ctx: Context, names: string[], manifest = 'package.json'): string {
  const dir = dirname(manifest);
  if (dir === '.') {
    const verb = { npm: 'npm uninstall', pnpm: 'pnpm remove', yarn: 'yarn remove', bun: 'bun remove' }[ctx.pm];
    return `${verb} ${names.join(' ')}`;
  }
  const name = readJson<PackageJson>(join(ctx.root, manifest))?.name ?? dir;
  const deps = names.join(' ');
  switch (ctx.pm) {
    case 'pnpm':
      return `pnpm --filter ${name} remove ${deps}`;
    case 'yarn':
      return `yarn workspace ${name} remove ${deps}`;
    case 'bun':
      return `bun remove --cwd ${dir} ${deps}`;
    default:
      return `npm uninstall -w ${dir} ${deps}`;
  }
}

export function addDevCmd(ctx: Context, name: string): string {
  return ctx.pm === 'npm' ? `npm i -D ${name}` : `${ctx.pm} add -D ${name}`;
}

function installCmd(ctx: Context): string {
  return ctx.pm === 'npm' ? 'npm install' : `${ctx.pm} install`;
}

export const installed: Check = {
  id: 'deps-installed',
  level: 'project',
  category: 'dependencies',
  async run(ctx) {
    if (!ctx.pkg) return { status: 'skip', summary: 'No package.json' };
    if (!Object.keys(allDeps(ctx.pkg)).length) return { status: 'skip', summary: 'No dependencies' };
    if (hasModules(ctx)) return { status: 'ok', summary: 'Dependencies installed' };
    return {
      status: 'error',
      summary: 'Dependencies not installed',
      advice: 'Install dependencies',
      command: installCmd(ctx),
      minutes: 2,
    };
  },
};

export const unused: Check = {
  id: 'deps-unused',
  level: 'project',
  category: 'dependencies',
  async run(ctx) {
    if (!ctx.pkg) return { status: 'skip', summary: 'No package.json' };
    if (!hasModules(ctx))
      return {
        status: 'skip',
        summary: 'Install dependencies to check this: without them configs and plugins can’t be read and everything looks unused',
      };
    const report = await knip(ctx);
    if (!report) return { status: 'skip', summary: 'Could not analyze dependency usage' };

    const unusedDeps = [...report.dependencies, ...report.devDependencies];
    const names = unusedDeps.map((d) => d.name);
    const byManifest = new Map<string, string[]>();
    for (const d of unusedDeps) byManifest.set(d.file, [...(byManifest.get(d.file) ?? []), d.name]);
    const unlisted = [...new Set(report.unlisted.map((d) => d.name))];
    if (!names.length && !unlisted.length) return { status: 'ok', summary: 'No unused dependencies' };

    const issues = [
      ...unusedDeps.map((d) => ({ message: `unused: ${d.name}`, file: d.file })),
      ...unlisted.map((n) => ({ message: `used but not in package.json: ${n}` })),
    ];
    if (!names.length) {
      return {
        status: 'warn',
        summary: `${plural(unlisted.length, 'dependency')} used but not declared`,
        issues,
        advice: `Add ${list(unlisted)} to package.json`,
        minutes: 2,
      };
    }
    return {
      status: 'warn',
      summary: plural(names.length, 'unused dependency'),
      issues,
      advice: `Remove ${plural(names.length, 'unused dependency')}`,
      command: [...byManifest].map(([file, deps]) => removeCmd(ctx, deps, file)).join('\n'),
      minutes: 1 + Math.ceil(names.length / 5),
      score: Math.max(0, 1 - names.length * 0.1),
    };
  },
};

interface Outdated {
  current?: string;
  wanted?: string;
  latest?: string;
}

const major = (v?: string) => Number(v?.replace(/^[^\d]*/, '').split('.')[0]);

export const outdated: Check = {
  id: 'deps-outdated',
  level: 'project',
  category: 'dependencies',
  slow: true,
  async run(ctx) {
    if (!ctx.pkg || !Object.keys(allDeps(ctx.pkg)).length) return { status: 'skip', summary: 'No dependencies' };
    if (!existsSync(join(ctx.root, 'node_modules'))) return { status: 'skip', summary: 'Outdated check needs installed dependencies' };

    const args = ctx.pm === 'pnpm' ? ['outdated', '--format', 'json'] : ['outdated', '--json'];
    const r = await run(ctx.pm === 'pnpm' ? 'pnpm' : 'npm', args, { cwd: ctx.root, timeout: 45_000 });
    let data: Record<string, Outdated | Outdated[]>;
    try {
      data = JSON.parse(r.stdout || '{}');
    } catch {
      return { status: 'skip', summary: 'Could not check for outdated dependencies' };
    }

    const stale = Object.entries(data)
      .map(([name, info]) => ({ name, ...(Array.isArray(info) ? info[0] : info) }))
      // some packages put a release candidate on the latest tag; that's not an update to take
      .filter((d) => d.current && d.latest && d.current !== d.latest && !/-/.test(d.latest));
    if (!stale.length) return { status: 'ok', summary: 'Dependencies up to date' };

    const majors = stale.filter((d) => major(d.latest) > major(d.current));
    const update = { npm: 'npm update', pnpm: 'pnpm update', yarn: 'yarn upgrade', bun: 'bun update' }[ctx.pm];
    return {
      status: 'warn',
      summary: `${plural(stale.length, 'outdated dependency')}${majors.length ? ` (${majors.length} major)` : ''}`,
      issues: stale.map((d) => {
        if (major(d.latest) <= major(d.current)) return { message: `${d.name} ${d.current} → ${d.latest}` };
        const m = migrationFor(ctx.root, d.name, major(d.current), major(d.latest));
        const how = [m.codemod && `codemod: ${m.codemod}`, m.guide && `guide: ${m.guide}`].filter(Boolean).join(', ');
        return { message: `${d.name} ${d.current} → ${d.latest}, major${how ? ` (${how})` : ''}` };
      }),
      advice: majors.length ? `Update dependencies; review major bumps: ${list(majors.map((d) => d.name))}` : 'Update dependencies',
      command: update,
      minutes: 2 + majors.length * 10,
      score: Math.max(0.2, 1 - majors.length * 0.1 - (stale.length - majors.length) * 0.02),
    };
  },
};
