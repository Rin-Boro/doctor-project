import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, posix } from 'node:path';
import { isNode, parentOf, snapshot, treeOf, type Proc, type Snapshot } from './snapshot.js';

export type Kind = 'dev' | 'watch' | 'test' | 'task' | 'script' | 'mcp' | 'pm' | 'editor' | 'agent' | 'service';

export interface NodeApp {
  pid: number;
  // the whole process tree, root first
  pids: number[];
  label: string;
  // the command that started it, when it's not the interesting part (npm run dev → vite)
  via?: string;
  kind: Kind;
  project?: string;
  cmd: string;
  cwd?: string;
  started: number;
  rss: number;
  ports: number[];
  orphan: boolean;
  // agents and process managers; never offered for killing
  protected: boolean;
  // why it looks abandoned; empty means it's probably fine
  reasons: string[];
}

export interface MachineScan {
  apps: NodeApp[];
  snapshot: Snapshot;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
// an orphan younger than this may be a dev server an agent just put in the background
const ORPHAN_GRACE = 10 * MIN;
const OLD = 24 * HOUR;

const AGENTS =
  /@anthropic-ai[\\/]claude-code|claude-code|@openai[\\/]codex|[\\/]codex[\\/]|gemini-cli|opencode|@github[\\/]copilot|[\\/]cline[\\/]|kilocode|qwen-code/i;
const EDITORS = /\.vscode|vscode-server|[\\/]\.cursor[\\/]|\.windsurf|jetbrains|tsserver|typingsInstaller|language-?server|eslintServer/i;
const SERVICES = /\bpm2\b|God Daemon|[\\/]forever[\\/]/i;
const SHELLS = /^(sh|bash|zsh|dash|fish|cmd|powershell|pwsh)(\.exe)?$/i;

const DEV = new Set([
  'vite',
  'next',
  'nuxt',
  'nuxi',
  'astro',
  'remix',
  'webpack-dev-server',
  'react-scripts',
  'storybook',
  'start-storybook',
  'parcel',
  'rsbuild',
  'expo',
  'vue-cli-service',
  'gatsby',
  'wrangler',
  'ng',
  'nest',
  'vinxi',
  'serve',
  'http-server',
  'live-server',
]);
const WATCHERS = new Set(['nodemon', 'chokidar', 'onchange', 'tsc-watch', 'ts-node-dev', 'node-dev']);
const TESTS = new Set(['vitest', 'jest', 'jest-worker', 'mocha', 'ava', 'playwright', 'cypress', 'tap']);
const PMS = new Set(['npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'bun', 'deno', 'turbo', 'nx', 'concurrently', 'run-p', 'run-s', 'npm-run-all']);
const BIN_ALIASES: Record<string, string> = { 'npm-cli': 'npm', 'npx-cli': 'npx', 'pnpm.cjs': 'pnpm', 'next-server': 'next' };
// node flags that take the next argument as their value
const VALUE_FLAGS = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '-C',
  '--conditions',
  '--env-file',
  '--title',
]);
const NOT_DEV = ['build', 'export', 'lint', 'test', 'generate'];

const RANK: Kind[] = ['dev', 'watch', 'test', 'task', 'script', 'mcp', 'editor', 'agent', 'service', 'pm'];

function splitArgs(cmd: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  let has = false;
  for (const ch of cmd) {
    if (ch === '"') {
      quoted = !quoted;
      has = true;
    } else if (/\s/.test(ch) && !quoted) {
      if (has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}

const norm = (p: string) => posix.normalize(p.replace(/\\/g, '/'));
const isAbs = (p: string) => p.startsWith('/') || /^[a-z]:\//i.test(p);

const pkgCache = new Map<string, boolean>();
function hasPkg(dir: string): boolean {
  let hit = pkgCache.get(dir);
  if (hit === undefined) pkgCache.set(dir, (hit = existsSync(`${dir}/package.json`)));
  return hit;
}

function findProject(from: string): string | undefined {
  const home = norm(homedir());
  // build output has its own package.json files (next writes one into .next)
  const cut = from.search(/\/(\.next|\.nuxt|\.svelte-kit|\.output|\.turbo|node_modules)(\/|$)/);
  let dir = cut > 0 ? from.slice(0, cut) : from;
  for (let i = 0; i < 8; i++) {
    if (dir === home || /^([a-z]:)?\/?$/i.test(dir)) return undefined;
    if (hasPkg(dir) && !dir.includes('/_npx/')) return dir;
    const up = posix.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
  return undefined;
}

interface Info {
  label: string;
  kind: Kind;
  project?: string;
}

// subcommands only: after the first flag we can't tell a positional from a flag's value
function positionals(args: string[], max: number): string[] {
  const end = args.findIndex((a) => a.startsWith('-'));
  const head = end < 0 ? args : args.slice(0, end);
  return head.filter((a) => !/^\d+$/.test(a) && a.length <= 40 && !isAbs(norm(a))).slice(0, max);
}

function kindOf(tool: string, rest: string[], cmd: string): Kind {
  if (AGENTS.test(cmd)) return 'agent';
  if (SERVICES.test(cmd)) return 'service';
  if (EDITORS.test(cmd)) return 'editor';
  if (/mcp|modelcontextprotocol/i.test(cmd)) return 'mcp';
  const watch = rest.some((a) => a === '--watch' || a === '-w' || a === 'watch') || /\s--watch\b/.test(cmd);
  if (WATCHERS.has(tool) || (watch && !TESTS.has(tool))) return 'watch';
  if (TESTS.has(tool)) return 'test';
  if (PMS.has(tool)) return 'pm';
  if (DEV.has(tool)) return rest.some((a) => NOT_DEV.includes(a)) ? 'task' : 'dev';
  return 'task';
}

export function identify(p: Proc): Info {
  const cmd = p.cmd ?? p.name;
  const args = splitArgs(cmd);
  const exe = basename(norm(args[0] ?? p.name)).replace(/\.exe$/i, '');
  const cwd = p.cwd ? norm(p.cwd) : undefined;
  const fromCwd = cwd ? findProject(cwd) : undefined;

  // ps shows the rewritten process.title: "npm run dev", "next-server (v15.0.0)"
  if (!/^(node|nodejs|bun|deno)$/i.test(exe)) {
    const tool = BIN_ALIASES[exe] ?? exe;
    const rest = args.slice(1);
    const label = [tool, ...positionals(rest, 2)].join(' ');
    return { label, kind: tool === 'next' ? 'dev' : kindOf(tool, rest, cmd), project: fromCwd };
  }

  let script: string | undefined;
  let rest: string[] = [];
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === '-e' || a === '--eval' || a === '-p' || a === '--print') {
      return { label: `${exe} -e`, kind: kindOf(exe, [], cmd), project: fromCwd };
    }
    if (VALUE_FLAGS.has(a)) i++;
    else if (!a.startsWith('-')) {
      script = a;
      rest = args.slice(i + 1);
      break;
    }
  }
  // bun run dev, deno task start
  if (exe !== 'node' && exe !== 'nodejs' && script && !/[\\/]|\.[cm]?[jt]sx?$/.test(script)) {
    const label = [exe, ...positionals([script, ...rest], 2)].join(' ');
    return { label, kind: script === 'test' ? 'test' : kindOf(exe, [script, ...rest], cmd), project: fromCwd };
  }
  if (!script) return { label: exe, kind: kindOf(exe, [], cmd), project: fromCwd };

  let path = norm(script);
  if (!isAbs(path) && cwd) path = norm(`${cwd}/${path}`);
  const nm = path.lastIndexOf('/node_modules/');
  if (nm >= 0) {
    const segs = path.slice(nm + '/node_modules/'.length).split('/');
    const pkg = segs[0].startsWith('@') ? `${segs[0]}/${segs[1]}` : segs[0];
    const inner = segs.slice(pkg.split('/').length);
    const bin = inner.includes('bin') ? basename(inner[inner.length - 1]).replace(/\.[cm]?js$/, '') : undefined;
    const tool = BIN_ALIASES[bin ?? ''] ?? bin ?? (pkg === 'typescript' ? 'tsc' : pkg.replace(/^@[^/]+\//, ''));
    const first = path.indexOf('/node_modules/');
    const owner = isAbs(path) ? path.slice(0, first) : undefined;
    const project = owner && hasPkg(owner) && !owner.includes('/_npx/') ? owner : fromCwd;
    const max = PMS.has(tool) ? 3 : 2;
    let kind = kindOf(tool, rest, cmd);
    // next's server process has no "dev" in its arguments
    if (tool === 'next' && kind === 'task' && !rest.some((a) => NOT_DEV.includes(a))) kind = 'dev';
    return { label: [tool, ...positionals(rest, max)].join(' '), kind, project };
  }

  const project = isAbs(path) ? findProject(posix.dirname(path)) : fromCwd;
  const shown = project && path.startsWith(`${project}/`) ? path.slice(project.length + 1) : basename(path);
  return { label: [shown, ...positionals(rest, 1)].join(' '), kind: kindOf(basename(path), rest, cmd), project };
}

function ancestors(snap: Snapshot, pid: number): Set<number> {
  const seen = new Set<number>();
  let cur = snap.procs.get(pid);
  while (cur && !seen.has(cur.pid)) {
    seen.add(cur.pid);
    cur = snap.procs.get(cur.ppid);
  }
  return seen;
}

function isOrphan(snap: Snapshot, p: Proc): boolean {
  const parent = parentOf(snap, p);
  if (!parent) return true;
  if (process.platform === 'win32') return false;
  return parent.pid === 1 || /^(launchd|systemd|init)$/.test(parent.name);
}

export function ago(ms: number): string {
  const m = Math.floor(ms / MIN);
  if (m < 60) return `${Math.max(m, 0)}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

export function analyze(snap: Snapshot): NodeApp[] {
  const all = [...snap.procs.values()];
  const nodes = all.filter(isNode);
  const info = new Map(nodes.map((p) => [p.pid, identify(p)]));

  // a node process belongs to the nearest node ancestor reached through shells only,
  // unless that ancestor is an agent or editor: what they start is a separate thing
  const groupParent = (p: Proc): Proc | undefined => {
    let cur = parentOf(snap, p);
    for (let hops = 0; cur && hops < 6; hops++) {
      if (isNode(cur)) return ['agent', 'editor', 'service'].includes(info.get(cur.pid)!.kind) ? undefined : cur;
      if (!SHELLS.test(cur.name)) return undefined;
      cur = parentOf(snap, cur);
    }
    return undefined;
  };

  const mine = ancestors(snap, process.pid);
  const now = snap.taken;
  const apps: NodeApp[] = [];
  for (const root of nodes.filter((p) => !groupParent(p))) {
    const procs = treeOf(snap, root);
    if (procs.some((p) => p.pid === process.pid)) continue;
    const members = procs.filter((p) => info.has(p.pid));
    const best = members.reduce((a, b) => (RANK.indexOf(info.get(b.pid)!.kind) < RANK.indexOf(info.get(a.pid)!.kind) ? b : a));
    const top = info.get(root.pid)!;
    const main = info.get(best.pid)!;
    const kind = main.kind;
    const orphan = isOrphan(snap, root);
    const app: NodeApp = {
      pid: root.pid,
      pids: procs.map((p) => p.pid),
      label: main.label,
      via: best !== root ? top.label : undefined,
      kind,
      project: members.map((p) => info.get(p.pid)!.project).find(Boolean),
      cmd: root.cmd ?? root.name,
      cwd: root.cwd,
      started: root.started,
      rss: procs.reduce((s, p) => s + p.rss, 0),
      ports: [...new Set(procs.flatMap((p) => snap.ports.get(p.pid) ?? []))].sort((a, b) => a - b),
      orphan,
      protected: kind === 'agent' || kind === 'service' || mine.has(root.pid),
      reasons: [],
    };
    if (!app.protected) {
      const age = now - app.started;
      if (orphan && age >= ORPHAN_GRACE) app.reasons.push('parent process is gone');
      if (age >= OLD && !['mcp', 'editor'].includes(kind)) app.reasons.push(`running for ${ago(age)}`);
    }
    apps.push(app);
  }

  // the same command in the same project, started again: keep the newest
  const same = new Map<string, NodeApp[]>();
  for (const app of apps) {
    if (app.protected || !app.project || ['mcp', 'editor', 'pm'].includes(app.kind)) continue;
    const key = `${app.project}\n${app.cwd ?? ''}\n${app.cmd}`;
    same.set(key, [...(same.get(key) ?? []), app]);
  }
  for (const group of same.values()) {
    group.sort((a, b) => b.started - a.started);
    for (const old of group.slice(1)) old.reasons.push(`duplicate of pid ${group[0].pid}`);
  }

  return apps.sort((a, b) => Number(b.reasons.length > 0) - Number(a.reasons.length > 0) || b.rss - a.rss);
}

export interface Bunch {
  apps: NodeApp[];
  first: NodeApp;
  rss: number;
  started: number;
}

// a crashed dev server can leave hundreds of identical workers behind; show them as one line
export function bunch(apps: NodeApp[]): Bunch[] {
  const groups = new Map<string, NodeApp[]>();
  for (const app of apps) {
    const reasons = app.reasons.map((r) => r.replace(/\d+\w*/g, '')).join();
    const key = [app.label, app.project, app.kind, app.ports.join(), app.protected, reasons].join('\n');
    groups.set(key, [...(groups.get(key) ?? []), app]);
  }
  return [...groups.values()].map((list) => ({
    apps: list,
    first: list[0],
    rss: list.reduce((s, a) => s + a.rss, 0),
    started: Math.min(...list.map((a) => a.started)),
  }));
}

export async function scanMachine(): Promise<MachineScan> {
  const snap = await snapshot();
  return { apps: analyze(snap), snapshot: snap };
}
