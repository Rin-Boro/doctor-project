import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { deprecatedDeps, pickVersion } from '../src/checks/deprecated.js';
import { diagnose } from '../src/doctor.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);
afterEach(() => vi.unstubAllGlobals());

const REGISTRY: Record<string, object> = {
  request: {
    'dist-tags': { latest: '2.88.2' },
    versions: { '2.88.0': { deprecated: 'request has been deprecated' }, '2.88.2': { deprecated: 'request has been deprecated' } },
  },
  next: {
    'dist-tags': { latest: '16.5.3' },
    versions: { '15.1.7': { deprecated: 'This version has a security vulnerability' }, '15.5.31': {}, '16.5.3': {}, '16.6.0-canary.1': {} },
  },
  react: { 'dist-tags': { latest: '19.2.0' }, versions: { '19.2.0': {} } },
};

describe('deprecated dependencies', () => {
  it('picks the version a range would install', () => {
    const versions = ['1.2.0', '1.4.1', '1.4.3', '2.0.0', '2.1.0-beta.1'];
    expect(pickVersion('^1.2.0', versions)).toBe('1.4.3');
    expect(pickVersion('~1.4.0', versions)).toBe('1.4.3');
    expect(pickVersion('1.4.1', versions)).toBe('1.4.1');
    expect(pickVersion('latest', versions)).toBeUndefined();
  });

  it('tells dead packages from deprecated versions and finds pointless @types', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const doc = REGISTRY[decodeURIComponent(url.split('/').pop()!)];
      return { ok: Boolean(doc), json: async () => doc };
    });
    const root = fixture({
      'package.json': {
        name: 'app',
        dependencies: { request: '^2.88.0', next: '15.1.7', react: '^19.2.0', axios: '^1.7.0' },
        devDependencies: { '@types/axios': '^0.14.0' },
      },
      'node_modules/axios/package.json': { name: 'axios', version: '1.7.0', types: 'index.d.ts' },
    });
    const c = (await diagnose(root, { checks: [deprecatedDeps], machine: false })).checks[0];
    expect(c.status).toBe('warn');
    expect(c.issues!.map((i) => i.message)).toEqual([
      '@types/axios is not needed: axios ships its own types',
      'request is deprecated: request has been deprecated; people move to fetch (built into Node 18+), undici or ky',
      'next@15.1.7 is deprecated, 15.5.31 is fine: This version has a security vulnerability',
    ]);
    expect(c.command).toBeUndefined();
  });
});
