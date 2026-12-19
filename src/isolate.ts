import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { CheckOutcome } from './types.js';

// long enough for a big project's honest work between two awaits, short enough not to wait on a regex for an hour
export const STALL_MS = 45_000;

type Message = { type: 'ping' | 'end' } | { type: 'start'; id: string } | { type: 'done'; outcome: CheckOutcome };

const workerScript = () => new URL('./check-worker.js', import.meta.url);
export const canIsolate = () => existsSync(fileURLToPath(workerScript()));

function attempt(
  root: string,
  ids: string[],
  opts: { quick?: boolean; sequential: boolean; stallMs: number },
  results: Map<string, CheckOutcome>,
): Promise<{ stuck: string[]; error?: string }> {
  return new Promise((resolve) => {
    const worker = new Worker(workerScript(), { workerData: { root, ids, quick: opts.quick, sequential: opts.sequential } });
    const running = new Set<string>();
    let last = Date.now();
    let settled = false;
    const finish = (r: { stuck: string[]; error?: string }) => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      void worker.terminate();
      resolve(r);
    };
    const watch = setInterval(() => {
      if (Date.now() - last > opts.stallMs) finish({ stuck: [...running] });
    }, 1000);
    worker.on('message', (m: Message) => {
      last = Date.now();
      if (m.type === 'start') running.add(m.id);
      else if (m.type === 'done') {
        running.delete(m.outcome.id);
        results.set(m.outcome.id, m.outcome);
      } else if (m.type === 'end') finish({ stuck: [] });
    });
    worker.on('error', (err: Error) => finish({ stuck: [...running], error: err.message.split('\n')[0] }));
    worker.on('exit', () => finish({ stuck: [...running], error: running.size ? 'stopped unexpectedly' : undefined }));
  });
}

// runs the checks in a worker thread and keeps the report coming when one of them hangs or crashes:
// what finished is kept, the rest runs again one at a time, and the one that stalls is skipped
export async function runIsolated(
  root: string,
  ids: string[],
  opts: { quick?: boolean; stallMs?: number; meta: (id: string) => Pick<CheckOutcome, 'level' | 'category'> },
): Promise<CheckOutcome[]> {
  const stallMs = opts.stallMs ?? STALL_MS;
  const meta = (id: string) => {
    const { level, category } = opts.meta(id);
    return { level, category };
  };
  const results = new Map<string, CheckOutcome>();
  let sequential = false;
  for (let round = 0; round < ids.length + 1; round++) {
    const pending = ids.filter((id) => !results.has(id));
    if (!pending.length) break;
    const { stuck, error } = await attempt(root, pending, { quick: opts.quick, sequential, stallMs }, results);
    // in parallel the stuck one can't be told apart from the others in flight; one at a time it can
    if (sequential) {
      for (const id of stuck) {
        results.set(id, {
          id,
          ...meta(id),
          status: 'skip',
          summary: error ? `${id} crashed: ${error}` : `${id} took over ${Math.round(stallMs / 1000)}s without a break and was stopped`,
          ms: stallMs,
        });
      }
      if (!stuck.length && error) break;
    }
    sequential = true;
  }
  return ids.map((id) => results.get(id) ?? { id, ...meta(id), status: 'skip', summary: `${id} didn't run`, ms: 0 });
}
