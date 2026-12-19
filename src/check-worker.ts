import { parentPort, workerData } from 'node:worker_threads';
import { createContext } from './context.js';
import { CHECKS, MACHINE_CHECKS, runCheck } from './doctor.js';

const { root, ids, quick, sequential } = workerData as { root: string; ids: string[]; quick?: boolean; sequential?: boolean };
const port = parentPort!;

// the parent watches this: when it stops, something here is stuck in synchronous code
setInterval(() => port.postMessage({ type: 'ping' }), 1000).unref();

const ctx = await createContext(root, { quick });
const checks = ids.map((id) => [...CHECKS, ...MACHINE_CHECKS].find((c) => c.id === id)!).filter(Boolean);
// lets the tests make a check hang the way a runaway regex does
const stall = process.env.DOCTOR_PROJECT_STALL;
for (const [i, c] of checks.entries()) {
  if (c.id === stall)
    checks[i] = {
      ...c,
      run: async () => {
        for (;;);
      },
    };
}
const one = async (c: (typeof checks)[number]) => {
  port.postMessage({ type: 'start', id: c.id });
  port.postMessage({ type: 'done', outcome: await runCheck(c, ctx) });
};
if (sequential) for (const c of checks) await one(c);
else await Promise.all(checks.map(one));
port.postMessage({ type: 'end' });
