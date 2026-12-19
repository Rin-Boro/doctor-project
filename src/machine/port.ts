import * as p from '@clack/prompts';
import pc from 'picocolors';
import { bytes } from '../util.js';
import { ago, analyze, type NodeApp } from './scan.js';
import { servers, type Server } from './servers.js';
import { snapshot, treeOf, type Snapshot } from './snapshot.js';
import { stopApps } from './stop.js';

export interface PortOwner {
  port: number;
  server?: Server;
  started?: number;
  rss?: number;
  cmd?: string;
  cwd?: string;
  // the closest port above that nothing listens on
  free?: number;
}

export function portOwner(snap: Snapshot, list: Server[], port: number): PortOwner {
  const server = list.find((s) => s.port === port);
  if (!server) return { port };
  const taken = new Set(snap.listeners.map((l) => l.port));
  let free: number | undefined;
  for (let n = port + 1; n < port + 50 && n < 65536; n++) {
    if (!taken.has(n)) {
      free = n;
      break;
    }
  }
  const node = server.node;
  const proc = snap.procs.get(node?.pid ?? server.pid);
  return {
    port,
    server,
    free,
    started: node?.started ?? proc?.started,
    rss: node?.rss ?? (proc ? treeOf(snap, proc).reduce((s, x) => s + x.rss, 0) : undefined),
    cmd: node?.cmd ?? proc?.cmd,
    cwd: node?.project ?? node?.cwd ?? proc?.cwd,
  };
}

function manualStop(pid: number) {
  return process.platform === 'win32' ? `taskkill /PID ${pid} /T /F` : `kill ${pid}`;
}

export async function portCommand(ports: string[], opts: { kill?: boolean; json?: boolean }) {
  const nums = ports.map(Number);
  const bad = ports.filter((_, i) => !Number.isInteger(nums[i]) || nums[i] < 1 || nums[i] > 65535);
  if (!nums.length || bad.length) {
    console.error(`Not a port: ${bad.join(', ') || '(none given)'}. Usage: doctor-project port 3000 [5173 …]`);
    process.exit(2);
  }
  const snap = await snapshot();
  const list = servers(snap, analyze(snap));
  const owners = nums.map((n) => portOwner(snap, list, n));

  if (opts.json) {
    console.log(
      JSON.stringify(
        owners.map(({ server, ...o }) => ({
          ...o,
          pid: server?.pid,
          label: server?.label,
          process: server?.process,
          exposed: server?.exposed,
          addresses: server?.addresses,
          stoppable: Boolean(server?.node && !server.node.protected),
        })),
        null,
        2,
      ),
    );
    return;
  }

  const stoppable: NodeApp[] = [];
  console.log();
  for (const o of owners) {
    const s = o.server;
    if (!s) {
      console.log(`  ${pc.bold(String(o.port))}  ${pc.green('free')}\n`);
      continue;
    }
    console.log(`  ${pc.bold(String(o.port))}  ${s.label} ${pc.dim(`pid ${s.pid}, ${s.process}`)}`);
    const facts = [
      o.started && (snap.taken - o.started < 60_000 ? 'just started' : `running ${ago(snap.taken - o.started)}`),
      o.rss && bytes(o.rss),
      s.exposed ? pc.yellow(`open to the network (${s.addresses.join(', ')})`) : 'this computer only',
    ].filter(Boolean);
    console.log(`        ${facts.join(' · ')}`);
    if (o.cwd) console.log(`        ${pc.dim(o.cwd)}`);
    if (o.cmd) console.log(`        ${pc.dim(o.cmd.length > 140 ? `${o.cmd.slice(0, 140)}…` : o.cmd)}`);
    if (s.node?.reasons.length) console.log(`        ${pc.yellow(s.node.reasons.join(', '))}`);
    if (o.free) console.log(`        ${pc.dim(`${o.free} is free`)}`);
    if (s.node?.protected) console.log(`        ${pc.dim('belongs to an agent or a process manager, left alone')}`);
    else if (s.node) {
      if (!stoppable.includes(s.node)) stoppable.push(s.node);
    } else console.log(`        ${pc.dim(`not a node process, stop it yourself if you're sure: ${manualStop(s.pid)}`)}`);
    console.log();
  }
  if (!stoppable.length) return;

  if (!opts.kill) {
    if (!process.stdin.isTTY) {
      console.log(pc.dim('  Run with --kill to stop it.\n'));
      return;
    }
    const ok = await p.confirm({ message: stoppable.length === 1 ? `Stop ${stoppable[0].label}?` : `Stop these ${stoppable.length}?` });
    if (p.isCancel(ok) || !ok) return;
  }
  for (const r of await stopApps(stoppable)) {
    const mark = r.ok ? pc.green('✓') : pc.red('✗');
    console.log(`  ${mark} ${r.app.label} ${pc.dim(`pid ${r.app.pid}`)}${r.error ? pc.red(`  ${r.error}`) : ''}`);
  }
  console.log();
}
