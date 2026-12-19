import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { run } from '../exec.js';
import { bytes as fmt } from '../util.js';
import { dirs, lastActive, sizeOf } from './modules.js';

export interface Junk {
  kind: 'docker' | 'node-versions' | 'worktrees' | 'build-cache';
  title: string;
  // what clearing it frees; 0 when that can't be known
  bytes: number;
  lines: string[];
  // folders doctor-project deletes itself on --clean
  dirs?: string[];
  // a running command that mentions one of these blocks the deletion
  guard?: string[];
  // what to run yourself
  command?: string;
  note?: string;
}

const DAY = 86_400_000;
const home = homedir();
const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');

// docker prints decimal units: 1.2GB, 512.3MB (45%), 0B
export function parseDockerSize(text: string): number {
  const m = text.match(/([\d.]+)\s*([kKMGT]?)B/);
  if (!m) return 0;
  const unit = { '': 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 }[m[2] as 'k'];
  return Number(m[1]) * unit;
}

function dockerImage(): string | undefined {
  const candidates =
    process.platform === 'win32'
      ? [join(localAppData, 'Docker', 'wsl', 'disk', 'docker_data.vhdx'), join(localAppData, 'Docker', 'wsl', 'data', 'ext4.vhdx')]
      : process.platform === 'darwin'
        ? [join(home, 'Library', 'Containers', 'com.docker.docker', 'Data', 'vms', '0', 'data', 'Docker.raw')]
        : [];
  return candidates.find((f) => existsSync(f));
}

async function docker(): Promise<Junk | null> {
  const image = dockerImage();
  // Docker.raw is sparse: the blocks are what it really takes
  const imageBytes = image
    ? await stat(image)
        .then((s) => (s.blocks ? s.blocks * 512 : s.size))
        .catch(() => 0)
    : 0;
  const df = await run('docker', ['system', 'df', '--format', '{{json .}}'], { cwd: home, timeout: 20_000 }).catch(() => null);
  const rows = (df?.stdout ?? '')
    .split('\n')
    .map((l) => {
      try {
        return JSON.parse(l) as { Type: string; TotalCount: string; Active: string; Size: string; Reclaimable: string };
      } catch {
        return null;
      }
    })
    .filter((r) => r !== null);

  const compact =
    process.platform === 'win32' && image
      ? `The disk image doesn't shrink by itself after a prune: quit Docker, run wsl --shutdown, then in an admin PowerShell Optimize-VHD -Path "${image}" -Mode Full`
      : undefined;
  if (!rows.length) {
    if (imageBytes < 10e9) return null;
    return {
      kind: 'docker',
      title: 'Docker',
      bytes: 0,
      lines: [`disk image ${fmt(imageBytes)}, start Docker to see how much of it is unused`],
      command: 'docker system df',
      note: compact,
    };
  }
  let reclaim = 0;
  const lines: string[] = [];
  for (const r of rows) {
    const free = parseDockerSize(r.Reclaimable);
    // volumes hold database data; they're shown but never part of the suggested command
    if (!/volume/i.test(r.Type)) reclaim += free;
    if (parseDockerSize(r.Size) < 1e8) continue;
    lines.push(`${r.Type.toLowerCase()}: ${fmt(parseDockerSize(r.Size))}, ${free ? `${fmt(free)} unused` : 'all in use'}`);
  }
  if (imageBytes) lines.push(`disk image ${fmt(imageBytes)}`);
  if (reclaim < 1e9) return null;
  return {
    kind: 'docker',
    title: 'Docker',
    bytes: reclaim,
    lines,
    command: 'docker system prune && docker builder prune',
    note: [
      'Volumes are left out on purpose, they may hold database data: docker volume ls, then docker volume rm what you know is junk',
      compact,
    ]
      .filter(Boolean)
      .join('. '),
  };
}

const semver = (v: string) => v.replace(/^v/, '').split('.').map(Number);
const newer = (a: string, b: string) => {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

function target(link: string): string {
  try {
    return readlinkSync(link);
  } catch {
    return '';
  }
}

interface Manager {
  tool: string;
  dir: string;
  // the version folder doctor-project deletes
  folder: (name: string) => string;
  // versions the tool would switch to by default
  defaults: () => string;
  uninstall: (v: string) => string;
}

function managers(): Manager[] {
  const fnmDir =
    process.env.FNM_DIR ??
    (process.platform === 'win32'
      ? join(appData, 'fnm')
      : process.platform === 'darwin'
        ? join(home, 'Library', 'Application Support', 'fnm')
        : join(process.env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'fnm'));
  const nvmDir = process.env.NVM_DIR ?? join(home, '.nvm');
  const nvmWin = process.env.NVM_HOME ?? join(appData, 'nvm');
  const volta = process.env.VOLTA_HOME ?? (process.platform === 'win32' ? join(localAppData, 'Volta') : join(home, '.volta'));
  return [
    {
      tool: 'fnm',
      dir: join(fnmDir, 'node-versions'),
      folder: (v) => join(fnmDir, 'node-versions', v),
      defaults: () => target(join(fnmDir, 'aliases', 'default')),
      uninstall: (v) => `fnm uninstall ${v}`,
    },
    {
      tool: 'nvm',
      dir: join(nvmDir, 'versions', 'node'),
      folder: (v) => join(nvmDir, 'versions', 'node', v),
      defaults: () => {
        try {
          return readFileSync(join(nvmDir, 'alias', 'default'), 'utf8');
        } catch {
          return '';
        }
      },
      uninstall: (v) => `nvm uninstall ${v}`,
    },
    {
      tool: 'nvm',
      dir: nvmWin,
      folder: (v) => join(nvmWin, v),
      defaults: () => target(process.env.NVM_SYMLINK ?? 'C:\\Program Files\\nodejs'),
      uninstall: (v) => `nvm uninstall ${v.replace(/^v/, '')}`,
    },
    {
      tool: 'volta',
      dir: join(volta, 'tools', 'image', 'node'),
      folder: (v) => join(volta, 'tools', 'image', 'node', v),
      defaults: () => '',
      uninstall: (v) => `remove ${join(volta, 'tools', 'image', 'node', v)}`,
    },
  ];
}

// keeps the newest of each major, the default and the one running; older patches of the same major go
export function oldVersions(versions: string[], keep: string[]): string[] {
  const newest = new Map<number, string>();
  for (const v of versions) {
    const major = semver(v)[0];
    const cur = newest.get(major);
    if (!cur || newer(v, cur)) newest.set(major, v);
  }
  const kept = (v: string) => keep.some((k) => k.includes(v) || k.includes(v.replace(/^v/, '')));
  return versions.filter((v) => newest.get(semver(v)[0]) !== v && !kept(v));
}

async function nodeVersions(running: string[]): Promise<Junk[]> {
  const out: Junk[] = [];
  for (const m of managers()) {
    const versions = (await dirs(m.dir)).filter((d) => /^v?\d+\.\d+\.\d+$/.test(d));
    if (versions.length < 2) continue;
    const keep = [m.defaults(), process.version, ...running].map((s) => s.replace(/\\/g, '/'));
    const old = oldVersions(versions, keep);
    if (!old.length) continue;
    const sizes = await Promise.all(old.map((v) => sizeOf(m.folder(v))));
    const total = sizes.reduce((a, b) => a + b, 0);
    if (total < 1e8) continue;
    out.push({
      kind: 'node-versions',
      title: `Old Node versions (${m.tool})`,
      bytes: total,
      lines: old.map((v, i) => `${v}  ${fmt(sizes[i])}, a newer ${v.replace(/^v/, '').split('.')[0]}.x is installed`),
      dirs: old.map((v) => m.folder(v)),
      guard: old.map((v) => m.folder(v)),
      command: old.map(m.uninstall).join(' && '),
    });
  }
  return out;
}

async function findRepos(dir: string, depth: number, out: string[]) {
  if (existsSync(join(dir, '.git'))) {
    out.push(dir);
    return;
  }
  if (depth <= 0) return;
  const subs = (await dirs(dir)).filter((d) => !d.startsWith('.') && d !== 'node_modules');
  await Promise.all(subs.map((d) => findRepos(join(dir, d), depth - 1, out)));
}

export interface Worktree {
  path: string;
  branch: string | undefined;
  prunable: boolean;
}

export function parseWorktrees(text: string): Worktree[] {
  return text
    .split(/\r?\n\r?\n/)
    .map((block) => {
      const get = (key: string) =>
        block
          .split(/\r?\n/)
          .find((l) => l === key || l.startsWith(`${key} `))
          ?.slice(key.length + 1);
      const path = get('worktree');
      if (!path) return null;
      return { path, branch: get('branch')?.replace('refs/heads/', ''), prunable: get('prunable') !== undefined };
    })
    .filter((w): w is Worktree => w !== null);
}

const UNTOUCHED_DAYS = 14;

async function worktrees(root: string): Promise<Junk[]> {
  const repos: string[] = [];
  await findRepos(root, 3, repos);
  const out: Junk[] = [];
  for (const repo of repos) {
    // only a .git folder (not a worktree's .git file) with worktrees in it has any
    if (!existsSync(join(repo, '.git', 'worktrees'))) continue;
    const r = await run('git', ['worktree', 'list', '--porcelain'], { cwd: repo, timeout: 15_000 }).catch(() => null);
    const extra = parseWorktrees(r?.stdout ?? '').slice(1);
    const lines: string[] = [];
    const commands: string[] = [];
    let total = 0;
    if (extra.some((w) => w.prunable)) {
      lines.push(`${extra.filter((w) => w.prunable).length} whose folder is gone`);
      commands.push(`git -C "${repo}" worktree prune`);
    }
    for (const w of extra.filter((x) => !x.prunable)) {
      const days = Math.floor((Date.now() - (await lastActive(w.path))) / DAY);
      if (days < UNTOUCHED_DAYS) continue;
      const size = await sizeOf(w.path);
      const dirty = (await run('git', ['status', '--porcelain'], { cwd: w.path, timeout: 15_000 }).catch(() => null))?.stdout.trim();
      total += size;
      lines.push(
        `${basename(w.path)}  ${fmt(size)}, ${w.branch ?? 'detached'}, untouched ${days} days${dirty ? ', has uncommitted changes' : ''}`,
      );
      // a detached worktree may hold the only copy of some commits
      if (!dirty && w.branch) commands.push(`git -C "${repo}" worktree remove "${w.path}"`);
    }
    if (!lines.length) continue;
    out.push({
      kind: 'worktrees',
      title: `Git worktrees of ${basename(repo)}`,
      bytes: total,
      lines,
      command: commands.join(' && ') || undefined,
      note: 'Ones with uncommitted changes or without a branch are left out of the command: look inside first',
    });
  }
  return out;
}

const CACHES = [join('.next', 'cache'), join('node_modules', '.cache')];
const MIN_CACHE = 5e8;

async function buildCaches(root: string, skip: Set<string>): Promise<Junk[]> {
  const projects: string[] = [];
  const walk = async (dir: string, depth: number) => {
    if (existsSync(join(dir, 'package.json'))) projects.push(dir);
    if (depth <= 0) return;
    const subs = (await dirs(dir)).filter((d) => !d.startsWith('.') && d !== 'node_modules');
    await Promise.all(subs.map((d) => walk(join(dir, d), depth - 1)));
  };
  await walk(root, 4);
  const found = (
    await Promise.all(
      projects
        .filter((p) => ![...skip].some((s) => p === s || p.startsWith(s + '/') || p.startsWith(s + '\\')))
        .flatMap((p) => CACHES.map((c) => join(p, c)))
        .map(async (dir) => (existsSync(dir) ? { dir, bytes: await sizeOf(dir) } : null)),
    )
  ).filter((c): c is { dir: string; bytes: number } => c !== null && c.bytes >= MIN_CACHE);
  if (!found.length) return [];
  found.sort((a, b) => b.bytes - a.bytes);
  const rel = (d: string) => (d.startsWith(root) ? d.slice(root.length + 1) : d);
  return [
    {
      kind: 'build-cache',
      title: 'Build caches',
      bytes: found.reduce((s, c) => s + c.bytes, 0),
      lines: found.map((c) => `${rel(c.dir)}  ${fmt(c.bytes)}`),
      dirs: found.map((c) => c.dir),
      // the project folder: its dev server may be writing there
      guard: found.map((c) => c.dir.replace(/[\\/](\.next|node_modules)[\\/](cache|\.cache)$/, '')),
      note: 'They fill up again on the next build, which then takes a bit longer',
    },
  ];
}

export async function machineJunk(opts: { root: string; running: string[]; stale?: string[] }): Promise<Junk[]> {
  const parts = await Promise.all([
    docker().catch(() => null),
    nodeVersions(opts.running).catch(() => []),
    worktrees(opts.root).catch(() => []),
    buildCaches(opts.root, new Set(opts.stale ?? [])).catch(() => []),
  ]);
  return parts.flat().filter((j): j is Junk => j !== null);
}

// returns the folders left because something runs from there
export async function cleanJunk(j: Junk, running: string[]): Promise<string[]> {
  const norm = (s: string) => s.replace(/\\/g, '/').toLowerCase();
  const cmds = running.map(norm);
  const skipped: string[] = [];
  for (const [i, dir] of (j.dirs ?? []).entries()) {
    const guard = norm(j.guard?.[i] ?? dir);
    if (cmds.some((c) => c.includes(guard))) {
      skipped.push(dir);
      continue;
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  return skipped;
}
