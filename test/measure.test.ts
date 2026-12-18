import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildTime, devServer, testTime } from '../src/checks/measure.js';
import { diagnose } from '../src/doctor.js';
import type { Load } from '../src/machine/load.js';
import type { Check } from '../src/types.js';
import { cleanup, fixture } from './helpers.js';

// the test run itself keeps the CPU busy, so the machine is calm unless a test says otherwise
const load = vi.hoisted(() => ({ value: { free: 8e9, total: 16e9, cpu: 10 } as Load }));
vi.mock('../src/machine/load.js', async (original) => ({
  ...(await original<typeof import('../src/machine/load.js')>()),
  systemLoad: async () => load.value,
}));

afterAll(cleanup);

const run = async (root: string, checks: Check[], measure = true) => {
  const report = await diagnose(root, { checks, measure });
  return Object.fromEntries(report.checks.map((c) => [c.id, c]));
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('--measure', () => {
  it('times the build and catches failing tests', async () => {
    const root = fixture({
      'package.json': {
        name: 'app',
        scripts: { build: 'node -e "setTimeout(() => {}, 1500)"', test: 'node -e "console.error(\'boom\'); process.exit(3)"' },
      },
    });
    const r = await run(root, [buildTime, testTime]);
    expect(r['build-time'].status).toBe('ok');
    expect(r['build-time'].summary).toMatch(/^Build takes \ds/);
    expect(r['test-time'].status).toBe('error');
    expect(r['test-time'].summary).toBe('Tests fail (exit code 3)');
    expect(r['test-time'].issues?.map((i) => i.message)).toContain('boom');

    const skipped = await run(root, [buildTime], false);
    expect(skipped['build-time']).toBeUndefined();
  }, 60_000);

  it('starts the dev server, loads a page and stops everything after', async () => {
    const server = [
      "const fs = require('fs');",
      "fs.writeFileSync('pid', String(process.pid));",
      'const port = Number(process.env.PORT);',
      "require('http').createServer((req, res) => res.end('ok')).listen(port, () => setTimeout(() => console.log(`ready on http://localhost:${port}`), 500));",
    ].join('\n');
    const root = fixture({ 'package.json': { name: 'app', scripts: { dev: 'node server.js' } }, 'server.js': server });

    const r = await run(root, [devServer]);
    expect(r['dev-server'].status).toBe('ok');
    expect(r['dev-server'].summary).toMatch(/^Dev server starts in \ds, first page in \ds/);

    const pidFile = join(root, 'pid');
    expect(existsSync(pidFile)).toBe(true);
    expect(alive(Number(readFileSync(pidFile, 'utf8')))).toBe(false);
  }, 60_000);

  it('reports a dev server that crashes', async () => {
    const root = fixture({
      'package.json': { name: 'app', scripts: { dev: 'node -e "console.error(\'port in use\'); process.exit(1)"' } },
    });
    const r = await run(root, [devServer]);
    expect(r['dev-server'].status).toBe('error');
    expect(r['dev-server'].summary).toBe('Dev server exits (code 1)');
  }, 60_000);

  it("doesn't measure on a busy machine", async () => {
    load.value = { free: 1.2e9, total: 16e9, cpu: 95 };
    const root = fixture({ 'package.json': { name: 'app', scripts: { build: 'node -e ""', dev: 'node -e ""' } } });
    const r = await run(root, [buildTime, devServer]);
    expect(r['build-time'].status).toBe('skip');
    expect(r['build-time'].summary).toBe('Not measured: machine is busy (1.2 GB free, CPU 95%), try again later');
    expect(r['dev-server'].status).toBe('skip');
  });
});
