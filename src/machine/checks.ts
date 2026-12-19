import { totalmem } from 'node:os';
import { basename } from 'node:path';
import { once } from '../context.js';
import type { Check } from '../types.js';
import { bytes, list, plural } from '../util.js';
import { ago, bunch, scanMachine, type NodeApp } from './scan.js';

const CLEAN = 'npx doctor-project machine --clean';

function appLine(app: NodeApp, now: number): string {
  const where = app.project ? ` in ${basename(app.project)}` : '';
  return `${app.label}${where}, ${ago(now - app.started)}, ${bytes(app.rss)}`;
}

export const processes: Check = {
  id: 'processes',
  level: 'machine',
  category: 'processes',
  async run(ctx) {
    const { apps, snapshot } = await once(ctx, 'machine', scanMachine);
    const stale = apps.filter((a) => a.reasons.length);
    if (!apps.length) return { status: 'ok', summary: 'No node processes running' };
    if (!stale.length) return { status: 'ok', summary: `${plural(apps.length, 'node process')} running, none look abandoned` };
    const held = stale.reduce((s, a) => s + a.rss, 0);
    return {
      status: held >= 1e9 || stale.length >= 5 ? 'error' : 'warn',
      summary: `${plural(stale.length, 'abandoned node process')} holding ${bytes(held)}`,
      issues: bunch(stale).map((b) => ({
        message: `${appLine({ ...b.first, rss: b.rss, started: b.started }, snapshot.taken)}${b.apps.length > 1 ? ` (×${b.apps.length})` : ''}: ${b.first.reasons.join(', ')}`,
      })),
      advice: `Stop ${plural(stale.length, 'abandoned node process')} (${bytes(held)})`,
      command: CLEAN,
      minutes: 1,
    };
  },
};

export const ports: Check = {
  id: 'ports',
  level: 'machine',
  category: 'ports',
  async run(ctx) {
    const { apps } = await once(ctx, 'machine', scanMachine);
    const serving = apps.filter((a) => a.ports.length && !['agent', 'editor', 'mcp', 'service'].includes(a.kind));
    const blocked = serving.filter((a) => a.reasons.length);
    if (blocked.length) {
      const taken = blocked.map((a) => a.ports[0]);
      // no advice of its own: stopping the processes (the check above) frees the ports
      return {
        status: 'warn',
        summary: `${taken.length === 1 ? 'Port' : 'Ports'} ${list(taken.map(String), 5)} held by abandoned ${blocked.length === 1 ? 'process' : 'processes'}`,
        issues: blocked.map((a) => ({ message: `:${a.ports.join(', :')}  ${a.label}` })),
      };
    }
    if (!serving.length) return { status: 'ok', summary: 'No dev servers holding ports' };
    return {
      status: 'ok',
      summary: `Ports in use: ${list(
        serving.map((a) => `${a.ports[0]} (${a.label})`),
        4,
      )}`,
    };
  },
};

export const memory: Check = {
  id: 'memory',
  level: 'machine',
  category: 'memory',
  async run(ctx) {
    const { apps } = await once(ctx, 'machine', scanMachine);
    const used = apps.reduce((s, a) => s + a.rss, 0);
    const share = Math.round((used / totalmem()) * 100);
    const summary = `Node uses ${bytes(used)} (${share}% of RAM)`;
    if (share < 25) return { status: 'ok', summary };
    const heavy = [...apps].sort((a, b) => b.rss - a.rss).slice(0, 3);
    return {
      status: share >= 50 ? 'error' : 'warn',
      summary: `${summary}, mostly ${heavy[0].label} (${bytes(heavy[0].rss)})`,
      issues: heavy.map((a) => ({ message: `${a.label}${a.project ? ` in ${basename(a.project)}` : ''}: ${bytes(a.rss)}, pid ${a.pid}` })),
      advice: `Close node processes you don't need: ${list(
        heavy.map((a) => `${a.label} ${bytes(a.rss)}`),
        3,
      )}`,
      command: 'npx doctor-project machine',
      minutes: 1,
      score: share >= 50 ? 0 : 0.5,
    };
  },
};
