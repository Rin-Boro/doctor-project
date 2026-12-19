import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseAge } from '../src/machine/command.js';
import { staleProjects } from '../src/machine/modules.js';
import { identify, scanMachine } from '../src/machine/scan.js';
import { nameOf, parseClock, type Proc } from '../src/machine/snapshot.js';
import { stopApps } from '../src/machine/stop.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const proc = (cmd: string, extra: Partial<Proc> = {}): Proc => ({ pid: 1, ppid: 0, name: 'node', started: 0, rss: 0, cmd, ...extra });

describe('process descriptions', () => {
  it('names the tool behind a node command line', () => {
    expect(identify(proc('node "C:\\work\\app\\node_modules\\.bin\\\\..\\vite\\bin\\vite.js" --port 8095'))).toMatchObject({
      label: 'vite',
      kind: 'dev',
    });
    expect(identify(proc('C:\\nodejs\\node.exe ../../node_modules/next/dist/bin/next dev --turbopack'))).toMatchObject({
      label: 'next dev',
      kind: 'dev',
    });
    expect(identify(proc('node /home/me/app/node_modules/typescript/bin/tsc -w'))).toMatchObject({ label: 'tsc', kind: 'watch' });
    expect(identify(proc('node /home/me/app/node_modules/eslint/bin/eslint.js . --cache-strategy content'))).toMatchObject({
      label: 'eslint .',
      kind: 'task',
    });
    expect(identify(proc('npm run dev', { name: 'npm run dev' }))).toMatchObject({ label: 'npm run dev', kind: 'pm' });
    expect(identify(proc('node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js')).kind).toBe('agent');
    expect(identify(proc('node /home/me/.npm/_npx/1/node_modules/@modelcontextprotocol/server-github/dist/index.js')).kind).toBe('mcp');
  });

  it('reads ps clock values from mac and linux', () => {
    expect(parseClock('05:07')).toBe(307);
    expect(parseClock('01:02:03')).toBe(3723);
    expect(parseClock('2-01:00:00')).toBe(2 * 86400 + 3600);
    expect(parseClock('0:01.50')).toBe(1.5);
  });

  it('names node by its program when linux shows the thread name', () => {
    expect(nameOf('MainThread', '/opt/node/24/bin/node -e x')).toBe('node');
    expect(nameOf('node', '/usr/bin/node server.js')).toBe('node');
    expect(nameOf('python3', '/usr/bin/python3 app.py')).toBe('python3');
  });

  it('parses ages', () => {
    expect(parseAge('30m')).toBe(30 * 60_000);
    expect(parseAge('2h')).toBe(2 * 3_600_000);
    expect(parseAge('1d')).toBe(86_400_000);
    expect(parseAge('soon')).toBeNull();
  });
});

describe('abandoned processes', () => {
  const dir = fixture({});
  const marker = `doctor-project-test-${process.pid}`;
  const portFile = join(dir, 'port');
  let pid = 0;

  afterAll(() => {
    try {
      if (pid) process.kill(pid);
    } catch {}
  });

  it('finds a server whose parent exited, and stops it', async () => {
    const server = `const s=require('http').createServer().listen(0,()=>require('fs').writeFileSync(${JSON.stringify(portFile)},String(s.address().port)));setInterval(()=>{},1e3)`;
    const launcher = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(server)},${JSON.stringify(marker)}],{detached:true,stdio:'ignore',windowsHide:true}).unref()`;
    execFileSync(process.execPath, ['-e', launcher]);
    for (let i = 0; i < 100 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
    const port = Number(readFileSync(portFile, 'utf8'));

    const { apps, snapshot } = await scanMachine();
    const app = apps.find((a) => a.cmd.includes(marker));
    // what the scan saw of it, for when a platform behaves differently
    const seen = [...snapshot.procs.values()].filter((p) => p.cmd?.includes(marker));
    const parents = seen.map((p) => snapshot.procs.get(p.ppid));
    expect(app, JSON.stringify({ seen, parents, apps: apps.map((a) => [a.pid, a.label, a.kind]) })).toBeDefined();
    pid = app!.pid;
    expect(app!.ports, `listening on ${app!.ports.join(',')}`).toContain(port);
    expect(app!.protected).toBe(false);
    // linux can hand orphans to a subreaper instead of pid 1, so only the other two are certain
    if (process.platform !== 'linux') expect(app!.orphan).toBe(true);

    const [result] = await stopApps([app!]);
    expect(result.ok, result.error).toBe(true);
    expect(() => process.kill(pid, 0)).toThrow();
  }, 30_000);
});

describe('forgotten node_modules', () => {
  it('lists projects nobody touched for a month', async () => {
    const root = fixture({
      'old/package.json': '{}',
      'old/node_modules/a/index.js': 'x'.repeat(5000),
      'old/.next/cache/x': 'y'.repeat(1000),
      'fresh/package.json': '{}',
      'fresh/node_modules/b/index.js': 'y',
      'no-modules/package.json': '{}',
    });
    const past = new Date(Date.now() - 60 * 86_400_000);
    utimesSync(join(root, 'old/package.json'), past, past);

    const stale = await staleProjects(root);
    expect(stale.map((p) => p.name)).toEqual(['old']);
    expect(stale[0].bytes).toBe(6000);
    expect(stale[0].dirs).toHaveLength(2);
  });
});

describe('servers', () => {
  it('reads listening sockets with their address and tells dev servers from other programs', async () => {
    const { parseNetstat, makeSnapshot } = await import('../src/machine/snapshot.js');
    const { servers } = await import('../src/machine/servers.js');
    const listeners = parseNetstat(
      [
        '  TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       100',
        '  TCP    127.0.0.1:5432         0.0.0.0:0              ABHÖREN         200',
        '  TCP    0.0.0.0:27036          0.0.0.0:0              LISTENING       300',
        '  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4',
        '  TCP    [::1]:3000             [::]:0                 LISTENING       100',
        '  TCP    127.0.0.1:3000         127.0.0.1:51000        ESTABLISHED     100',
      ].join('\n'),
    );
    expect(listeners).toHaveLength(5);
    const now = Date.now();
    const proc = (pid: number, name: string) => ({ pid, ppid: 1, name, started: now - 60_000, rss: 1e8 });
    const snap = makeSnapshot([proc(100, 'node.exe'), proc(200, 'postgres.exe'), proc(300, 'steam.exe'), proc(4, 'System')], listeners);
    const list = servers(snap, []);
    const by = (port: number) => list.find((s) => s.port === port)!;
    expect(by(3000)).toMatchObject({ kind: 'dev', exposed: true, addresses: ['0.0.0.0', '::1'] });
    expect(by(5432)).toMatchObject({ kind: 'dev', label: 'PostgreSQL', exposed: false });
    expect(by(27036)).toMatchObject({ kind: 'app', label: 'Steam' });
    expect(by(445).kind).toBe('system');
  });

  it('names what holds a port and the next free one', async () => {
    const { parseNetstat, makeSnapshot } = await import('../src/machine/snapshot.js');
    const { servers } = await import('../src/machine/servers.js');
    const { portOwner } = await import('../src/machine/port.js');
    const listeners = parseNetstat(
      ['  TCP    127.0.0.1:3000   0.0.0.0:0   LISTENING   10', '  TCP    127.0.0.1:3001   0.0.0.0:0   LISTENING   10'].join('\n'),
    );
    const snap = makeSnapshot(
      [
        { pid: 10, ppid: 1, name: 'node.exe', started: 1000, rss: 3e8, cmd: 'node server.js' },
        { pid: 11, ppid: 10, name: 'node.exe', started: 2000, rss: 1e8, cmd: 'node worker.js' },
      ],
      listeners,
    );
    const owner = portOwner(snap, servers(snap, []), 3000);
    expect(owner).toMatchObject({ port: 3000, free: 3002, rss: 4e8, cmd: 'node server.js' });
    expect(owner.server?.pid).toBe(10);
    expect(portOwner(snap, [], 4000)).toEqual({ port: 4000 });
  });
});

describe('package caches', () => {
  it('clears cache folders but leaves the one something runs from', async () => {
    const { cleanCache } = await import('../src/machine/caches.js');
    const root = fixture({ 'npm/_cacache/a': 'x'.repeat(100), 'npm/_npx/123/node_modules/mcp/index.js': 'y' });
    const dirs = [join(root, 'npm/_cacache'), join(root, 'npm/_npx')];
    const running = [`node ${join(root, 'npm/_npx/123/node_modules/mcp/index.js')}`];
    const skipped = await cleanCache({ tool: 'npm', dirs, bytes: 101 }, running);
    expect(skipped).toEqual([dirs[1]]);
    expect(existsSync(dirs[0])).toBe(false);
    expect(existsSync(dirs[1])).toBe(true);
  });
});

describe('session cleanup', () => {
  it('stops what this agent session started and nothing else', async () => {
    const { makeSnapshot } = await import('../src/machine/snapshot.js');
    const { sessionLeftovers } = await import('../src/machine/session.js');
    const root = fixture({ 'app/package.json': '{}', 'app/.next/build/postcss.js': '', 'other/package.json': '{}' }).replace(/\\/g, '/');
    const t = Date.now() - 3600_000;
    const p = (pid: number, ppid: number, name: string, started: number, cmd?: string): Proc => ({
      pid,
      ppid,
      name,
      started,
      rss: 5e7,
      cmd,
    });
    const snap = makeSnapshot(
      [
        p(10, 1, 'claude.exe', t),
        p(11, 10, 'bash.exe', t + 1000),
        p(12, 11, 'node.exe', t + 2000, `node ${root}/app/node_modules/vite/bin/vite.js`),
        p(13, 10, 'node.exe', t + 500, 'node C:/x/node_modules/@modelcontextprotocol/server-filesystem/dist/index.js'),
        p(20, 10, 'bash.exe', t + 9000),
        p(21, 20, 'node.exe', t + 9100, 'node C:/x/doctor-project/dist/cli.js session-cleanup'),
        p(30, 999, 'node.exe', t + 3000, `node ${root}/app/.next/build/postcss.js`),
        p(31, 998, 'node.exe', t - 5000, `node ${root}/app/.next/build/postcss.js`),
        p(50, 1, 'claude.exe', t),
        p(51, 50, 'node.exe', t + 100, `node ${root}/other/node_modules/next/dist/bin/next dev`),
      ],
      [{ pid: 12, port: 5173, address: '127.0.0.1' }],
      t + 10_000,
    );
    const { agent, apps } = sessionLeftovers(snap, { self: 21, cwd: `${root}/app` });
    expect(agent?.pid).toBe(10);
    expect(apps.map((a) => a.pid).sort()).toEqual([12, 30]);
  });
});

describe('hook install', () => {
  it('adds and removes the SessionEnd hook without touching other settings', async () => {
    const { installHook, uninstallHook, hookStatus } = await import('../src/machine/hook.js');
    const other = { hooks: [{ type: 'command', command: 'echo bye' }] };
    const root = fixture({ '.claude/settings.json': { model: 'opus', hooks: { SessionEnd: [other] } } });
    const file = join(root, '.claude/settings.json');

    expect(installHook(root).changed).toBe(true);
    expect(installHook(root).changed).toBe(false);
    expect(hookStatus(root).installed).toBe(true);
    const s = JSON.parse(readFileSync(file, 'utf8'));
    expect(s.model).toBe('opus');
    expect(s.hooks.SessionEnd).toHaveLength(2);
    expect(s.hooks.SessionEnd[1].hooks[0].command).toMatch(/session-cleanup$/);

    expect(uninstallHook(root).changed).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus', hooks: { SessionEnd: [other] } });
  });
});
