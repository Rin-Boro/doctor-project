import { afterAll, describe, expect, it } from 'vitest';
import { diagnose } from '../src/doctor.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const byId = (report: Awaited<ReturnType<typeof diagnose>>, id: string) => report.checks.find((c) => c.id === id)!;

describe('broken project', () => {
  const root = fixture(
    {
      'package.json': { name: 'broken', scripts: { start: 'node dist/index.js' }, dependencies: { moment: '^2.30.0' } },
      'tsconfig.json': '{\n  // loose on purpose\n  "compilerOptions": { "strict": false, },\n}\n',
      'src/index.ts': "import { a } from './a';\nconsole.log(a(), process.env.DATABASE_URL);\n",
      'src/a.ts': "import { b } from './b';\nexport const a = () => b() + 1;\nexport const fromA = 1;\n",
      'src/b.ts': "import { fromA } from './a';\nexport const b = () => fromA;\n",
      'src/aws.ts': "export const key = 'AKIAQWERTYUIOPASDFGH';\n",
      '.env': 'DATABASE_URL=postgres://localhost/db\n',
      '.gitignore': 'node_modules\n',
      'package-lock.json': '{}',
      'yarn.lock': '',
    },
    { git: true, force: ['.env'], installed: true },
  );

  it('finds the expected problems', async () => {
    const report = await diagnose(root, { quick: true, machine: false });

    expect(byId(report, 'circular').status).toBe('error');
    expect(byId(report, 'circular').issues?.[0].message).toMatch(/src\/a\.ts → src\/b\.ts → src\/a\.ts/);
    expect(byId(report, 'deps-unused').summary).toBe('1 unused dependency');
    expect(byId(report, 'deps-unused').command).toBe('npm uninstall moment');
    expect(byId(report, 'typescript').summary).toBe('TypeScript strict mode is off');
    expect(byId(report, 'lint').status).toBe('error');
    expect(byId(report, 'tests').summary).toBe('No tests configured');
    expect(byId(report, 'env-validation').status).toBe('error');
    expect(byId(report, 'secrets').issues?.[0]).toMatchObject({ file: 'src/aws.ts:1' });
    expect(byId(report, 'secrets').issues?.[0].message).not.toContain('QWERTYUIOPASDFGH');
    expect(byId(report, 'lockfile').status).toBe('error');
    expect(byId(report, 'committed-env').command).toBe('git rm --cached .env');
    expect(byId(report, 'gitignore').summary).toBe('.gitignore misses .env');

    expect(report.score).toBeLessThan(55);
    expect(report.recommendations[0].severity).toBe('error');
  }, 60_000);

  it('renders without crashing', async () => {
    const report = await diagnose(root, { quick: true, machine: false });
    const text = renderTerminal(report, { verbose: true });
    expect(text).toContain('Recommendations');
    expect(text).toContain('Estimated cleanup');
  }, 60_000);
});

describe('healthy project', () => {
  const root = fixture(
    {
      'package.json': {
        name: 'healthy',
        type: 'module',
        scripts: { test: 'vitest run', lint: 'eslint .' },
        devDependencies: { typescript: '^5.0.0', vitest: '^3.0.0', eslint: '^9.0.0', prettier: '^3.0.0' },
        engines: { node: '>=20' },
      },
      'package-lock.json': '{}',
      'node_modules/.keep': '',
      'tsconfig.json': { compilerOptions: { strict: true, module: 'NodeNext' } },
      'eslint.config.js': 'export default [];\n',
      'src/index.ts': "import { sum } from './sum.js';\nconsole.log(sum(1, 2));\n",
      'src/sum.ts': 'export const sum = (a: number, b: number) => a + b;\n',
      'src/sum.test.ts':
        "import { expect, it } from 'vitest';\nimport { sum } from './sum.js';\nit('adds', () => expect(sum(1, 2)).toBe(3));\n",
      'README.md': '# healthy\n\nAdds numbers.\n\n## Usage\n\nnpm start\n',
      LICENSE: 'MIT',
      '.gitignore': 'node_modules\n.env\n',
      '.github/workflows/ci.yml': 'on: push\n',
    },
    { git: true },
  );

  it('scores high', async () => {
    const report = await diagnose(root, { quick: true, machine: false });
    const errors = report.checks.filter((c) => c.status === 'error');
    expect(errors).toEqual([]);
    expect(byId(report, 'circular').status).toBe('ok');
    expect(byId(report, 'typescript').status).toBe('ok');
    expect(byId(report, 'tests').status).toBe('ok');
    expect(report.levels.repo).toBe(100);
    expect(report.score).toBeGreaterThanOrEqual(90);
  }, 60_000);
});

describe('not a git repo', () => {
  it('skips repo checks but asks for git init', async () => {
    const root = fixture({ 'package.json': { name: 'bare' }, 'index.js': 'console.log(1)\n' });
    const report = await diagnose(root, { quick: true, machine: false });
    expect(byId(report, 'git').command).toBe('git init');
    expect(byId(report, 'gitignore').status).toBe('skip');
  }, 60_000);
});

describe('findings by code patterns', () => {
  it('are marked as such, down to the recommendation', async () => {
    const root = fixture({ 'package.json': { name: 'a' } });
    const guess = {
      id: 'guess',
      level: 'project' as const,
      category: 'performance' as const,
      heuristic: true,
      run: async () => ({ status: 'warn' as const, summary: '2 maybe slow things', advice: 'Look at them' }),
    };
    const report = await diagnose(root, { checks: [guess], machine: false });
    expect(report.checks[0].heuristic).toBe(true);
    expect(report.recommendations[0]).toMatchObject({ check: 'guess', heuristic: true });
    // eslint-disable-next-line no-control-regex
    const text = renderTerminal(report, {}).replace(/\x1b\[[0-9;]*m/g, '');
    expect(text).toContain('2 maybe slow things ≈');
    expect(text).toContain('found by code patterns');
  });
});
