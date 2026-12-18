import { basename } from 'node:path';
import pc from 'picocolors';
import type { StaleProject } from '../machine/modules.js';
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

export function renderMachine(apps: NodeApp[], now: number, modules: { root: string; stale: StaleProject[] } | null): string {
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

  const ram = flagged.reduce((s, a) => s + a.rss, 0);
  const disk = modules?.stale.reduce((s, p) => s + p.bytes, 0) ?? 0;
  if (flagged.length || disk) {
    const parts = [ram && `${bytes(ram)} of RAM`, disk && `${bytes(disk)} of disk`].filter(Boolean);
    out.push(`  Can free ${pc.bold(parts.join(' and '))}`);
    out.push(`    ${pc.cyan('$ npx repodoctor machine --clean')}`, '');
  } else {
    out.push(`  ${pc.green('Nothing abandoned. Nice.')}`, '');
  }
  return out.join('\n');
}
