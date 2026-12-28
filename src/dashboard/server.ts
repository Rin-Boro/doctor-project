import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { lang, tr } from '../i18n.js';
import { renderHtml } from '../reporters/html.js';
import { Checker } from './checker.js';
import { Live } from './live.js';
import { renderPage } from './page.js';
import { discover, STORE, Store, type Found } from './projects.js';

export interface DashboardOptions {
  roots: string[];
  version: string;
  port?: number;
  store?: Store;
  live?: Live;
  checker?: Checker;
  // where the running instance writes its address; tests point it elsewhere
  lockFile?: string | null;
  background?: boolean;
}

export interface Dashboard {
  url: string;
  port: number;
  close: () => Promise<void>;
}

const LOCK = join(STORE, 'server.json');
const PORT = 4777;

function send(res: ServerResponse, status: number, body: string, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(body);
}

const json = (res: ServerResponse, data: unknown, status = 200) => send(res, status, JSON.stringify(data));

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 100_000) throw new Error('request too large');
  }
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

// the address of a dashboard that's already running, if it still answers
export async function running(lockFile = LOCK): Promise<string | null> {
  try {
    const { url } = JSON.parse(readFileSync(lockFile, 'utf8')) as { url: string };
    const res = await fetch(new URL('api/ping', url), { signal: AbortSignal.timeout(1500) });
    return res.ok ? url : null;
  } catch {
    return null;
  }
}

export function openBrowser(url: string) {
  // start needs a quoted title argument that node's quoting mangles; rundll32 takes the url as it is
  const [cmd, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true })
    .on('error', () => {})
    .unref();
}

export async function startDashboard(opts: DashboardOptions): Promise<Dashboard> {
  const store = opts.store ?? new Store();
  const live = opts.live ?? new Live();
  const checker = opts.checker ?? new Checker(store);
  // in the path, so another site open in the browser can't reach the api even if it guesses the port
  const token = randomBytes(16).toString('hex');
  const base = `/${token}/`;
  let found: Found[] = [];
  let port = 0;

  const rescan = async () => {
    found = discover(opts.roots);
    await checker.refresh(found);
  };

  const projects = () => {
    const summaries = store.summaries();
    const waiting = new Set(checker.waiting.map((d) => d.toLowerCase()));
    const current = checker.current?.dir.toLowerCase();
    return {
      roots: opts.roots,
      checking: checker.current?.dir ?? null,
      queued: waiting.size,
      busy: checker.busyReason && tr(checker.busyReason),
      projects: found.map((p) => {
        const key = p.dir.toLowerCase();
        const s = summaries[key];
        return {
          ...p,
          state: key === current ? 'checking' : waiting.has(key) ? 'queued' : null,
          summary: s && { ...s, top: s.top.map((x) => ({ ...x, summary: tr(x.summary) })), failed: s.failed && tr(s.failed) },
        };
      }),
    };
  };

  const known = (dir: unknown): string | null => {
    if (typeof dir !== 'string') return null;
    return found.find((p) => p.dir.toLowerCase() === dir.toLowerCase())?.dir ?? null;
  };

  const server = createServer(async (req, res) => {
    // a page on another site resolving its own name to 127.0.0.1 still sends its own Host
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, 'forbidden', 'text/plain');
    const url = new URL(req.url ?? '/', `http://${host}`);
    if (!url.pathname.startsWith(base)) return send(res, 404, 'not found', 'text/plain');
    const path = url.pathname.slice(base.length);
    try {
      if (req.method === 'POST') {
        // a form posted from elsewhere can't set this without the browser asking first
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, 'json only', 'text/plain');
        const origin = req.headers.origin;
        if (origin && origin !== `http://${host}`) return send(res, 403, 'forbidden', 'text/plain');
      }
      if (req.method === 'GET' && path === '')
        return send(res, 200, renderPage({ lang: lang(), version: opts.version }), 'text/html; charset=utf-8');
      if (req.method === 'GET' && path === 'api/ping') return json(res, { ok: true, version: opts.version });
      if (req.method === 'GET' && path === 'api/machine') return json(res, await live.view());
      if (req.method === 'GET' && path === 'api/projects') return json(res, projects());
      if (req.method === 'POST' && path === 'api/stop') {
        const { pids } = await body(req);
        if (!Array.isArray(pids) || !pids.every((p) => Number.isInteger(p)))
          return json(res, { error: 'pids must be a list of numbers' }, 400);
        const results = await live.stop(pids as number[]);
        return json(res, { results: results.map((r) => ({ pid: r.app.pid, ok: r.ok, error: r.error && tr(r.error), rss: r.app.rss })) });
      }
      if (req.method === 'POST' && path === 'api/check') {
        const data = await body(req);
        const dir = known(data.dir);
        if (!dir) return json(res, { error: 'unknown project' }, 400);
        checker.enqueue(dir, data.full !== true, true);
        return json(res, projects());
      }
      if (req.method === 'POST' && path === 'api/rescan') {
        await rescan();
        return json(res, projects());
      }
      if (req.method === 'GET' && path === 'report') {
        const dir = known(url.searchParams.get('dir'));
        const report = dir && store.report(dir);
        if (!report) return send(res, 404, 'no report yet', 'text/plain');
        return send(res, 200, renderHtml(report), 'text/html; charset=utf-8');
      }
      send(res, 404, 'not found', 'text/plain');
    } catch (err) {
      json(res, { error: (err as Error).message }, 500);
    }
  });

  await new Promise<void>((resolve, reject) => {
    const listen = (p: number) => {
      server.once('error', (err: NodeJS.ErrnoException) => {
        // the usual port is taken: any free one will do, the lock file says which
        if (err.code === 'EADDRINUSE' && p !== 0) listen(0);
        else reject(err);
      });
      server.listen(p, '127.0.0.1', () => resolve());
    };
    listen(opts.port ?? PORT);
  });
  const address = server.address();
  port = typeof address === 'object' && address ? address.port : 0;
  const url = `http://127.0.0.1:${port}${base}`;

  const lockFile = opts.lockFile === undefined ? LOCK : opts.lockFile;
  if (lockFile) {
    mkdirSync(join(lockFile, '..'), { recursive: true });
    writeFileSync(lockFile, JSON.stringify({ url, pid: process.pid }));
  }

  await rescan();
  // projects appear and get edited while it runs; finding them again costs a few directory reads
  const rescanTimer = setInterval(() => void rescan().catch(() => {}), 10 * 60_000);
  rescanTimer.unref();
  if (opts.background !== false) checker.start();

  return {
    url,
    port,
    close: async () => {
      clearInterval(rescanTimer);
      checker.stop();
      live.close();
      if (lockFile) rmSync(lockFile, { force: true });
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
