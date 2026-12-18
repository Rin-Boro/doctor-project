import { afterAll, describe, expect, it } from 'vitest';
import * as quality from '../src/checks/quality.js';
import * as security from '../src/checks/security.js';
import * as structure from '../src/checks/structure.js';
import { createContext } from '../src/context.js';
import { diagnose } from '../src/doctor.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const run = async (root: string, ...checks: (typeof quality.lint)[]) => (await diagnose(root, { checks, machine: false })).checks;

// cases that used to be reported wrongly on real projects
describe('false positives', () => {
  it('reads a library: test/ folder, devDependency servers, entry exports, no lockfile on purpose', async () => {
    const root = fixture(
      {
        'package.json': {
          name: 'lib',
          type: 'module',
          exports: { types: './dist/index.d.ts', default: './dist/index.js' },
          devDependencies: { express: '^5.0.0', xo: '^1.0.0' },
        },
        '.npmrc': 'package-lock=false\n',
        'src/index.ts': "export { request } from './core.js';\nexport type { Options } from './types.js';\n",
        'src/core.ts': "import type { Options } from './types.js';\nexport const request = (o: Options) => o;\n",
        'src/types.ts': 'export type Options = { url: string };\n',
        'test/server.ts': 'export const url = process.env.TEST_URL;\n',
      },
      { git: true, installed: true },
    );
    const ctx = await createContext(root);
    expect(ctx.frameworks).toEqual([]);
    const checks = await run(root, quality.lint, quality.formatter, security.envValidation, security.lockfile, structure.deadCode);
    const byId = (id: string) => checks.find((c) => c.id === id)!;
    expect(byId('lint').summary).toBe('xo configured');
    expect(byId('formatter').summary).toBe('Formatting enforced by xo');
    expect(byId('env-validation').status).toBe('skip');
    expect(byId('lockfile').issues ?? []).not.toContainEqual({ message: 'No lockfile' });
    expect(byId('dead-code').issues ?? []).toEqual([]);
  }, 60_000);

  it('does not ask to validate env vars that have a default', async () => {
    const root = fixture({
      'package.json': { name: 'a', dependencies: { next: '15' } },
      'src/a.ts': "export const port = process.env.API_PORT ?? '3000';\nexport const dir = process.env.XDG_CACHE_HOME;\n",
    });
    const [env] = await run(root, security.envValidation);
    expect(env.status).toBe('skip');
  });

  it('does not call a pnpm settings file a monorepo', async () => {
    const ctx = await createContext(
      fixture({ 'package.json': { name: 'a' }, 'pnpm-workspace.yaml': 'packages: []\nonlyBuiltDependencies:\n  - esbuild\n' }),
    );
    expect(ctx.monorepo).toBe(false);
    const mono = await createContext(fixture({ 'package.json': { name: 'a' }, 'pnpm-workspace.yaml': 'packages:\n  - apps/*\n' }));
    expect(mono.monorepo).toBe(true);
  });

  it('skips strict mode when the extended tsconfig is not installed', async () => {
    const root = fixture({
      'package.json': { name: 'a', devDependencies: { typescript: '^5.0.0' } },
      'tsconfig.json': '{ "extends": "@acme/tsconfig/base.json" }',
      'src/a.ts': 'export const a = 1;\n',
    });
    const [ts] = await run(root, quality.typescript);
    expect(ts.status).toBe('skip');
    expect(ts.summary).toMatch(/extends @acme\/tsconfig\/base\.json/);
  });

  it('skips knip checks until dependencies are installed', async () => {
    const root = fixture({ 'package.json': { name: 'a', dependencies: { moment: '2' } }, 'src/a.ts': 'export const a = 1;\n' });
    const checks = await run(root, structure.deadCode);
    expect(checks[0].status).toBe('skip');
  });
});
