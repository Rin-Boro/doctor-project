import { describe, expect, it } from 'vitest';
import { parseNpm, parseYarn, type Vulnerability } from '../src/checks/audit.js';
import { bumpSpec, dropFromYarnLock, fixedVersion, planVulnFixes, rewriteSpecs } from '../src/fix/vulns.js';
import { compare, sameLine, satisfies } from '../src/semver.js';

describe('semver for advisories', () => {
  it('reads the ranges advisories use', () => {
    expect(satisfies('1.2.0', '<=0.2.3 || 1.0.0 - 1.2.5')).toBe(true);
    expect(satisfies('1.2.6', '<=0.2.3 || 1.0.0 - 1.2.5')).toBe(false);
    expect(satisfies('2.0.4', '>=2.0.0 <2.0.5')).toBe(true);
    expect(satisfies('2.0.5', '>= 2.0.0, < 2.0.5')).toBe(false);
    expect(satisfies('3.9.0', '*')).toBe(true);
    expect(satisfies('1.4.2', '1.4.x')).toBe(true);
    expect(satisfies('1.5.0', '1.4')).toBe(false);
  });

  it('orders prereleases before the release', () => {
    expect(['1.0.0', '1.0.0-rc.2', '1.0.0-rc.10', '0.9.9'].sort(compare)).toEqual(['0.9.9', '1.0.0-rc.2', '1.0.0-rc.10', '1.0.0']);
  });

  it('treats a new minor before 1.0 as breaking', () => {
    expect(sameLine('5.4.1', '5.9.0')).toBe(true);
    expect(sameLine('0.5.1', '0.5.6')).toBe(true);
    expect(sameLine('0.5.1', '0.6.0')).toBe(false);
  });
});

describe('fixing vulnerable packages', () => {
  const published = ['5.4.1', '5.4.20', '5.4.21', '5.4.22', '6.0.0-beta.1', '6.0.0', '6.3.6'];

  it('picks the first fixed release on the same line', () => {
    expect(fixedVersion('5.4.1', '<5.4.21 || >=6.0.0 <6.3.6', published)).toBe('5.4.21');
    expect(fixedVersion('6.0.0', '<5.4.21 || >=6.0.0 <6.3.6', published)).toBe('6.3.6');
    expect(fixedVersion('5.4.1', '<6.3.6', published)).toBeUndefined();
  });

  it('moves a spec and keeps its prefix', () => {
    expect(bumpSpec('^5.4.1', '5.4.21')).toBe('^5.4.21');
    expect(bumpSpec('~5.4', '5.4.21')).toBe('~5.4.21');
    expect(bumpSpec('1.2.0', '1.2.6')).toBe('1.2.6');
    expect(bumpSpec('^5.4.22', '5.4.21')).toBeUndefined();
    expect(bumpSpec('workspace:*', '5.4.21')).toBeUndefined();
    expect(bumpSpec('github:me/vite', '5.4.21')).toBeUndefined();
  });

  it('splits package.json bumps, lockfile refreshes and what needs a major', () => {
    const vulns: Vulnerability[] = [
      {
        name: 'vite',
        severity: 'critical',
        title: '',
        prod: true,
        direct: true,
        range: '<5.4.21 || >=6.0.0 <6.3.6',
        installed: ['5.4.1', '6.0.0'],
      },
      { name: 'cross-spawn', severity: 'high', title: '', prod: true, direct: false, range: '<7.0.5', installed: ['7.0.3'] },
      { name: 'vitest', severity: 'high', title: '', prod: false, direct: true, range: '>=2.1.0 <4.1.11', installed: ['3.2.7'] },
    ];
    const plan = planVulnFixes(
      vulns,
      { vite: '^5.4.1', vitest: '^3.2.0' },
      { vite: published, 'cross-spawn': ['7.0.3', '7.0.5', '7.0.6'], vitest: ['3.2.7', '4.1.11'] },
    );
    expect(plan.direct).toEqual([{ name: 'vite', from: '5.4.1', to: '5.4.21', severity: 'critical', spec: '^5.4.1', next: '^5.4.21' }]);
    // the 6.x copy comes from something else that depends on vite
    expect(plan.nested.map((b) => `${b.name} ${b.from} → ${b.to}`)).toEqual(['vite 6.0.0 → 6.3.6', 'cross-spawn 7.0.3 → 7.0.5']);
    expect(plan.stuck).toEqual([{ name: 'vitest', version: '3.2.7' }]);
  });

  it('does not call a copy stuck when its parent is being updated', () => {
    const vulns: Vulnerability[] = [
      {
        name: 'minimist',
        severity: 'critical',
        title: '',
        prod: true,
        direct: false,
        range: '<=0.2.3',
        installed: ['0.0.8'],
        fixedBy: 'mkdirp',
      },
      { name: 'mkdirp', severity: 'critical', title: '', prod: true, direct: true, range: '0.4.1 - 0.5.1', installed: ['0.5.1'] },
    ];
    const plan = planVulnFixes(vulns, { mkdirp: '0.5.1' }, { minimist: ['0.0.8', '1.2.8'], mkdirp: ['0.5.1', '0.5.2'] });
    expect(plan.direct.map((d) => d.next)).toEqual(['0.5.2']);
    expect(plan.stuck).toEqual([]);
  });

  it('edits package.json in place', () => {
    const text = '{\n\t"dependencies": {\n\t\t"vite": "^5.4.1",\n\t\t"@scope/x": "1.0.0"\n\t},\n\t"overrides": {}\n}\n';
    expect(
      rewriteSpecs(text, [
        { name: 'vite', spec: '^5.4.1', next: '^5.4.21' },
        { name: '@scope/x', spec: '1.0.0', next: '1.0.3' },
      ]),
    ).toBe('{\n\t"dependencies": {\n\t\t"vite": "^5.4.21",\n\t\t"@scope/x": "1.0.3"\n\t},\n\t"overrides": {}\n}\n');
  });

  it('drops only the named packages from yarn.lock', () => {
    const lock = [
      '# yarn lockfile v1',
      '',
      '',
      '"@scope/a@^1.0.0":',
      '  version "1.0.0"',
      '',
      'cross-spawn@^7.0.0, cross-spawn@^7.0.3:',
      '  version "7.0.3"',
      '  dependencies:',
      '    which "^2.0.1"',
      '',
      '"cross-spawn-async@^2.0.0":',
      '  version "2.2.5"',
      '',
    ].join('\n');
    const out = dropFromYarnLock(lock, new Set(['cross-spawn', '@scope/a']));
    expect(out).toContain('cross-spawn-async@^2.0.0');
    expect(out).not.toContain('version "7.0.3"');
    expect(out).not.toContain('@scope/a@');
    expect(out.startsWith('# yarn lockfile v1')).toBe(true);
  });

  it('reads installed versions and ranges from the audits', () => {
    const npm = JSON.stringify({
      vulnerabilities: {
        minimist: {
          severity: 'critical',
          isDirect: false,
          via: [{ title: 'Prototype Pollution', url: 'u' }],
          range: '<=0.2.3 || 1.0.0 - 1.2.5',
          nodes: ['node_modules/mkdirp/node_modules/minimist'],
          fixAvailable: { name: 'mkdirp', version: '0.5.6', isSemVerMajor: false },
        },
      },
    });
    const lock = { packages: { 'node_modules/mkdirp/node_modules/minimist': { version: '0.0.8' } } };
    expect(parseNpm(npm, lock)![0]).toMatchObject({ range: '<=0.2.3 || 1.0.0 - 1.2.5', installed: ['0.0.8'], fixedBy: 'mkdirp' });

    const row = (range: string, version: string) =>
      JSON.stringify({
        type: 'auditAdvisory',
        data: {
          resolution: { dev: false },
          advisory: { module_name: 'semver', severity: 'moderate', title: 't', vulnerable_versions: range, findings: [{ version }] },
        },
      });
    const [semver] = parseYarn(`${row('<5.7.2', '5.7.1')}\n${row('>=7.0.0 <7.5.2', '7.5.1')}`, new Set())!;
    expect(semver.range).toBe('<5.7.2 || >=7.0.0 <7.5.2');
    expect(semver.installed).toEqual(['5.7.1', '7.5.1']);
  });
});
