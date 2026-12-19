import { describe, expect, it } from 'vitest';
import { parseAdvisories, parseNpm, parseYarn } from '../src/checks/audit.js';

describe('audit output', () => {
  it('reads npm audit', () => {
    const out = JSON.stringify({
      vulnerabilities: {
        next: {
          severity: 'critical',
          isDirect: true,
          via: [{ title: 'Next.js has a Denial of Service', url: 'https://github.com/advisories/1' }],
          fixAvailable: { name: 'next', version: '16.5.3', isSemVerMajor: false },
        },
        'next-auth': { severity: 'high', isDirect: true, via: ['next'], fixAvailable: true },
      },
    });
    const v = parseNpm(out)!;
    expect(v[0]).toMatchObject({ name: 'next', severity: 'critical', direct: true, major: false });
    expect(v[1].title).toBe('through next');
    expect(parseNpm('npm ERR! network')).toBeNull();
    // a config that logs on load, braces and all
    expect(parseNpm(`[dotenv] tip: suppress all logs with { quiet: true }\n${out}`)).toHaveLength(2);
  });

  it('reads pnpm advisories and keeps the worst per package', () => {
    const out = JSON.stringify({
      advisories: {
        1: { module_name: 'tar', severity: 'moderate', title: 'a' },
        2: { module_name: 'tar', severity: 'critical', title: 'b' },
      },
    });
    expect(parseAdvisories(out, new Set(['tar']))).toEqual([
      expect.objectContaining({ name: 'tar', severity: 'critical', title: 'b', direct: true }),
    ]);
  });

  it('reads yarn 1 and yarn berry ndjson', () => {
    const classic = [
      { type: 'auditAdvisory', data: { resolution: { dev: true }, advisory: { module_name: 'semver', severity: 'high', title: 'ReDoS' } } },
      { type: 'auditSummary', data: {} },
    ]
      .map((l) => JSON.stringify(l))
      .join('\n');
    expect(parseYarn(classic, new Set())).toEqual([expect.objectContaining({ name: 'semver', severity: 'high', prod: false })]);

    const berry = JSON.stringify({ value: 'axios', children: { Severity: 'moderate', Issue: 'SSRF', URL: 'u' } });
    expect(parseYarn(berry, new Set(['axios']))).toEqual([
      expect.objectContaining({ name: 'axios', severity: 'moderate', title: 'SSRF', direct: true }),
    ]);
  });
});
