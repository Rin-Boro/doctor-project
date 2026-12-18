import { exec } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sizeOf } from './modules.js';

export interface PackageCache {
  tool: string;
  // folders that are only a download cache: deleting them is what cleaning means
  dirs: string[];
  bytes: number;
  // for caches with their own cleanup (pnpm keeps a store that projects link into)
  command?: string;
}

interface Candidate {
  tool: string;
  dirs: string[];
  command?: string;
}

function candidates(): Candidate[] {
  const home = homedir();
  const win = process.platform === 'win32';
  const mac = process.platform === 'darwin';
  const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const xdgCache = process.env.XDG_CACHE_HOME ?? join(home, '.cache');
  const xdgData = process.env.XDG_DATA_HOME ?? join(home, '.local', 'share');
  const npm = process.env.npm_config_cache ?? (win ? join(local, 'npm-cache') : join(home, '.npm'));
  const macCaches = join(home, 'Library', 'Caches');
  // yarn 1 and yarn 2+ keep separate caches; `yarn cache clean` only knows the one of the installed version
  const berry = win ? join(local, 'Yarn', 'Berry') : join(home, '.yarn', 'berry');
  return [
    // _npx holds every package ever run with npx; `npm cache clean` leaves it alone
    { tool: 'npm', dirs: [join(npm, '_cacache'), join(npm, '_npx')] },
    { tool: 'yarn 1', dirs: [win ? join(local, 'Yarn', 'Cache') : mac ? join(macCaches, 'Yarn') : join(xdgCache, 'yarn')] },
    { tool: 'yarn', dirs: [join(berry, 'cache'), join(berry, 'metadata')] },
    {
      tool: 'pnpm',
      dirs: [win ? join(local, 'pnpm', 'store') : mac ? join(home, 'Library', 'pnpm', 'store') : join(xdgData, 'pnpm', 'store')],
      command: 'pnpm store prune',
    },
    { tool: 'bun', dirs: [join(home, '.bun', 'install', 'cache')] },
    {
      tool: 'Playwright browsers',
      dirs: [win ? join(local, 'ms-playwright') : mac ? join(macCaches, 'ms-playwright') : join(xdgCache, 'ms-playwright')],
      command: 'npx playwright uninstall --all',
    },
    { tool: 'Cypress', dirs: [win ? join(local, 'Cypress', 'Cache') : mac ? join(macCaches, 'Cypress') : join(xdgCache, 'Cypress')] },
  ];
}

const MIN_BYTES = 200 * 1024 * 1024;

export async function packageCaches(): Promise<PackageCache[]> {
  const found = await Promise.all(
    candidates().map(async (c) => {
      const dirs = c.dirs.filter((d) => existsSync(d));
      const sizes = await Promise.all(dirs.map((d) => sizeOf(d)));
      return { ...c, dirs, bytes: sizes.reduce((a, b) => a + b, 0) };
    }),
  );
  return found.filter((c) => c.dirs.length && c.bytes >= MIN_BYTES).sort((a, b) => b.bytes - a.bytes);
}

export function describeClean(c: PackageCache): string {
  return c.command ?? `delete ${c.dirs.join(', ')}`;
}

// inUse: command lines of running processes; an npx MCP server runs straight out of _npx
export async function cleanCache(c: PackageCache, inUse: string[] = []): Promise<string[]> {
  if (c.command) {
    await new Promise<void>((resolve, reject) =>
      exec(c.command!, { timeout: 10 * 60_000, windowsHide: true }, (err) => (err ? reject(err) : resolve())),
    );
    return [];
  }
  const skipped: string[] = [];
  for (const dir of c.dirs) {
    const norm = dir.replace(/\\/g, '/').toLowerCase();
    if (inUse.some((cmd) => cmd.replace(/\\/g, '/').toLowerCase().includes(norm))) {
      skipped.push(dir);
      continue;
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  return skipped;
}
