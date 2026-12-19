import { afterAll, describe, expect, it } from 'vitest';
import { diagnose } from '../src/doctor.js';
import { renderDiffHtml, renderHtml } from '../src/reporters/html.js';
import { categoryScores } from '../src/score.js';
import * as perf from '../src/checks/performance.js';
import * as repo from '../src/repo/checks.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const lines = (n: number) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join('\n');
const files = {
  'package.json': { name: 'app', private: true, dependencies: { '@types/node': '^22.0.0' } },
  'src/index.ts': 'export const x = 1;\n',
  'src/big.ts': lines(1100),
  'src/legacy/old.ts': lines(1200),
  'README.md': '# app\n',
};
const CHECKS = [perf.bigFiles, perf.devInDeps, repo.readme];

describe('config', () => {
  it('turns checks off and ignores files', async () => {
    const plain = await diagnose(fixture(files, { git: true }), { checks: CHECKS, machine: false });
    expect(plain.checks.find((c) => c.id === 'big-files')!.issues).toHaveLength(2);

    const root = fixture(
      {
        ...files,
        'doctor-project.config.json': {
          ignore: ['src/legacy'],
          checks: { 'dev-in-deps': 'off', 'big-files': { ignore: ['src/big.ts'] }, nope: 'off' },
        },
      },
      { git: true },
    );
    const report = await diagnose(root, { checks: CHECKS, machine: false });
    const byId = (id: string) => report.checks.find((c) => c.id === id)!;
    expect(byId('dev-in-deps').status).toBe('skip');
    expect(byId('big-files')).toMatchObject({ status: 'ok', issues: [] });
    expect(report.recommendations.map((r) => r.check)).not.toContain('dev-in-deps');
    expect(report.notes).toContain('Unknown checks in doctor-project.config.json: nope.');
    expect(report.score).toBeGreaterThan(plain.score);
  }, 60_000);

  it('reports a broken config instead of crashing', async () => {
    const report = await diagnose(fixture({ ...files, 'doctor-project.config.json': '{ nope' }), { checks: CHECKS, machine: false });
    expect(report.notes[0]).toMatch(/not valid JSON, so it was not used/);
  }, 60_000);
});

describe('html report', () => {
  it('links files, splits points by category and draws the trend', async () => {
    const report = await diagnose(fixture(files, { git: true }), { checks: CHECKS, machine: false });
    const cats = categoryScores('project', report.checks);
    expect(cats.map((c) => c.category)).toEqual(['performance']);
    expect(cats[0].max).toBeCloseTo(100);

    const history = [70, 75].map((score, i) => ({ date: `2026-12-0${i + 1}T10:00:00Z`, score, levels: {}, checks: {} }));
    const html = renderHtml(report, { history, generated: new Date('2026-12-10T10:00:00Z') });
    expect(html).toContain('<a class="file" data-path="src/big.ts">src/big.ts</a>');
    expect(html).toContain('<div class="cat"');
    expect(html).toContain('since 1 Dec, 3 runs');
    expect(html).toContain('id="search"');
  }, 60_000);

  it('renders a comparison', async () => {
    const after = await diagnose(fixture(files, { git: true }), { checks: CHECKS, machine: false });
    const html = renderDiffHtml({
      base: 'main',
      before: { ...after, score: after.score + 4 },
      after,
      delta: -4,
      worse: [],
      better: [],
      added: [{ check: 'big-files', file: 'src/big.ts', message: '1100 lines' }],
      fixed: [],
    });
    expect(html).toContain('▼ 4');
    expect(html).toContain('New issues');
    expect(html).toContain('data-path="src/big.ts"');
  }, 60_000);
});
