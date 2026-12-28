import { request } from 'node:http';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { Checker } from '../src/dashboard/checker.js';
import type { Live } from '../src/dashboard/live.js';
import { renderPage } from '../src/dashboard/page.js';
import { defaultRoots, discover, isStale, Store, summarize } from '../src/dashboard/projects.js';
import { startDashboard, type Dashboard } from '../src/dashboard/server.js';
import type { Report } from '../src/doctor.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const report = (root: string, score = 70): Report => ({
  name: 'x',
  root,
  stack: [],
  notes: [],
  score,
  levels: { project: score, repo: 90 },
  checks: [
    { id: 'a', level: 'project', category: 'dependencies', status: 'warn', summary: '3 unused dependencies', ms: 1 },
    { id: 'b', level: 'project', category: 'structure', status: 'error', summary: '1 circular dependency', ms: 1 },
    { id: 'c', level: 'repo', category: 'security', status: 'ok', summary: 'No secrets', ms: 1 },
  ],
  recommendations: [],
  minutes: 0,
  ms: 1,
});

const until = async (ok: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('finding projects', () => {
  it('finds projects one and two levels down, skips set-aside ones', () => {
    const root = fixture({
      'shop/package.json': '{}',
      'clients/blog/package.json': '{}',
      '_old/package.json': '{}',
      'notes/readme.md': 'x',
    });
    const found = discover([root]);
    expect(found.map((p) => p.name).sort()).toEqual(['blog', 'shop']);
    const blog = found.find((p) => p.name === 'blog')!;
    expect(blog.path).toMatch(/\/clients\/blog$/);
    expect(blog.root).toBe(root);
  });

  it('opens a folder of repositories that has a package.json of its own', () => {
    const root = fixture({
      'company/package.json': '{}',
      'company/api/package.json': '{}',
      'company/api/.git/config': '',
      'company/web/package.json': '{}',
      'company/web/.git/config': '',
    });
    expect(
      discover([root])
        .map((p) => p.path.split('/').slice(-2).join('/'))
        .sort(),
    ).toEqual(['company/api', 'company/web']);
  });

  it('takes a root that is a project itself, and lists each project once', () => {
    const root = fixture({ 'package.json': '{}', 'sub/package.json': '{}' });
    expect(discover([root, root]).map((p) => p.dir)).toEqual([root]);
  });

  it('only offers code folders that exist', () => {
    const home = fixture({ 'GitHub/a/package.json': '{}', 'code/.keep': '' });
    expect(defaultRoots(home, [])).toEqual([join(home, 'GitHub'), join(home, 'code')]);
    const drive = fixture({ 'Projects/x/package.json': '{}' });
    expect(defaultRoots(home, [drive])).toContain(join(drive, 'Projects'));
  });
});

describe('summaries', () => {
  it('keeps the worst findings first', () => {
    const s = summarize(report('/p'), 5, true, 10);
    expect(s).toMatchObject({ score: 70, errors: 1, warns: 1, checked: 10, changed: 5, quick: true });
    expect(s.top.map((x) => x.status)).toEqual(['error', 'warn']);
  });

  it('checks again after an edit or a day', () => {
    const s = summarize(report('/p'), 1000, true, 2000);
    expect(isStale(undefined, 0)).toBe(true);
    expect(isStale(s, 1000, 3000)).toBe(false);
    expect(isStale(s, 1500, 3000)).toBe(true);
    expect(isStale(s, 1000, 2000 + 86_400_001)).toBe(true);
  });

  it('stores summaries and reports per project', () => {
    const store = new Store(fixture({}));
    store.save(summarize(report('C:/Code/Shop'), 1, true), report('C:/Code/Shop'));
    expect(store.summaries()['c:/code/shop'].score).toBe(70);
    expect(store.report('c:/code/shop')?.score).toBe(70);
    expect(store.report('c:/code/other')).toBeNull();
  });
});

describe('checker', () => {
  const idle = { free: 16e9, total: 32e9, cpu: 5 };

  it('checks what is stale, one at a time, and skips copies', async () => {
    const store = new Store(fixture({}));
    const seen: string[] = [];
    const checker = new Checker(store, {
      check: async (dir) => (seen.push(dir), report(dir)),
      load: async () => idle,
      changed: async () => 1,
      idleMs: 20,
    });
    await checker.refresh([
      { dir: '/a', name: 'a', root: '/', path: 'a' },
      { dir: '/b', name: 'b', root: '/', path: 'b', copyOf: 'a' },
    ]);
    expect(checker.waiting).toEqual(['/a']);
    checker.start();
    await until(() => Boolean(store.summaries()['/a']));
    checker.stop();
    expect(seen).toEqual(['/a']);
    // nothing changed since, so nothing to do
    await checker.refresh([{ dir: '/a', name: 'a', root: '/', path: 'a' }]);
    expect(checker.waiting).toEqual([]);
  });

  it('waits while the machine is busy', async () => {
    const store = new Store(fixture({}));
    let checked = 0;
    const checker = new Checker(store, {
      check: async (dir) => (checked++, report(dir)),
      load: async () => ({ free: 1e9, total: 32e9, cpu: 95 }),
      changed: async () => 1,
      idleMs: 20,
    });
    checker.enqueue('/a', true);
    checker.start();
    await until(() => checker.busyReason !== null);
    checker.stop();
    expect(checked).toBe(0);
    expect(checker.waiting).toEqual(['/a']);
  });

  it('puts a full check asked by hand first', () => {
    const checker = new Checker(new Store(fixture({})), { idleMs: 20 });
    checker.enqueue('/a', true);
    checker.enqueue('/b', true);
    checker.enqueue('/b', false, true);
    expect(checker.waiting).toEqual(['/b', '/a']);
  });

  it('remembers a check that failed', async () => {
    const store = new Store(fixture({}));
    const checker = new Checker(store, {
      check: async () => {
        throw new Error('knip crashed\nstack');
      },
      load: async () => idle,
      changed: async () => 1,
      idleMs: 20,
    });
    checker.enqueue('/a', true);
    checker.start();
    await until(() => Boolean(store.summaries()['/a']));
    checker.stop();
    expect(store.summaries()['/a'].failed).toBe('knip crashed');
  });
});

describe('page', () => {
  it('comes in the report language and keeps its strings out of the html', () => {
    expect(renderPage({ lang: 'ru', version: '1.0.0' })).toContain('Node-процессы');
    expect(renderPage({ lang: 'en', version: '1.0.0' })).toContain('<html lang="en">');
  });
});

describe('server', () => {
  let dash: Dashboard | undefined;
  afterEach(async () => {
    await dash?.close();
    dash = undefined;
  });

  const stopped: number[][] = [];
  const live = {
    view: async () => ({ taken: 0, cpu: 1, total: 2, free: 1, apps: [], servers: [], programs: [] }),
    stop: async (pids: number[]) => (stopped.push(pids), []),
    close: () => {},
  } as unknown as Live;

  async function start() {
    const root = fixture({ 'shop/package.json': '{}' });
    const store = new Store(fixture({}));
    const checker = new Checker(store, { idleMs: 20 });
    dash = await startDashboard({ roots: [root], version: '1.0.0', port: 0, store, live, checker, lockFile: null, background: false });
    return { root, checker };
  }

  // raw requests, so the Host header can be anything
  function call(path: string, opts: { method?: string; host?: string; type?: string; body?: unknown } = {}) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: dash!.port,
          path,
          method: opts.method ?? 'GET',
          headers: { host: opts.host ?? `127.0.0.1:${dash!.port}`, ...(opts.type && { 'content-type': opts.type }) },
        },
        (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );
      req.on('error', reject);
      if (opts.body !== undefined) req.write(JSON.stringify(opts.body));
      req.end();
    });
  }

  const base = () => new URL(dash!.url).pathname;

  it('serves the page and the api only under its token', async () => {
    await start();
    expect((await call(base())).body).toContain('Doctor Project');
    expect(JSON.parse((await call(`${base()}api/ping`)).body)).toEqual({ ok: true, version: '1.0.0' });
    expect((await call('/api/ping')).status).toBe(404);
    expect((await call('/0123456789abcdef0123456789abcdef/api/ping')).status).toBe(404);
  });

  it('refuses requests addressed to another host name', async () => {
    await start();
    expect((await call(`${base()}api/ping`, { host: 'evil.example:80' })).status).toBe(403);
    expect((await call(`${base()}api/ping`, { host: `localhost:${dash!.port}` })).status).toBe(200);
  });

  it('takes actions only as json, and only for known projects', async () => {
    const { root } = await start();
    expect((await call(`${base()}api/stop`, { method: 'POST', type: 'text/plain', body: { pids: [1] } })).status).toBe(415);
    expect((await call(`${base()}api/stop`, { method: 'POST', type: 'application/json', body: { pids: ['1'] } })).status).toBe(400);
    await call(`${base()}api/stop`, { method: 'POST', type: 'application/json', body: { pids: [42] } });
    expect(stopped.at(-1)).toEqual([42]);

    expect((await call(`${base()}api/check`, { method: 'POST', type: 'application/json', body: { dir: '/etc' } })).status).toBe(400);
    const res = await call(`${base()}api/check`, {
      method: 'POST',
      type: 'application/json',
      body: { dir: join(root, 'shop'), full: true },
    });
    const shop = JSON.parse(res.body).projects.find((p: { name: string }) => p.name === 'shop');
    expect(shop.state).toBe('queued');
    expect((await call(`${base()}report?dir=${encodeURIComponent(join(root, 'shop'))}`)).status).toBe(404);
  });
});
