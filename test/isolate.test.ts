import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cleanup, fixture } from './helpers.js';
import { afterAll } from 'vitest';

afterAll(cleanup);

// the worker only exists compiled; CI builds before testing
const built = existsSync(new URL('../dist/isolate.js', import.meta.url));

describe('a check that hangs', () => {
  it.runIf(built)(
    'is stopped and skipped, and the others still report',
    async () => {
      const { runIsolated } = await import('../dist/isolate.js' as string);
      const root = fixture({ 'package.json': { name: 'app' }, 'src/a.ts': 'export const a = 1;\n' });
      process.env.DOCTOR_PROJECT_STALL = 'big-files';
      try {
        const start = Date.now();
        const out = await runIsolated(root, ['formatter', 'big-files', 'lint'], {
          stallMs: 3000,
          meta: () => ({ level: 'project', category: 'quality' }),
        });
        expect(out.map((o: { id: string; status: string }) => [o.id, o.status])).toEqual([
          ['formatter', 'warn'],
          ['big-files', 'skip'],
          ['lint', 'error'],
        ]);
        expect(out[1].summary).toBe('big-files took over 3s without a break and was stopped');
        expect(Date.now() - start).toBeLessThan(20_000);
      } finally {
        delete process.env.DOCTOR_PROJECT_STALL;
      }
    },
    40_000,
  );
});
