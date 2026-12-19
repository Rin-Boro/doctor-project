import { describe, expect, it } from 'vitest';
import { compare, makeBaseline } from '../src/baseline.js';
import type { Report } from '../src/doctor.js';
import type { CheckOutcome } from '../src/types.js';

const report = (checks: Partial<CheckOutcome>[]): Report => ({
  name: 'app',
  root: '.',
  stack: [],
  notes: [],
  score: 80,
  levels: {},
  recommendations: [],
  minutes: 0,
  ms: 0,
  checks: checks.map((c) => ({ level: 'project', category: 'quality', status: 'warn', summary: '', ms: 0, id: 'x', ...c }) as CheckOutcome),
});

describe('baseline', () => {
  it('knows old problems after the lines moved and counts changed, and finds new and fixed ones', () => {
    const before = report([
      { id: 'formatter', summary: 'No code formatter' },
      {
        id: 'leftovers',
        summary: '2 leftovers',
        issues: [
          { file: 'src/a.ts:10', message: 'debugger statement' },
          { file: 'src/b.ts:4', message: 'debugger statement' },
        ],
      },
      { id: 'assets', summary: '1 heavy asset', issues: [{ file: 'public/hero.png', message: '412 KB' }] },
      { id: 'processes', level: 'machine', summary: '3 abandoned processes', issues: [{ message: 'vite' }] },
    ]);
    const after = report([
      { id: 'formatter', summary: 'No code formatter' },
      {
        id: 'leftovers',
        summary: '2 leftovers',
        issues: [
          { file: 'src/a.ts:25', message: 'debugger statement' },
          { file: 'src/a.ts:40', message: 'debugger statement' },
        ],
      },
      { id: 'assets', summary: '1 heavy asset', issues: [{ file: 'public/hero.png', message: '530 KB' }] },
      { id: 'processes', level: 'machine', summary: '5 abandoned processes', issues: [{ message: 'next' }] },
    ]);
    const c = compare(after, makeBaseline(before));
    expect(c.added).toEqual([
      { check: 'leftovers', summary: '2 leftovers', issue: { file: 'src/a.ts:40', message: 'debugger statement' } },
    ]);
    expect(c.fixed).toBe(1);
    expect(c.known).toBe(3);
  });
});
