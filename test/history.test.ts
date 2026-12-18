import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { diagnose } from '../src/doctor.js';
import * as history from '../src/repo/history.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const KEY = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';

function repo(files: Record<string, string>) {
  const root = fixture({ 'package.json': '{"name":"app"}', ...files }, { git: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stdio: 'pipe' }).toString();
  return { root, git };
}

describe('git history', () => {
  it('finds a token that was committed and deleted later', async () => {
    const { root, git } = repo({ 'src/index.js': 'export {}' });
    writeFileSync(join(root, 'src/config.js'), `export const token = '${KEY}';`);
    writeFileSync(join(root, '.env'), 'STRIPE_SECRET=k8Hq2Lm9Pz4Xw7Rt1Vb6Nc3\nAPP_NAME=shop\n');
    git('add', '-A');
    git('commit', '-qm', 'config');
    rmSync(join(root, 'src/config.js'));
    rmSync(join(root, '.env'));
    git('add', '-A');
    git('commit', '-qm', 'oops');

    const c = (await diagnose(root, { checks: [history.historySecrets], machine: false })).checks[0];
    expect(c.status).toBe('error');
    expect(c.issues!.map((i) => i.file).sort()).toEqual(['.env', 'src/config.js']);
    expect(c.issues!.every((i) => !i.message.includes(KEY))).toBe(true);
  });

  it('lists branches already merged into main', async () => {
    const { root, git } = repo({ 'a.txt': 'a' });
    git('branch', '-M', 'main');
    git('checkout', '-qb', 'feature');
    writeFileSync(join(root, 'b.txt'), 'b');
    git('add', '-A');
    git('commit', '-qm', 'b');
    git('checkout', '-q', 'main');
    git('merge', '-q', 'feature');
    git('branch', 'wip');
    git('checkout', '-qb', 'unmerged');
    writeFileSync(join(root, 'c.txt'), 'c');
    git('add', '-A');
    git('commit', '-qm', 'c');
    git('checkout', '-q', 'main');

    const c = (await diagnose(root, { checks: [history.mergedBranches], machine: false })).checks[0];
    expect(c.issues!.map((i) => i.message)).toEqual(['feature is merged into main', 'wip is merged into main']);
    expect(c.command).toBe('git branch -d feature wip');
  });

  it('wants dependabot or renovate once there is a remote', async () => {
    const { root, git } = repo({ 'a.txt': 'a' });
    const run = async () => (await diagnose(root, { checks: [history.dependencyUpdates], machine: false })).checks[0];
    expect((await run()).status).toBe('skip');
    git('remote', 'add', 'origin', 'https://github.com/someone/app.git');
    expect((await run()).status).toBe('warn');
    writeFileSync(join(root, 'renovate.json'), '{}');
    expect((await run()).status).toBe('ok');
  });
});
