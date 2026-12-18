import { execFileSync } from 'node:child_process';
import { readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { machineJunk, oldVersions, parseDockerSize, parseWorktrees } from '../src/machine/junk.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

describe('machine junk', () => {
  it('reads docker sizes', () => {
    expect(parseDockerSize('1.234GB (45%)')).toBeCloseTo(1.234e9);
    expect(parseDockerSize('512.3MB')).toBeCloseTo(5.123e8);
    expect(parseDockerSize('0B')).toBe(0);
  });

  it('keeps the newest node of each major, the default and the running one', () => {
    const versions = ['v18.20.0', 'v20.10.0', 'v20.11.1', 'v20.9.0', 'v22.1.0', 'v22.3.0'];
    const keep = ['C:/Users/x/fnm/node-versions/v20.9.0/installation'];
    expect(oldVersions(versions, keep).sort()).toEqual(['v20.10.0', 'v22.1.0']);
  });

  it('reads git worktree list', () => {
    const text = [
      'worktree /code/app',
      'HEAD abc',
      'branch refs/heads/main',
      '',
      'worktree /code/app-old',
      'HEAD def',
      'detached',
      '',
      'worktree /code/gone',
      'HEAD 123',
      'branch refs/heads/x',
      'prunable gitdir file points to non-existent location',
    ].join('\n');
    expect(parseWorktrees(text)).toEqual([
      { path: '/code/app', branch: 'main', prunable: false },
      { path: '/code/app-old', branch: undefined, prunable: false },
      { path: '/code/gone', branch: 'x', prunable: true },
    ]);
  });

  it('finds worktrees nobody touched for weeks', async () => {
    const root = fixture({ 'app/package.json': '{}', 'app/index.js': 'x' });
    const app = join(root, 'app');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: app, stdio: 'ignore' });
    git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
    git('worktree', 'add', '-q', '-b', 'old-idea', join(root, 'app-old'));
    git('worktree', 'add', '-q', '-b', 'today', join(root, 'app-new'));
    const past = new Date(Date.now() - 40 * 86_400_000);
    const old = join(root, 'app-old');
    for (const name of readdirSync(old)) utimesSync(join(old, name), past, past);

    const junk = await machineJunk({ root, running: [] });
    const trees = junk.find((j) => j.kind === 'worktrees')!;
    expect(trees.lines).toHaveLength(1);
    expect(trees.lines[0]).toMatch(/^app-old .*old-idea, untouched 40 days$/);
    expect(trees.command).toContain('worktree remove');
  });
});
