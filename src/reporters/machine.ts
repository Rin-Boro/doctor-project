import { basename } from 'node:path';
import pc from 'picocolors';
import type { PackageCache } from '../machine/caches.js';
import type { Junk } from '../machine/junk.js';
import type { StaleProject } from '../machine/modules.js';
import type { Server } from '../machine/servers.js';
import { ago, bunch, type NodeApp } from '../machine/scan.js';
import { bytes } from '../util.js';

const QUIET = new Set(['agent', 'editor', 'service', 'mcp']);

function pad(s: string, n: number) {
  return s.length >= n ? s : s + ' '.repeat(n - s.length);
}

function cut(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function since(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  if (days < 60) return `${days} days`;
  if (days < 730) return `${Math.floor(days / 30)} months`;
  return `${Math.floor(days / 365)} years`;
}

export interface MachineExtras {
  servers?: Server[];
  allServers?: boolean;
  caches?: PackageCache[] | null;
  junk?: Junk[] | null;
}

export function renderMachine(
  apps: NodeApp[],
  now: number,
  modules: { root: string; stale: StaleProject[] } | null,
  extras: MachineExtras = {},
): string {
  const out: string[] = ['', `  ${pc.bold('🩺 RepoDoctor')}  machine`, ''];
  const total = apps.reduce((s, a) => s + a.rss, 0);
  const flagged = apps.filter((a) => a.reasons.length);

  if (!apps.length) out.push(`  ${pc.bold('Node processes')}  ${pc.green('none running')}`, '');
  else {
    out.push(`  ${pc.bold('Node processes')}  ${apps.length} running, ${bytes(total)}`);
    const rows = bunch(apps).map((b) => ({
      app: b.first,
      cells: [
        String(b.first.pid),
        cut(b.first.label, 32) + (b.apps.length > 1 ? ` ×${b.apps.length}` : ''),
        cut(b.first.project ? basename(b.first.project) : '', 20),
        ago(now - b.started),
        bytes(b.rss),
        b.first.ports.length ? `:${b.first.ports[0]}${b.first.ports.length > 1 ? '+' : ''}` : '',
      ],
    }));
    const widths = rows[0].cells.map((_, i) => Math.max(...rows.map((r) => r.cells[i].length)));
    for (const { app, cells } of rows) {
      const text = cells.map((c, i) => (i === 0 || i >= 3 ? c.padStart(widths[i]) : pad(c, widths[i]))).join('  ');
      const quiet = [QUIET.has(app.kind) ? app.kind : '', app.via ? `via ${app.via}` : ''].filter(Boolean).join(', ');
      const note = app.reasons.length ? pc.red(app.reasons.join(', ')) : quiet && pc.dim(quiet);
      const mark = app.reasons.length ? pc.red('✗') : ' ';
      const line = `    ${mark} ${text}${note ? `  ${note}` : ''}`;
      out.push(QUIET.has(app.kind) && !app.reasons.length ? pc.dim(line) : line);
    }
    out.push('');
  }

  const list = extras.servers ?? [];
  if (list.length) {
    const shown = list.filter(
      (s) => s.kind === 'dev' || (extras.allServers && s.kind === 'app') || (extras.allServers && s.kind === 'system'),
    );
    out.push(`  ${pc.bold('Servers')}  ${shown.length ? `${shown.length} listening` : pc.green('no dev servers running')}`);
    const width = Math.max(0, ...shown.map((s) => Math.min(s.label.length, 44)));
    for (const s of shown) {
      const net = s.exposed ? pc.yellow('reachable from the network') : pc.dim('this computer only');
      out.push(`    ${pc.cyan(`:${s.port}`.padEnd(7))} ${pad(cut(s.label, 44), width)}  ${pc.dim(`${s.process} ${s.pid}`)}  ${net}`);
    }
    if (!extras.allServers) {
      const others = new Map<string, { ports: number; exposed: boolean }>();
      for (const s of list.filter((x) => x.kind === 'app')) {
        const o = others.get(s.label) ?? { ports: 0, exposed: false };
        o.ports++;
        o.exposed ||= s.exposed;
        others.set(s.label, o);
      }
      const system = list.filter((s) => s.kind === 'system').length;
      if (others.size || system) {
        const names = [...others].map(([name, o]) => `${name}${o.ports > 1 ? ` ×${o.ports}` : ''}${o.exposed ? '*' : ''}`);
        out.push(pc.dim(`    also listening: ${[...names, system ? `${system} system ports` : ''].filter(Boolean).join(', ')}`));
        if ([...others.values()].some((o) => o.exposed)) out.push(pc.dim('    * reachable from the network. All of them: --all-servers'));
        else out.push(pc.dim('    all of them: --all-servers'));
      }
    }
    out.push('');
  }

  if (modules) {
    const where = pc.dim(`in ${modules.root}, untouched for 30+ days`);
    if (!modules.stale.length) out.push(`  ${pc.bold('Forgotten node_modules')}  ${pc.green('none')} ${where}`, '');
    else {
      const size = modules.stale.reduce((s, p) => s + p.bytes, 0);
      out.push(`  ${pc.bold('Forgotten node_modules')}  ${bytes(size)} ${where}`);
      const width = Math.max(...modules.stale.map((p) => p.name.length));
      for (const p of modules.stale) {
        out.push(`      ${pad(p.name, width)}  ${bytes(p.bytes).padStart(8)}  ${pc.dim(`${since(now - p.lastActive)} ago`)}`);
      }
      out.push('');
    }
  }

  if (extras.caches?.length) {
    const size = extras.caches.reduce((s, c) => s + c.bytes, 0);
    out.push(`  ${pc.bold('Package caches')}  ${bytes(size)} ${pc.dim('safe to clear, installs download again what they need')}`);
    const width = Math.max(...extras.caches.map((c) => c.tool.length));
    for (const c of extras.caches) {
      const how = c.command ? pc.cyan(`$ ${c.command}`) : pc.dim(c.dirs.join(', '));
      out.push(`      ${pad(c.tool, width)}  ${bytes(c.bytes).padStart(8)}  ${how}`);
    }
    out.push(pc.dim('      machine --clean or --watch clears them'));
    out.push('');
  }

  for (const j of extras.junk ?? []) {
    out.push(`  ${pc.bold(j.title)}  ${j.bytes ? bytes(j.bytes) : ''}`);
    for (const line of j.lines) out.push(`      ${line}`);
    if (j.command) out.push(`      ${pc.cyan(`$ ${j.command}`)}`);
    if (j.note) out.push(pc.dim(`      ${j.note}`));
    if (j.dirs?.length) out.push(pc.dim('      machine --clean deletes them'));
    out.push('');
  }

  const ram = flagged.reduce((s, a) => s + a.rss, 0);
  const disk = modules?.stale.reduce((s, p) => s + p.bytes, 0) ?? 0;
  if (flagged.length || disk) {
    const parts = [ram && `${bytes(ram)} of RAM`, disk && `${bytes(disk)} of disk`].filter(Boolean);
    out.push(`  Can free ${pc.bold(parts.join(' and '))}`);
    out.push(`    ${pc.cyan('$ npx repodoctor machine --clean')}`, '');
    out.push(pc.dim('  Live view with CPU, memory and what to close: npx repodoctor machine --watch'), '');
  } else {
    out.push(`  ${pc.green('Nothing abandoned. Nice.')}`, '');
  }
  return out.join('\n');
}
