import { afterAll, describe, expect, it } from 'vitest';
import { currentLts, endOfLife, majorOf, nodeVersion } from '../src/checks/node.js';
import { diagnose } from '../src/doctor.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

describe('node end of life', () => {
  it('follows the release schedule', () => {
    expect(endOfLife(18).toISOString().slice(0, 10)).toBe('2025-04-30');
    expect(endOfLife(20).toISOString().slice(0, 10)).toBe('2026-04-30');
    expect(endOfLife(23).toISOString().slice(0, 10)).toBe('2025-06-01');
    expect(endOfLife(24).toISOString().slice(0, 10)).toBe('2028-04-30');
    expect(currentLts(new Date('2026-09-01'))).toBe(24);
    expect(currentLts(new Date('2026-11-01'))).toBe(26);
  });

  it('reads versions the way people write them', () => {
    expect(majorOf('v20.11.0')).toBe(20);
    expect(majorOf('lts/iron')).toBe(20);
    expect(majorOf('18-alpine')).toBe(18);
    expect(majorOf("'22.x'")).toBe(22);
    expect(majorOf('lts/*')).toBeUndefined();
  });

  it('flags pinned versions past end of life, but not a library testing old ones', async () => {
    const root = fixture({
      'package.json': { name: 'app', engines: { node: '>=16' } },
      '.nvmrc': '16\n',
      Dockerfile: 'FROM node:18-alpine AS build\nFROM nginx\n',
      '.github/workflows/ci.yml': 'jobs:\n  t:\n    strategy:\n      matrix:\n        node-version: [16, 18, 24]\n',
    });
    const c = (await diagnose(root, { checks: [nodeVersion], machine: false })).checks[0];
    expect(c.status).toBe('warn');
    expect(c.issues!.map((i) => i.file)).toEqual(['.nvmrc', 'Dockerfile']);
  });
});
