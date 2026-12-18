import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sizeOf } from './modules.js';

export interface PackageCache {
  tool: string;
  dir: string;
  bytes: number;
  // installs get slower for a while after this, nothing breaks
  command: string;
}

function candidates(): Omit<PackageCache, 'bytes'>[] {
  const home = homedir();
  const win = process.platform === 'win32';
  const mac = process.platform === 'darwin';
  const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const xdgCache = process.env.XDG_CACHE_HOME ?? join(home, '.cache');
  const xdgData = process.env.XDG_DATA_HOME ?? join(home, '.local', 'share');
  return [
    {
      tool: 'npm',
      dir: process.env.npm_config_cache ?? (win ? join(local, 'npm-cache') : join(home, '.npm')),
      command: 'npm cache clean --force',
    },
    {
      tool: 'pnpm',
      dir: win ? join(local, 'pnpm', 'store') : mac ? join(home, 'Library', 'pnpm', 'store') : join(xdgData, 'pnpm', 'store'),
      command: 'pnpm store prune',
    },
    {
      tool: 'yarn',
      dir: win ? join(local, 'Yarn', 'Cache') : mac ? join(home, 'Library', 'Caches', 'Yarn') : join(xdgCache, 'yarn'),
      command: 'yarn cache clean',
    },
    { tool: 'bun', dir: join(home, '.bun', 'install', 'cache'), command: 'bun pm cache rm' },
    {
      tool: 'Playwright browsers',
      dir: win ? join(local, 'ms-playwright') : mac ? join(home, 'Library', 'Caches', 'ms-playwright') : join(xdgCache, 'ms-playwright'),
      command: 'npx playwright uninstall --all',
    },
    {
      tool: 'Cypress',
      dir: win ? join(local, 'Cypress', 'Cache') : mac ? join(home, 'Library', 'Caches', 'Cypress') : join(xdgCache, 'Cypress'),
      command: 'npx cypress cache prune',
    },
  ];
}

const MIN_BYTES = 200 * 1024 * 1024;

export async function packageCaches(): Promise<PackageCache[]> {
  const found = await Promise.all(
    candidates()
      .filter((c) => existsSync(c.dir))
      .map(async (c) => ({ ...c, bytes: await sizeOf(c.dir) })),
  );
  return found.filter((c) => c.bytes >= MIN_BYTES).sort((a, b) => b.bytes - a.bytes);
}
