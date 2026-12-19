import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import * as perf from '../src/checks/performance.js';
import * as security from '../src/checks/security.js';
import { createContext } from '../src/context.js';
import { diagnose } from '../src/doctor.js';
import { run } from '../src/exec.js';
import { planFixes } from '../src/fix/fixers.js';
import { Mover } from '../src/fix/move.js';
import { makeSnapshot, snapshot, type Proc } from '../src/machine/snapshot.js';
import { sessionLeftovers } from '../src/machine/session.js';
import { killSame } from '../src/machine/stop.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const win = process.platform === 'win32';
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('running commands', () => {
  it('passes arguments to npm as they are, without cmd running part of them', async () => {
    const res = await run('npm', ['--version', 'x&echo INJECTED'], { cwd: process.cwd(), timeout: 60_000 });
    expect(res.stdout).not.toContain('INJECTED');
  });

  it.runIf(win)('refuses arguments cmd would expand', async () => {
    const res = await run('npm', ['--version', '%PATH%'], { cwd: process.cwd() });
    expect(res.code).toBe(-1);
  });

  it('gives up on time and takes the whole command down with it', async () => {
    const name = `hang-${process.pid}-${Date.now()}.js`;
    const dir = fixture({ [name]: 'setInterval(() => {}, 1000);\n' });
    const start = Date.now();
    const res = await run('npm', ['exec', '--', 'node', name], { cwd: dir, timeout: 4000 });
    expect(res.stderr).toContain('timed out');
    expect(Date.now() - start).toBeLessThan(15_000);
    await new Promise((r) => setTimeout(r, 1500));
    const left = [...(await snapshot({ light: true })).procs.values()].filter((p) => p.cmd?.includes(name));
    expect(left).toEqual([]);
  }, 30_000);
});

describe('stopping processes', () => {
  it('leaves a pid alone once it belongs to another process', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' });
    const pid = child.pid!;
    await new Promise((r) => setTimeout(r, 300));
    const started = (await snapshot({ light: true })).procs.get(pid)!.started;

    await killSame(new Map([[pid, started - 60_000]]));
    await new Promise((r) => setTimeout(r, 300));
    expect(alive(pid)).toBe(true);

    await killSame(new Map([[pid, started]]));
    await new Promise((r) => (child.exitCode !== null || child.signalCode ? r(null) : child.on('exit', r)));
    expect(alive(pid)).toBe(false);
  }, 30_000);
});

describe('session cleanup', () => {
  const root = fixture({ 'app/package.json': '{}', 'app/.next/build/postcss.js': '', 'other/package.json': '{}' }).replace(/\\/g, '/');
  const t = Date.now() - 3600_000;
  const p = (pid: number, ppid: number, name: string, started: number, cmd?: string): Proc => ({ pid, ppid, name, started, rss: 5e7, cmd });
  const base = [
    p(10, 1, 'claude.exe', t),
    p(11, 10, 'bash.exe', t + 1000),
    p(12, 11, 'node.exe', t + 2000, `node ${root}/app/node_modules/vite/bin/vite.js`),
    p(20, 10, 'bash.exe', t + 9000),
    p(21, 20, 'node.exe', t + 9100, 'node C:/x/doctor-project/dist/cli.js session-cleanup'),
    p(30, 999, 'node.exe', t + 3000, `node ${root}/app/.next/build/postcss.js`),
  ];

  it('leaves an orphan alone when another session works in the same folder', () => {
    const snap = makeSnapshot(
      [...base, p(60, 1, 'claude.exe', t - 100), p(61, 60, 'node.exe', t + 50, `node ${root}/app/node_modules/vitest/vitest.mjs`)],
      [],
      t + 10_000,
    );
    const { apps } = sessionLeftovers(snap, { self: 21, cwd: `${root}/app` });
    expect(apps.map((a) => a.pid)).toEqual([12]);
  });

  it("doesn't claim orphans when the session runs from the home folder", () => {
    const snap = makeSnapshot(base, [], t + 10_000);
    const { apps } = sessionLeftovers(snap, { self: 21, cwd: root, home: root });
    expect(apps.map((a) => a.pid)).toEqual([12]);
    expect(
      sessionLeftovers(snap, { self: 21, cwd: `${root}/app`, home: homedir() })
        .apps.map((a) => a.pid)
        .sort(),
    ).toEqual([12, 30]);
  });
});

describe('lockfiles', () => {
  it('keeps package-lock.json when npm is the manager', async () => {
    const root = fixture({
      'package.json': { name: 'app', packageManager: 'npm@10.0.0', dependencies: { a: '1' } },
      'package-lock.json': '{}',
      'yarn.lock': '',
    });
    const report = await diagnose(root, { checks: [security.lockfile] });
    expect(report.checks[0].advice).toBe('Keep one package manager: delete yarn.lock');
  });

  it("doesn't delete npm-shrinkwrap.json", async () => {
    const root = fixture({
      'package.json': { name: 'app', packageManager: 'npm@10.0.0' },
      'npm-shrinkwrap.json': '{}',
      'yarn.lock': '',
    });
    const fix = (await planFixes(await createContext(root))).find((f) => f.title.startsWith('Delete'))!;
    expect(fix.title).toBe('Delete yarn.lock (package.json says npm)');
    await fix.apply();
    expect(existsSync(join(root, 'npm-shrinkwrap.json'))).toBe(true);
  }, 60_000);
});

describe('dev tools in dependencies', () => {
  it('keeps a tool the start script runs', async () => {
    const root = fixture({
      'package.json': {
        name: 'api',
        private: true,
        scripts: { start: 'ts-node src/index.ts', build: 'tsc' },
        dependencies: { 'ts-node': '10', typescript: '5' },
      },
      'node_modules/ts-node/package.json': { name: 'ts-node', bin: { 'ts-node': 'dist/bin.js', 'ts-node-esm': 'dist/esm.js' } },
      'src/index.ts': 'export {};\n',
    });
    const report = await diagnose(root, { checks: [perf.devInDeps] });
    expect(report.checks[0].summary).toBe('1 dev tool in dependencies: typescript');
  });
});

describe('moving files', () => {
  it('rewrites aliases from jsconfig.json and from an extended config', async () => {
    const js = fixture(
      {
        'package.json': { name: 'app' },
        'jsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
        'src/pages/Card.jsx': 'export const Card = () => null;\n',
        'src/app.jsx': "import { Card } from '@/pages/Card';\nexport const App = Card;\n",
      },
      { git: true },
    );
    const mover = new Mover(await createContext(js));
    expect(mover.affected('src/pages/Card.jsx')).toEqual(['src/app.jsx']);
    await mover.move('src/pages/Card.jsx', 'src/components/Card.jsx');
    expect(readFileSync(join(js, 'src/app.jsx'), 'utf8')).toContain("from '@/components/Card'");

    const ts = fixture(
      {
        'package.json': { name: 'app' },
        'tsconfig.base.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "~/*": ["src/*"] } } }',
        'tsconfig.json': '{ "extends": "./tsconfig.base.json" }',
        'src/lib/a.ts': 'export const a = 1;\n',
        'src/b.ts': "import { a } from '~/lib/a';\nexport const b = a;\n",
      },
      { git: true },
    );
    expect(new Mover(await createContext(ts)).affected('src/lib/a.ts')).toEqual(['src/b.ts']);
  }, 60_000);
});
