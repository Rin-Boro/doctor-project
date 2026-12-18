import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { bytes, plural } from '../util.js';
import { analyze, type NodeApp } from './scan.js';
import { isNode, parentOf, snapshot, treeOf, type Proc, type Snapshot } from './snapshot.js';
import { stopApps } from './stop.js';

// native agent binaries, and node-based ones by their command line
const AGENT_NAMES = /^(claude|codex|gemini|opencode|cursor-agent|aider|qwen|goose|amp)(\.exe)?$/i;
const AGENT_CMDS = /@anthropic-ai[\\/]claude-code|claude-code|@openai[\\/]codex|gemini-cli|opencode|qwen-code/i;
// never stopped here: the agent's own helpers, and things that outlive a session on purpose
const KEEP_KINDS = new Set(['agent', 'mcp', 'editor', 'service', 'pm']);

export function isAgent(p: Proc): boolean {
  return AGENT_NAMES.test(p.name) || (isNode(p) && AGENT_CMDS.test(p.cmd ?? ''));
}

// the agent this process runs under: a hook is started by the agent, through a shell or two
export function agentOf(snap: Snapshot, pid: number): Proc | undefined {
  let cur = snap.procs.get(pid);
  for (let hops = 0; cur && hops < 12; hops++) {
    if (isAgent(cur)) return cur;
    cur = parentOf(snap, cur);
  }
  return undefined;
}

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const inside = (path: string | undefined, dir: string) => Boolean(path) && `${norm(path!)}/`.startsWith(`${norm(dir)}/`);

export interface Leftovers {
  agent?: Proc;
  apps: NodeApp[];
}

// what this session started and left running: dev servers, watchers, test runners, build workers
export function sessionLeftovers(snap: Snapshot, opts: { self: number; cwd?: string; keep?: string[] }): Leftovers {
  const agent = agentOf(snap, opts.self);
  if (!agent) return { apps: [] };
  const mine = new Set(treeOf(snap, agent).map((p) => p.pid));
  // the hook itself and the shells between it and the agent
  for (let p = snap.procs.get(opts.self); p && p.pid !== agent.pid; p = parentOf(snap, p)) mine.delete(p.pid);
  for (const p of treeOf(snap, snap.procs.get(opts.self)!)) mine.delete(p.pid);

  const keep = (opts.keep ?? []).map((k) => k.toLowerCase()).filter(Boolean);
  const apps = analyze(snap).filter((app) => {
    if (KEEP_KINDS.has(app.kind) || app.protected) return false;
    if (keep.some((k) => app.label.toLowerCase().includes(k) || (app.project && basename(app.project).toLowerCase() === k))) return false;
    if (app.pids.includes(opts.self)) return false;
    if (mine.has(app.pid)) return true;
    // a server put in the background whose shell already exited: no parent left to tie it to the agent,
    // but it started during this session and runs from the session's folder
    return Boolean(opts.cwd && app.orphan && app.started >= agent.started && (inside(app.project, opts.cwd) || inside(app.cwd, opts.cwd)));
  });
  return { agent, apps };
}

export interface HookInput {
  session_id?: string;
  cwd?: string;
  reason?: string;
  hook_event_name?: string;
}

async function readStdin(ms: number): Promise<string> {
  if (process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    let data = '';
    // an open pipe that never ends would keep the process alive after the work is done
    const done = () => {
      process.stdin.removeAllListeners('data');
      process.stdin.destroy();
      resolve(data);
    };
    const timer = setTimeout(done, ms);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c: string) => (data += c));
    process.stdin.on('end', () => {
      clearTimeout(timer);
      done();
    });
  });
}

function log(line: string) {
  try {
    const dir = join(homedir(), '.repodoctor');
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'sessions.log'), `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

export async function sessionCleanup(opts: { dryRun?: boolean; keep?: string; json?: boolean }) {
  let input: HookInput = {};
  try {
    const raw = await readStdin(500);
    if (raw.trim()) input = JSON.parse(raw);
  } catch {}
  // /clear starts a fresh conversation in the same session; what's running is still wanted
  if (input.reason === 'clear') return;

  const snap = await snapshot();
  const { agent, apps } = sessionLeftovers(snap, {
    self: process.pid,
    cwd: input.cwd ?? process.cwd(),
    keep: opts.keep?.split(','),
  });
  const describe = (a: NodeApp) => `${a.label}${a.project ? ` (${basename(a.project)})` : ''} pid ${a.pid}, ${bytes(a.rss)}`;

  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ agent: agent?.pid, processes: apps }, null, 2)}\n`);
    if (opts.dryRun) return;
  } else if (!agent) {
    console.log('Not running under a coding agent, nothing to clean up.');
    return;
  } else if (!apps.length) {
    if (opts.dryRun) console.log('This session left nothing running.');
    return;
  }
  if (opts.dryRun) {
    console.log(`Would stop ${plural(apps.length, 'process group')}:`);
    for (const a of apps) console.log(`  ${describe(a)}`);
    return;
  }
  const results = await stopApps(apps);
  const stopped = results.filter((r) => r.ok);
  const freed = stopped.reduce((s, r) => s + r.app.rss, 0);
  log(`session ${input.session_id ?? '?'} in ${input.cwd ?? process.cwd()}: stopped ${stopped.map((r) => describe(r.app)).join('; ')}`);
  if (!opts.json) console.log(`Stopped ${plural(stopped.length, 'process group')} this session left running, freed ${bytes(freed)}`);
}
