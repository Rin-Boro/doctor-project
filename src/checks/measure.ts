import { spawn } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { performance } from 'node:perf_hooks';
import type { Context } from '../context.js';
import { freeMemory, LOW_MEMORY, systemLoad, tooBusy } from '../machine/load.js';
import { snapshot, treeOf } from '../machine/snapshot.js';
import type { Check, Result } from '../types.js';
import { bytes } from '../util.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface Tracked {
  exit: Promise<number>;
  output(): string;
  tail(): string[];
  // bytes of the whole process tree
  current(): number;
  peak(): number;
  // stopped because the machine ran low on memory
  starved(): boolean;
  stop(): Promise<void>;
}

// runs a script and keeps an eye on it: memory of everything it starts, and free memory of the machine
function track(cmd: string, cwd: string, env: Record<string, string> = {}): Tracked {
  const child = spawn(cmd, {
    cwd,
    shell: true,
    windowsHide: true,
    // own process group on unix, so stopping it takes down everything the script started
    detached: process.platform !== 'win32',
    // CI makes watch-by-default runners (vitest, jest --watch) run once and exit
    env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1', ...env },
  });
  let out = '';
  const keep = (d: Buffer) => (out = (out + d.toString()).slice(-16_000));
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);

  let exited = false;
  const exit = new Promise<number>((resolve) => {
    child.on('error', () => resolve(-1));
    child.on('close', (c) => resolve(c ?? -1));
  }).finally(() => (exited = true));

  let current = 0;
  let peak = 0;
  let starved = false;
  const pids = new Set<number>(child.pid ? [child.pid] : []);

  const stop = async () => {
    if (!child.pid) return;
    if (!exited) {
      if (process.platform === 'win32') {
        await new Promise((r) =>
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
            .on('close', r)
            .on('error', r),
        );
      } else {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {}
        await Promise.race([exit, sleep(3000)]);
      }
    }
    // anything that slipped out of the tree would become exactly the kind of process we report as abandoned
    for (const pid of pids) {
      if (alive(pid)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    }
    await Promise.race([exit, sleep(5000)]);
  };

  void (async () => {
    while (!exited) {
      try {
        const snap = await snapshot({ light: true });
        const root = child.pid ? snap.procs.get(child.pid) : undefined;
        if (root) {
          const tree = treeOf(snap, root);
          for (const p of tree) pids.add(p.pid);
          current = tree.reduce((s, p) => s + p.rss, 0);
          peak = Math.max(peak, current);
        }
        if (!exited && (await freeMemory()) < LOW_MEMORY) {
          starved = true;
          await stop();
        }
      } catch {}
      if (!exited) await sleep(1000);
    }
  })();

  return {
    exit,
    output: () => out,
    tail: () =>
      out
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .slice(-12),
    current: () => current,
    peak: () => peak,
    starved: () => starved,
    stop,
  };
}

function took(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const TIMEOUT = 15 * 60_000;
const CI_RAM = 7e9;
const STARVED: Result = { status: 'warn', summary: 'stopped early, the machine ran low on memory', score: 0.5 };

async function runScript(what: string, cmd: string, cwd: string, slowAfter: number): Promise<Result> {
  // "Build fails", "Tests fail"
  const s = what === 'Tests' ? '' : 's';
  const start = performance.now();
  const job = track(cmd, cwd);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void job.stop();
  }, TIMEOUT);
  const code = await job.exit;
  const ms = performance.now() - start;
  clearTimeout(timer);

  if (job.starved()) return { ...STARVED, summary: `${what} ${STARVED.summary}` };
  if (timedOut)
    return {
      status: 'error',
      summary: `${what} didn't finish in ${took(TIMEOUT)}`,
      advice: `Find out why \`${cmd}\` hangs`,
      command: cmd,
      minutes: 60,
    };
  if (code !== 0) {
    return {
      status: 'error',
      summary: `${what} fail${s} (exit code ${code})`,
      issues: job.tail().map((message) => ({ message })),
      advice: `Fix \`${cmd}\`, it exits with code ${code}`,
      command: cmd,
      minutes: 30,
    };
  }
  const peak = job.peak();
  const summary = `${what} take${s} ${took(ms)}${peak ? `, peaks at ${bytes(peak)}` : ''}`;
  if (peak > CI_RAM * 0.6) {
    return {
      status: 'warn',
      summary: `${summary}, close to the 7 GB of a CI runner`,
      advice: `${what} use${s} ${bytes(peak)} of memory and may run out of it on CI`,
      minutes: 60,
    };
  }
  if (ms > slowAfter) return { status: 'warn', summary, advice: `${what} take${s} ${took(ms)}, worth profiling`, minutes: 60, score: 0.7 };
  return { status: 'ok', summary };
}

// measuring on a loaded machine gives wrong numbers and makes it worse
async function guard(): Promise<Result | null> {
  const busy = tooBusy(await systemLoad());
  return busy ? { status: 'skip', summary: `Not measured: ${busy}` } : null;
}

const scriptCmd = (ctx: Context, name: string) => (ctx.pm === 'npm' && name === 'test' ? 'npm test' : `${ctx.pm} run ${name}`);

export const buildTime: Check = {
  id: 'build-time',
  level: 'project',
  category: 'performance',
  measure: true,
  async run(ctx) {
    if (!ctx.pkg?.scripts?.build) return { status: 'skip', summary: 'No build script to measure' };
    return (await guard()) ?? runScript('Build', scriptCmd(ctx, 'build'), ctx.root, 3 * 60_000);
  },
};

export const testTime: Check = {
  id: 'test-time',
  level: 'project',
  category: 'performance',
  measure: true,
  async run(ctx) {
    const script = ctx.pkg?.scripts?.test;
    if (!script || /no test specified/.test(script)) return { status: 'skip', summary: 'No test script to measure' };
    return (await guard()) ?? runScript('Tests', scriptCmd(ctx, 'test'), ctx.root, 2 * 60_000);
  },
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: '127.0.0.1' });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500);
    socket
      .on('connect', () => done(true))
      .on('error', () => done(false))
      .on('timeout', () => done(false));
  });
}

const DEV_START =
  /\b(next|vite|nuxi?|astro|remix|webpack(-dev-server)?\s+serve|react-scripts\s+start|ng\s+serve|gatsby\s+develop|parcel)\b/;
const URL_RE = /https?:\/\/(localhost|127\.0\.0\.1|\[::1?\]|0\.0\.0\.0):(\d+)/;
const START_TIMEOUT = 120_000;
const PAGE_TIMEOUT = 120_000;
const IDLE = 10_000;

export const devServer: Check = {
  id: 'dev-server',
  level: 'project',
  category: 'performance',
  measure: true,
  async run(ctx) {
    const scripts = ctx.pkg?.scripts ?? {};
    const name = scripts.dev ? 'dev' : scripts.start && DEV_START.test(scripts.start) ? 'start' : null;
    if (!name) return { status: 'skip', summary: 'No dev script to measure' };
    const busy = await guard();
    if (busy) return busy;

    const cmd = scriptCmd(ctx, name);
    const port = await freePort();
    const start = performance.now();
    // PORT keeps it off ports that are already taken; BROWSER stops CRA and friends from opening a tab
    const job = track(cmd, ctx.root, { PORT: String(port), BROWSER: 'none' });
    let exited = false;
    void job.exit.then(() => (exited = true));
    try {
      let url: string | null = null;
      while (!url && !exited && !job.starved() && performance.now() - start < START_TIMEOUT) {
        const m = job.output().match(URL_RE);
        if (m) url = `http://${m[1] === '127.0.0.1' ? '127.0.0.1' : 'localhost'}:${m[2]}/`;
        else if (await listening(port)) url = `http://localhost:${port}/`;
        else await sleep(300);
      }
      if (job.starved()) return { ...STARVED, summary: `Dev server ${STARVED.summary}` };
      if (!url) {
        const why = exited ? `exits (code ${await job.exit})` : `didn't start in ${took(START_TIMEOUT)}`;
        return {
          status: 'error',
          summary: `Dev server ${why}`,
          issues: job.tail().map((message) => ({ message })),
          advice: `Fix \`${cmd}\`: the dev server ${why}`,
          command: cmd,
          minutes: 30,
        };
      }
      const started = performance.now() - start;

      // the first request is when most dev servers compile the page
      const before = performance.now();
      let status = 0;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(PAGE_TIMEOUT), redirect: 'manual' });
        status = res.status;
        await res.arrayBuffer();
      } catch {}
      const page = performance.now() - before;
      for (const until = performance.now() + IDLE; performance.now() < until && !exited && !job.starved();) await sleep(500);
      if (job.starved()) return { ...STARVED, summary: `Dev server ${STARVED.summary}` };

      const peak = job.peak();
      const idle = job.current();
      const pageText = status ? `first page in ${took(page)}` : `first page didn't load in ${took(PAGE_TIMEOUT)}`;
      const mem = peak ? `, peak ${bytes(peak)} (${bytes(idle)} idle)` : '';
      const summary = `Dev server starts in ${took(started)}, ${pageText}${mem}`;
      const problems = [
        !status && 'the first page never loaded',
        status >= 500 && `the first page answers ${status}`,
        started > 30_000 && `it takes ${took(started)} to start`,
        page > 20_000 && status && `the first page takes ${took(page)}`,
        peak > 2e9 && `it uses ${bytes(peak)} of memory`,
      ].filter(Boolean);
      if (!problems.length) return { status: 'ok', summary };
      return {
        status: 'warn',
        summary,
        advice: `Dev server: ${problems.join(', ')}`,
        command: cmd,
        minutes: 60,
        score: status ? 0.7 : 0.3,
      };
    } finally {
      await job.stop();
    }
  },
};
