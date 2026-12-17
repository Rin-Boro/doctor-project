import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import type { Context } from '../context.js';
import { snapshot, treeOf } from '../machine/snapshot.js';
import type { Check, Result } from '../types.js';
import { bytes } from '../util.js';

interface Measured {
  code: number;
  ms: number;
  // bytes, 0 if it finished before the first sample
  peak: number;
  tail: string[];
  timedOut: boolean;
}

const TIMEOUT = 15 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function killTree(pid: number) {
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-pid, 'SIGKILL');
  } catch {}
}

async function measure(cmd: string, cwd: string): Promise<Measured> {
  const start = performance.now();
  const child = spawn(cmd, {
    cwd,
    shell: true,
    windowsHide: true,
    // own process group on unix, so a timeout can take down everything the script started
    detached: process.platform !== 'win32',
    // CI makes watch-by-default runners (vitest, jest --watch) run once and exit
    env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' },
  });
  let out = '';
  const keep = (d: Buffer) => (out = (out + d.toString()).slice(-16_000));
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);

  let peak = 0;
  let done = false;
  const sampling = (async () => {
    while (!done) {
      try {
        const snap = await snapshot({ light: true });
        const root = child.pid ? snap.procs.get(child.pid) : undefined;
        if (root)
          peak = Math.max(
            peak,
            treeOf(snap, root).reduce((s, p) => s + p.rss, 0),
          );
      } catch {}
      if (!done) await sleep(1000);
    }
  })();

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (child.pid) killTree(child.pid);
  }, TIMEOUT);
  const code = await new Promise<number>((resolve) => {
    child.on('error', () => resolve(-1));
    child.on('close', (c) => resolve(c ?? -1));
  });
  const ms = performance.now() - start;
  done = true;
  clearTimeout(timer);
  await sampling;
  const tail = out
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(-12);
  return { code, ms, peak, tail, timedOut };
}

function took(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const CI_RAM = 7e9;

function judge(what: string, cmd: string, m: Measured, slowAfter: number): Result {
  // "Build fails", "Tests fail"
  const s = what === 'Tests' ? '' : 's';
  if (m.timedOut)
    return {
      status: 'error',
      summary: `${what} didn't finish in ${took(TIMEOUT)}`,
      advice: `Find out why \`${cmd}\` hangs`,
      command: cmd,
      minutes: 60,
    };
  if (m.code !== 0) {
    return {
      status: 'error',
      summary: `${what} fail${s} (exit code ${m.code})`,
      issues: m.tail.map((message) => ({ message })),
      advice: `Fix \`${cmd}\`, it exits with code ${m.code}`,
      command: cmd,
      minutes: 30,
    };
  }
  const peak = m.peak ? `, peaks at ${bytes(m.peak)}` : '';
  const summary = `${what} take${s} ${took(m.ms)}${peak}`;
  if (m.peak > CI_RAM * 0.6) {
    return {
      status: 'warn',
      summary: `${summary}, close to the 7 GB of a CI runner`,
      advice: `${what} use${s} ${bytes(m.peak)} of memory and may run out of it on CI`,
      minutes: 60,
    };
  }
  if (m.ms > slowAfter)
    return { status: 'warn', summary, advice: `${what} take${s} ${took(m.ms)}, worth profiling`, minutes: 60, score: 0.7 };
  return { status: 'ok', summary };
}

const scriptCmd = (ctx: Context, name: string) => (ctx.pm === 'npm' && name === 'test' ? 'npm test' : `${ctx.pm} run ${name}`);

export const buildTime: Check = {
  id: 'build-time',
  level: 'project',
  category: 'performance',
  measure: true,
  async run(ctx) {
    if (!ctx.pkg?.scripts?.build) return { status: 'skip', summary: 'No build script to measure' };
    const cmd = scriptCmd(ctx, 'build');
    return judge('Build', cmd, await measure(cmd, ctx.root), 3 * 60_000);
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
    const cmd = scriptCmd(ctx, 'test');
    return judge('Tests', cmd, await measure(cmd, ctx.root), 2 * 60_000);
  },
};
