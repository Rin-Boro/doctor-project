import { readlinkSync } from 'node:fs';
import { basename } from 'node:path';
import { run } from '../exec.js';

export interface Proc {
  pid: number;
  ppid: number;
  name: string;
  // ms since epoch
  started: number;
  // bytes
  rss: number;
  // cpu seconds used so far
  cpu?: number;
  cmd?: string;
  cwd?: string;
}

export interface Listener {
  pid: number;
  port: number;
  // 127.0.0.1 and ::1 are only reachable from this computer; 0.0.0.0, :: and * from the network too
  address: string;
}

export interface Snapshot {
  procs: Map<number, Proc>;
  ports: Map<number, number[]>;
  listeners: Listener[];
  taken: number;
}

const NODE_LIKE = /^(node|nodejs|bun|deno)(\.exe)?$/i;
// npm, next and others overwrite process.title, which is what ps shows on mac and linux
const TITLES = /^(npm|npx|pnpm|yarn|next-server|nodemon)\b/;

export function isNode(p: Proc): boolean {
  return NODE_LIKE.test(p.name) || TITLES.test(p.name) || (p.cmd ? TITLES.test(p.cmd) : false);
}

const WIN_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
Get-CimInstance Win32_Process | ForEach-Object {
  $o = @{ p = $_.ProcessId; pp = $_.ParentProcessId; n = $_.Name; m = $_.WorkingSetSize; t = 0; u = ($_.KernelModeTime + $_.UserModeTime) / 1e7 }
  if ($_.CreationDate) { $o.t = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }
  if ($_.Name -match '^(node|bun|deno)\\.exe$') { $o.c = $_.CommandLine }
  $o
} | ConvertTo-Json -Compress
`;

export const WIN_PROCS = WIN_SCRIPT;

export function parseWindowsProcs(json: string): Proc[] {
  const rows = JSON.parse(json);
  return (Array.isArray(rows) ? rows : [rows]).map((r: any) => ({
    pid: r.p,
    ppid: r.pp,
    name: r.n ?? '',
    started: r.t || 0,
    rss: r.m ?? 0,
    cpu: r.u,
    cmd: r.c ?? undefined,
  }));
}

async function windowsProcs(): Promise<Proc[]> {
  const encoded = Buffer.from(WIN_SCRIPT, 'utf16le').toString('base64');
  const res = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    cwd: process.cwd(),
    timeout: 30_000,
  });
  if (res.code !== 0 || !res.stdout.trim()) throw new Error(`could not list processes: ${res.stderr.trim().split('\n')[0] ?? ''}`);
  return parseWindowsProcs(res.stdout);
}

// [dd-][hh:]mm:ss[.cc], same format for etime and time on mac and linux
export function parseClock(s: string): number {
  const [days, rest] = s.includes('-') ? s.split('-') : ['0', s];
  const parts = rest.split(':').map(Number).reverse();
  return Number(days) * 86400 + (parts[0] ?? 0) + (parts[1] ?? 0) * 60 + (parts[2] ?? 0) * 3600;
}

// linux reports the main thread's name, and node 24 calls it MainThread; the program is in the command line
export function nameOf(comm: string, cmd?: string): string {
  const exe = cmd?.split(' ')[0];
  if (exe && NODE_LIKE.test(basename(exe)) && !NODE_LIKE.test(basename(comm))) return basename(exe);
  return basename(comm);
}

async function unixProcs(light: boolean): Promise<Proc[]> {
  const opts = { cwd: process.cwd(), timeout: 15_000 };
  // comm can contain spaces on mac, so it goes last and the full command comes from a second call.
  // each field gets its own -o: in "pid=,ppid=" BSD ps takes everything after = as the header
  const [stats, cmds] = await Promise.all([
    run('ps', ['-A', ...['pid', 'ppid', 'rss', 'etime', 'time', 'comm'].flatMap((f) => ['-o', `${f}=`])], opts),
    run('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'command='], opts),
  ]);
  if (stats.code !== 0) throw new Error(`could not list processes: ${stats.stderr.trim()}`);
  const commands = new Map<number, string>();
  for (const line of cmds.stdout.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (m) commands.set(Number(m[1]), m[2]);
  }
  const now = Date.now();
  const procs: Proc[] = [];
  for (const line of stats.stdout.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    procs.push({
      pid,
      ppid: Number(m[2]),
      rss: Number(m[3]) * 1024,
      started: now - parseClock(m[4]) * 1000,
      cpu: parseClock(m[5]),
      name: nameOf(m[6].trim(), commands.get(pid)),
      cmd: commands.get(pid),
    });
  }
  if (!light) await addCwd(procs.filter(isNode));
  return procs;
}

// relative script paths in a command line only make sense with the cwd
async function addCwd(procs: Proc[]) {
  if (!procs.length) return;
  if (process.platform === 'linux') {
    for (const p of procs) {
      try {
        p.cwd = readlinkSync(`/proc/${p.pid}/cwd`);
      } catch {}
    }
    return;
  }
  const res = await run('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', procs.map((p) => p.pid).join(',')], {
    cwd: process.cwd(),
    timeout: 10_000,
  });
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  let current: Proc | undefined;
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('p')) current = byPid.get(Number(line.slice(1)));
    else if (line.startsWith('n') && current) current.cwd = line.slice(1);
  }
}

function add(out: Listener[], pid: number, port: number, address: string) {
  if (!pid || !port) return;
  if (!out.some((l) => l.pid === pid && l.port === port && l.address === address)) out.push({ pid, port, address });
}

// the state column is localized, but a listening socket always has a zero foreign address
export function parseNetstat(text: string): Listener[] {
  const out: Listener[] = [];
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^TCP\s+(\S*):(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)$/);
    if (m) add(out, Number(m[3]), Number(m[2]), m[1].replace(/^\[|\]$/g, ''));
  }
  return out;
}

async function windowsPorts(): Promise<Listener[]> {
  const res = await run('netstat', ['-ano', '-p', 'TCP'], { cwd: process.cwd(), timeout: 10_000 });
  const res6 = await run('netstat', ['-ano', '-p', 'TCPv6'], { cwd: process.cwd(), timeout: 10_000 });
  return parseNetstat(`${res.stdout}\n${res6.stdout}`);
}

async function unixPorts(): Promise<Listener[]> {
  const out: Listener[] = [];
  const lsof = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], { cwd: process.cwd(), timeout: 15_000 });
  if (lsof.code === 0 || lsof.stdout) {
    let pid = 0;
    for (const line of lsof.stdout.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else if (line.startsWith('n')) {
        const m = line.slice(1).match(/^(.*):(\d+)$/);
        if (m) add(out, pid, Number(m[2]), m[1].replace(/^\[|\]$/g, ''));
      }
    }
    return out;
  }
  const ss = await run('ss', ['-ltnpH'], { cwd: process.cwd(), timeout: 10_000 });
  for (const line of ss.stdout.split('\n')) {
    const m = line.split(/\s+/)[3]?.match(/^(.*):(\d+)$/);
    if (!m) continue;
    for (const p of line.matchAll(/pid=(\d+)/g)) add(out, Number(p[1]), Number(m[2]), m[1].replace(/^\[|\]$|%.*$/g, ''));
  }
  return out;
}

export function portsByPid(listeners: Listener[]): Map<number, number[]> {
  const ports = new Map<number, number[]>();
  for (const l of listeners) {
    const list = ports.get(l.pid) ?? [];
    if (!list.includes(l.port)) list.push(l.port);
    ports.set(l.pid, list);
  }
  return ports;
}

// the parent may have exited and its pid been reused by something younger
export function parentOf(snap: Snapshot, p: Proc): Proc | undefined {
  const parent = snap.procs.get(p.ppid);
  if (!parent || parent.pid === p.pid) return undefined;
  if (parent.started && p.started && parent.started > p.started + 2000) return undefined;
  return parent;
}

export function treeOf(snap: Snapshot, root: Proc): Proc[] {
  const children = new Map<number, Proc[]>();
  for (const p of snap.procs.values()) {
    const parent = parentOf(snap, p);
    if (parent) children.set(parent.pid, [...(children.get(parent.pid) ?? []), p]);
  }
  const out: Proc[] = [];
  const stack = [root];
  while (stack.length) {
    const p = stack.pop()!;
    if (out.includes(p)) continue;
    out.push(p);
    stack.push(...(children.get(p.pid) ?? []));
  }
  return out;
}

// light: just the process list, for polling
export async function snapshot(opts: { light?: boolean } = {}): Promise<Snapshot> {
  const win = process.platform === 'win32';
  const [procs, listeners] = await Promise.all([
    win ? windowsProcs() : unixProcs(Boolean(opts.light)),
    opts.light ? [] : (win ? windowsPorts() : unixPorts()).catch(() => [] as Listener[]),
  ]);
  return makeSnapshot(procs, listeners);
}

export function makeSnapshot(procs: Proc[], listeners: Listener[], taken = Date.now()): Snapshot {
  return { procs: new Map(procs.map((p) => [p.pid, p])), ports: portsByPid(listeners), listeners, taken };
}
