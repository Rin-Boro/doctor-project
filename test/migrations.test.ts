import { afterAll, describe, expect, it } from 'vitest';
import { migrationFor } from '../src/checks/migrations.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

describe('major upgrade hints', () => {
  it('gives the guide and the codemod, or the releases page', () => {
    const root = fixture({
      '.eslintrc.json': '{}',
      'node_modules/left-pad/package.json': { name: 'left-pad', repository: { url: 'git+https://github.com/someone/left-pad.git' } },
    });
    expect(migrationFor(root, 'next', 15, 16).codemod).toBe('npx @next/codemod@latest upgrade latest');
    expect(migrationFor(root, 'express', 4, 5).guide).toBe('https://expressjs.com/en/guide/migrating-5.html');
    expect(migrationFor(root, 'eslint', 8, 9).codemod).toBe('npx @eslint/migrate-config .eslintrc.json');
    expect(migrationFor(root, 'left-pad', 1, 2)).toEqual({ guide: 'https://github.com/someone/left-pad/releases' });
    expect(migrationFor(root, '@types/node', 20, 24)).toEqual({});
    expect(migrationFor(fixture({}), 'eslint', 9, 10).codemod).toBeUndefined();
  });
});
