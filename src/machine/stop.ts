import { run } from '../exec.js';
import type { NodeApp } from './scan.js';
import { snapshot, treeOf } from './snapshot.js';

export interface StopResult {
  app: NodeApp;
  ok: boolean;
  error?: string;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function signal(pid: number, sig: NodeJS.Signals) {
  try {
    process.kill(pid, sig);
  } catch {}
}

async function waitGone(pids: number[], ms: number): Promise<number[]> {
  const until = Date.now() + ms;
  let left = pids.filter(alive);
  while (left.length && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100));
    left = left.filter(alive);
  }
  return left;
}

export async function stopApps(apps: NodeApp[]): Promise<StopResult[]> {
  // the list on screen may be minutes old by now; make sure each pid is still the same process
  const fresh = await snapshot();
  const results: StopResult[] = [];
  for (const app of apps) {
    if (app.protected) {
      results.push({ app, ok: false, error: 'protected' });
      continue;
    }
    const root = fresh.procs.get(app.pid);
    if (!root) {
      results.push({ app, ok: true });
      continue;
    }
    if (Math.abs(root.started - app.started) > 2000 || (root.cmd ?? root.name) !== app.cmd) {
      results.push({ app, ok: false, error: 'pid now belongs to another process' });
      continue;
    }
    const pids = treeOf(fresh, root).map((p) => p.pid);

    if (process.platform === 'win32') {
      await run('taskkill', ['/PID', String(app.pid), '/T', '/F'], { cwd: process.cwd(), timeout: 15_000 });
      for (const pid of pids) signal(pid, 'SIGKILL');
    } else {
      for (const pid of pids) signal(pid, 'SIGTERM');
      const stubborn = await waitGone(pids, 3000);
      for (const pid of stubborn) signal(pid, 'SIGKILL');
    }
    const left = await waitGone([app.pid], 3000);
    results.push(left.length ? { app, ok: false, error: 'still running (no permission?)' } : { app, ok: true });
  }
  return results;
}
