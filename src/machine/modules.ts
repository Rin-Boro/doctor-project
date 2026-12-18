import { existsSync } from 'node:fs';
import { lstat, readdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

export interface StaleProject {
  dir: string;
  name: string;
  lastActive: number;
  // folders that a reinstall or rebuild brings back
  dirs: string[];
  bytes: number;
}

const DAY = 86_400_000;
const STALE_DAYS = 30;
const REGENERABLE = new Set(['node_modules', '.next', '.nuxt', '.turbo', '.svelte-kit', '.parcel-cache', '.angular', '.output']);
const NEVER = new Set([
  'node_modules',
  'AppData',
  'Library',
  'Applications',
  'Windows',
  'Program Files',
  'Program Files (x86)',
  'ProgramData',
]);

export async function dirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => e.name);
  } catch {
    return [];
  }
}

async function findProjects(dir: string, depth: number, out: string[]) {
  if (existsSync(join(dir, 'package.json'))) {
    if (existsSync(join(dir, 'node_modules'))) out.push(dir);
    return;
  }
  if (depth <= 0) return;
  const subs = (await dirs(dir)).filter((d) => !d.startsWith('.') && !NEVER.has(d));
  await Promise.all(subs.map((d) => findProjects(join(dir, d), depth - 1, out)));
}

// the newest change in the project root or in git; deep edits usually come with a commit
export async function lastActive(dir: string): Promise<number> {
  let newest = 0;
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => !REGENERABLE.has(n));
  const extra = ['.git/index', '.git/HEAD', '.git/logs/HEAD'];
  await Promise.all(
    [...names, ...extra].map(async (n) => {
      try {
        const { mtimeMs } = await stat(join(dir, n));
        newest = Math.max(newest, mtimeMs);
      } catch {}
    }),
  );
  return newest;
}

async function regenerable(dir: string, depth: number, out: string[]) {
  for (const d of await dirs(dir)) {
    if (REGENERABLE.has(d)) out.push(join(dir, d));
    else if (depth > 0 && !d.startsWith('.')) await regenerable(join(dir, d), depth - 1, out);
  }
}

// a few dozen folders at a time: fanning out over a whole node_modules at once costs hundreds of MB
export async function sizeOf(dir: string, workers = 32): Promise<number> {
  const step = Math.max(1, Math.floor(workers) || 1);
  let bytes = 0;
  let level = [dir];
  while (level.length) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += step) {
      await Promise.all(
        level.slice(i, i + step).map(async (d) => {
          const entries = await readdir(d, { withFileTypes: true }).catch(() => []);
          for (const e of entries) {
            const p = join(d, e.name);
            if (e.isDirectory()) next.push(p);
            else if (e.isFile()) {
              // read the size first: `bytes += await ...` would add to a stale total
              const size = await lstat(p).then(
                (st) => st.size,
                () => 0,
              );
              bytes += size;
            }
          }
        }),
      );
    }
    level = next;
  }
  return bytes;
}

export async function staleProjects(root: string, days = STALE_DAYS): Promise<StaleProject[]> {
  const found: string[] = [];
  await findProjects(root, 3, found);
  const cutoff = Date.now() - days * DAY;
  const stale = await Promise.all(
    found.map(async (dir): Promise<StaleProject | null> => {
      const active = await lastActive(dir);
      if (active > cutoff) return null;
      const list: string[] = [];
      await regenerable(dir, 3, list);
      const sizes = await Promise.all(list.map((d) => sizeOf(d)));
      return { dir, name: basename(dir), lastActive: active, dirs: list, bytes: sizes.reduce((a, b) => a + b, 0) };
    }),
  );
  return stale.filter((p): p is StaleProject => p !== null && p.bytes > 0).sort((a, b) => b.bytes - a.bytes);
}

export async function removeRegenerable(project: StaleProject): Promise<void> {
  for (const dir of project.dirs) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
