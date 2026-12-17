import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTime, testTime } from '../src/checks/measure.js';
import * as perf from '../src/checks/performance.js';
import { diagnose } from '../src/doctor.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

// random bytes don't compress, so gzipped size is close to the raw one
const noise = (kb: number) => randomBytes(kb * 1000);

const run = async (root: string, checks = [perf.heavyDeps, perf.devInDeps, perf.bundle, perf.bigFiles, perf.assets], measure = false) => {
  const report = await diagnose(root, { checks, measure });
  return Object.fromEntries(report.checks.map((c) => [c.id, c]));
};

describe('performance', () => {
  it('finds heavy dependencies, dev tools in dependencies, big files and assets', async () => {
    const root = fixture({
      'package.json': { name: 'app', private: true, dependencies: { moment: '2', lodash: '4', typescript: '5', '@types/node': '20' } },
      'src/index.ts':
        "import moment from 'moment';\nimport _ from 'lodash';\nimport debounce from 'lodash/debounce';\nexport const x = [moment, _, debounce];\n",
      'src/huge.ts': Array.from({ length: 1100 }, (_, i) => `export const v${i} = ${i};`).join('\n'),
      'src/content/lessons.ts': Array.from({ length: 1500 }, (_, i) => `export const l${i} = ${i};`).join('\n'),
      'public/hero.png': noise(400),
      'docs/screenshot.png': noise(900),
    });
    const r = await run(root);
    expect(r['heavy-deps'].summary).toBe('2 heavy dependencies: moment, lodash');
    expect(r['dev-in-deps'].summary).toBe('2 dev tools in dependencies: typescript, @types/node');
    expect(r['dev-in-deps'].command).toBe('npm i -D typescript @types/node');
    expect(r['big-files'].summary).toBe('1 file over 1000 lines, largest src/huge.ts (1100)');
    expect(r.assets.issues).toEqual([{ file: 'public/hero.png', message: '400 KB' }]);
    expect(r.bundle.status).toBe('skip');
  });

  it('measures what a vite build loads up front', async () => {
    const root = fixture({
      'package.json': { name: 'app' },
      'vite.config.ts': 'export default {}',
      'dist/index.html': '<script type="module" src="/assets/index-a1.js"></script><link rel="modulepreload" href="/assets/vendor-b2.js">',
      'dist/assets/index-a1.js': noise(200),
      'dist/assets/vendor-b2.js': noise(150),
      'dist/assets/lazy-c3.js': noise(500),
    });
    const r = await run(root, [perf.bundle]);
    expect(r.bundle.status).toBe('warn');
    expect(r.bundle.summary).toMatch(/^Initial JS 35\d KB gzipped$/);
    expect(r.bundle.issues?.[0].file).toBe('dist/assets/lazy-c3.js');
  });

  it('finds the heaviest route of a next build', async () => {
    const root = fixture({
      'package.json': { name: 'app' },
      'next.config.mjs': 'export default {}',
      '.next/BUILD_ID': 'x',
      '.next/build-manifest.json': { rootMainFiles: ['static/chunks/main.js'], pages: { '/_app': [] } },
      '.next/app-build-manifest.json': {
        pages: { '/page': ['static/chunks/app/page.js'], '/dashboard/page': ['static/chunks/app/dashboard.js'] },
      },
      '.next/static/chunks/main.js': noise(100),
      '.next/static/chunks/app/page.js': noise(10),
      '.next/static/chunks/app/dashboard.js': noise(600),
    });
    const r = await run(root, [perf.bundle]);
    expect(r.bundle.status).toBe('error');
    expect(r.bundle.summary).toMatch(/^Initial JS 70\d KB gzipped, heaviest route \/dashboard$/);
  });

  it('times the build and catches failing tests with --measure', async () => {
    const root = fixture({
      'package.json': {
        name: 'app',
        scripts: { build: 'node -e "setTimeout(() => {}, 1500)"', test: 'node -e "console.error(\'boom\'); process.exit(3)"' },
      },
    });
    const r = await run(root, [buildTime, testTime], true);
    expect(r['build-time'].status).toBe('ok');
    expect(r['build-time'].summary).toMatch(/^Build takes \ds/);
    expect(r['test-time'].status).toBe('error');
    expect(r['test-time'].summary).toBe('Tests fail (exit code 3)');
    expect(r['test-time'].issues?.map((i) => i.message)).toContain('boom');

    const skipped = await run(root, [buildTime]);
    expect(skipped['build-time']).toBeUndefined();
  }, 60_000);
});
