import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseAge } from '../src/machine/command.js';
import { staleProjects } from '../src/machine/modules.js';
import { identify, scanMachine } from '../src/machine/scan.js';
import { parseClock, type Proc } from '../src/machine/snapshot.js';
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

  it('parses ages', () => {
    expect(parseAge('30m')).toBe(30 * 60_000);
    expect(parseAge('2h')).toBe(2 * 3_600_000);
    expect(parseAge('1d')).toBe(86_400_000);
    expect(parseAge('soon')).toBeNull();
  });
});

describe('abandoned processes', () => {
  const dir = fixture({});
  const marker = `repodoctor-test-${process.pid}`;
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

    const { apps } = await scanMachine();
    const app = apps.find((a) => a.cmd.includes(marker));
    expect(app).toBeDefined();
    pid = app!.pid;
    expect(app!.ports).toContain(port);
    expect(app!.protected).toBe(false);
    // linux can hand orphans to a subreaper instead of pid 1, so only the other two are certain
    if (process.platform !== 'linux') expect(app!.orphan).toBe(true);

    const [result] = await stopApps([app!]);
    expect(result.ok).toBe(true);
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
