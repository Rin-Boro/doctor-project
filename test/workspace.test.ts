import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkWorkspace, findProjects, isWorkspace } from '../src/workspace.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const repo = (url: string) => `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;

describe('folder of projects', () => {
  it('finds projects, skips worktrees and set-aside copies, and marks clones', () => {
    const root = fixture({
      'package.json': { name: 'stray-copy' },
      'shop/package.json': { name: 'shop' },
      'shop/.git/config': repo('https://x-token@github.com/acme/shop.git'),
      'shop-copy/package.json': { name: 'shop' },
      'shop-copy/.git/config': repo('git@github.com:acme/shop.git'),
      'blog/package.json': { name: 'blog' },
      'blog/.git/config': repo('https://github.com/acme/blog'),
      'apps/admin/package.json': { name: 'admin' },
      '_1604-shop/package.json': { name: 'shop' },
      '_1604-shop/.git': 'gitdir: ../shop/.git/worktrees/_1604-shop\n',
      '_repro/package.json': { name: 'shop' },
      'shop/node_modules/x/package.json': { name: 'x' },
    });
    const { projects, skipped } = findProjects(root);
    expect(projects.map((p) => p.path)).toEqual(['apps/admin', 'blog', 'shop', 'shop-copy']);
    expect(projects.find((p) => p.path === 'shop-copy')?.copyOf).toBe('shop');
    expect(projects.find((p) => p.path === 'shop')?.copyOf).toBeUndefined();
    expect(skipped).toEqual([
      { path: '_1604-shop', why: 'git worktree' },
      { path: '_repro', why: 'set aside (_ prefix)' },
    ]);
    // a stray package.json on top doesn't make the folder one project
    expect(isWorkspace(root)).toBe(true);
  });

  it('leaves monorepos and repositories alone', () => {
    const mono = fixture({ 'package.json': { name: 'mono', workspaces: ['packages/*'] }, 'packages/a/package.json': { name: 'a' } });
    expect(isWorkspace(mono)).toBe(false);
    const single = fixture({ 'package.json': { name: 'app' }, 'tools/x/package.json': { name: 'x' } }, { git: true });
    expect(isWorkspace(single)).toBe(false);
  });

  it('sums up what several projects share, with the counts as ranges', async () => {
    const root = fixture({});
    for (const [name, files] of [
      ['a', 3],
      ['b', 5],
    ] as const) {
      mkdirSync(join(root, name, 'src'), { recursive: true });
      writeFileSync(join(root, name, 'package.json'), JSON.stringify({ name, dependencies: { left: '1' } }));
      for (let i = 0; i < files; i++) writeFileSync(join(root, name, 'src', `f${i}.ts`), 'export const x = 1;\n'.repeat(1001));
    }
    const ws = await checkWorkspace(root, { quick: true });
    expect(ws.projects.map((p) => p.path)).toEqual(['a', 'b']);
    expect(ws.shared.find((s) => s.check === 'big-files')).toMatchObject({ summary: '3–5 files over 1000 lines', projects: ['a', 'b'] });
  }, 120_000);
});
