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
  const live: NodeApp[] = [];
  const pids = new Set<number>();
  for (const app of apps) {
    const root = fresh.procs.get(app.pid);
    if (app.protected) results.push({ app, ok: false, error: 'protected' });
    else if (!root) results.push({ app, ok: true });
    else if (Math.abs(root.started - app.started) > 2000 || (root.cmd ?? root.name) !== app.cmd) {
      results.push({ app, ok: false, error: 'pid now belongs to another process' });
    } else {
      live.push(app);
      for (const p of treeOf(fresh, root)) pids.add(p.pid);
    }
  }
  if (!live.length) return results;

  // all at once: a crashed dev server can leave a thousand workers, one taskkill each takes minutes
  if (process.platform === 'win32') {
    for (let i = 0; i < live.length; i += 50) {
      const args = live.slice(i, i + 50).flatMap((a) => ['/PID', String(a.pid)]);
      await run('taskkill', [...args, '/T', '/F'], { cwd: process.cwd(), timeout: 60_000 });
    }
    for (const pid of pids) signal(pid, 'SIGKILL');
  } else {
    for (const pid of pids) signal(pid, 'SIGTERM');
    const stubborn = await waitGone([...pids], 3000);
    for (const pid of stubborn) signal(pid, 'SIGKILL');
  }
  const left = new Set(
    await waitGone(
      live.map((a) => a.pid),
      3000,
    ),
  );
  for (const app of live) results.push(left.has(app.pid) ? { app, ok: false, error: 'still running (no permission?)' } : { app, ok: true });
  return results;
}
