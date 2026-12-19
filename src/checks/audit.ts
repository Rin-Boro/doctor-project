import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { allDeps, installed, once, type Context } from '../context.js';
import { run } from '../exec.js';
import type { Check, Issue, Status } from '../types.js';
import { list, plural } from '../util.js';

export type Severity = 'critical' | 'high' | 'moderate' | 'low' | 'info';
const ORDER: Severity[] = ['critical', 'high', 'moderate', 'low', 'info'];

export interface Vulnerability {
  name: string;
  severity: Severity;
  title: string;
  url?: string;
  // reachable from dependencies, not only devDependencies
  prod: boolean;
  direct: boolean;
  // the fix needs a major upgrade of something you depend on
  major?: boolean;
  // the versions the advisories cover, and the ones in the lockfile
  range?: string;
  installed?: string[];
  // npm knows which package of yours to update to get rid of it
  fixedBy?: string;
}

// several advisories on one package: any of their ranges makes a version vulnerable
function merge(prev: Vulnerability, v: Vulnerability) {
  prev.severity = worse(prev.severity, v.severity);
  prev.prod ||= v.prod;
  if (v.range && !prev.range?.split(' || ').includes(v.range)) prev.range = prev.range ? `${prev.range} || ${v.range}` : v.range;
  prev.installed = [...new Set([...(prev.installed ?? []), ...(v.installed ?? [])])];
}

const versionsIn = (findings: unknown): string[] =>
  Array.isArray(findings) ? [...new Set(findings.map((f) => f?.version).filter((x): x is string => typeof x === 'string'))] : [];

const sev = (s: unknown): Severity => {
  const v = String(s ?? '').toLowerCase();
  return (ORDER as string[]).includes(v) ? (v as Severity) : 'moderate';
};
const worse = (a: Severity, b: Severity) => (ORDER.indexOf(a) <= ORDER.indexOf(b) ? a : b);

const lines = (text: string) =>
  text
    .split('\n')
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

function json(text: string): any {
  // whatever the package manager prints before the report must not count as its start
  const start = text.search(/^\{/m);
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}

// npm 7+: { vulnerabilities: { name: { severity, isDirect, via, fixAvailable } } }
export function parseNpm(text: string, lock?: { packages?: Record<string, { version?: string }> }): Vulnerability[] | null {
  const r = json(text);
  if (!r?.vulnerabilities) return null;
  const at = (node: string) => lock?.packages?.[node]?.version;
  return Object.entries<any>(r.vulnerabilities).map(([name, v]) => {
    const advisory = (v.via ?? []).find((x: unknown) => typeof x === 'object') as { title?: string; url?: string } | undefined;
    const through = (v.via ?? []).filter((x: unknown) => typeof x === 'string');
    return {
      name,
      severity: sev(v.severity),
      title: advisory?.title ?? (through.length ? `through ${list(through)}` : 'vulnerable version'),
      url: advisory?.url,
      prod: true,
      direct: Boolean(v.isDirect),
      major: typeof v.fixAvailable === 'object' ? Boolean(v.fixAvailable.isSemVerMajor) : v.fixAvailable === false ? undefined : false,
      range: typeof v.range === 'string' ? v.range : undefined,
      installed: [...new Set<string>((v.nodes ?? []).map(at).filter(Boolean))],
      fixedBy: typeof v.fixAvailable === 'object' && !v.fixAvailable.isSemVerMajor ? v.fixAvailable.name : undefined,
    };
  });
}

// pnpm and npm 6: { advisories: { id: { module_name, severity, title, url, findings } } }
export function parseAdvisories(text: string, directNames: Set<string>): Vulnerability[] | null {
  const r = json(text);
  if (!r?.advisories) return null;
  const byName = new Map<string, Vulnerability>();
  for (const a of Object.values<any>(r.advisories)) {
    const name = a.module_name;
    const prev = byName.get(name);
    const v: Vulnerability = {
      name,
      severity: sev(a.severity),
      title: a.title ?? '',
      url: a.url,
      prod: true,
      direct: directNames.has(name),
      range: a.vulnerable_versions,
      installed: versionsIn(a.findings),
    };
    if (!prev) byName.set(name, v);
    else {
      // the worst advisory names the package; the ranges and versions of all of them count
      if (ORDER.indexOf(v.severity) < ORDER.indexOf(prev.severity)) [prev.title, prev.url] = [v.title, v.url];
      merge(prev, v);
    }
  }
  return [...byName.values()];
}

// yarn 1: ndjson with auditAdvisory lines; yarn 2+: ndjson { value, children: { Severity, Issue, URL } }
export function parseYarn(text: string, directNames: Set<string>): Vulnerability[] | null {
  const rows = lines(text);
  if (!rows.length) return null;
  const byName = new Map<string, Vulnerability>();
  for (const row of rows) {
    let v: Vulnerability | undefined;
    if (row.type === 'auditAdvisory') {
      const a = row.data.advisory;
      v = {
        name: a.module_name,
        severity: sev(a.severity),
        title: a.title,
        url: a.url,
        prod: !row.data.resolution?.dev,
        direct: directNames.has(a.module_name),
        range: a.vulnerable_versions,
        installed: versionsIn(a.findings),
      };
    } else if (row.value && row.children) {
      const c = row.children;
      v = {
        name: row.value,
        severity: sev(c.Severity),
        title: c.Issue ?? '',
        url: c.URL,
        prod: true,
        direct: directNames.has(row.value),
        range: c['Vulnerable Versions'],
        installed: Array.isArray(c['Tree Versions']) ? c['Tree Versions'] : [],
      };
    }
    if (!v) continue;
    const prev = byName.get(v.name);
    if (!prev) byName.set(v.name, v);
    else merge(prev, v);
  }
  return [...byName.values()];
}

export interface AuditResult {
  vulns: Vulnerability[];
  command: string;
}

const OPTS = { timeout: 150_000 };

export function audit(ctx: Context): Promise<AuditResult | { skip: string }> {
  return once(ctx, 'audit', async () => {
    const cwd = ctx.root;
    const direct = new Set(Object.keys(allDeps(ctx.pkg)));
    const prodNames = new Set(Object.keys(ctx.pkg?.dependencies ?? {}));
    const offline = { skip: "The registry didn't answer, so vulnerabilities weren't checked" };

    if (ctx.pm === 'npm') {
      if (!existsSync(join(cwd, 'package-lock.json')) && !existsSync(join(cwd, 'npm-shrinkwrap.json'))) {
        return { skip: 'npm audit needs package-lock.json' };
      }
      // the second run tells which ones production installs actually get
      const [all, prod] = await Promise.all([
        run('npm', ['audit', '--json'], { cwd, ...OPTS }),
        run('npm', ['audit', '--omit=dev', '--json'], { cwd, ...OPTS }),
      ]);
      let lock;
      try {
        lock = JSON.parse(
          readFileSync(join(cwd, existsSync(join(cwd, 'package-lock.json')) ? 'package-lock.json' : 'npm-shrinkwrap.json'), 'utf8'),
        );
      } catch {}
      const vulns = parseNpm(all.stdout, lock);
      if (!vulns) return offline;
      const inProd = new Set(Object.keys(json(prod.stdout)?.vulnerabilities ?? {}));
      for (const v of vulns) v.prod = inProd.has(v.name);
      return { vulns, command: 'npm audit fix' };
    }
    if (ctx.pm === 'pnpm') {
      const [all, prod] = await Promise.all([
        run('pnpm', ['audit', '--json'], { cwd, ...OPTS }),
        run('pnpm', ['audit', '--prod', '--json'], { cwd, ...OPTS }),
      ]);
      const vulns = parseAdvisories(all.stdout, direct);
      if (!vulns) return offline;
      const inProd = new Set((parseAdvisories(prod.stdout, direct) ?? []).map((v) => v.name));
      for (const v of vulns) v.prod = inProd.has(v.name);
      return { vulns, command: 'pnpm audit --fix && pnpm install' };
    }
    if (ctx.pm === 'yarn') {
      const version = (await run('yarn', ['--version'], { cwd, timeout: 20_000 })).stdout.trim();
      // a yarn 1 lockfile with a newer global yarn: yarn npm audit refuses an old .yarnrc, yarn 1 reads it fine
      let classic = version.startsWith('1.');
      try {
        classic ||= readFileSync(join(cwd, 'yarn.lock'), 'utf8').slice(0, 200).includes('yarn lockfile v1');
      } catch {}
      if (classic) {
        const r = version.startsWith('1.')
          ? await run('yarn', ['audit', '--json'], { cwd, ...OPTS })
          : await run('npx', ['-y', 'yarn@1', 'audit', '--json'], { cwd, ...OPTS });
        const vulns = parseYarn(r.stdout, direct);
        return vulns ? { vulns, command: 'yarn upgrade' } : offline;
      }
      const [all, prod] = await Promise.all([
        run('yarn', ['npm', 'audit', '--all', '--recursive', '--json'], { cwd, ...OPTS }),
        run('yarn', ['npm', 'audit', '--all', '--recursive', '--environment', 'production', '--json'], { cwd, ...OPTS }),
      ]);
      const vulns = parseYarn(all.stdout, direct);
      if (!vulns) return all.stdout.trim() ? offline : { vulns: [], command: '' };
      const inProd = new Set((parseYarn(prod.stdout, direct) ?? []).map((v) => v.name));
      for (const v of vulns) v.prod = inProd.has(v.name) || prodNames.has(v.name);
      return {
        vulns,
        command: `yarn up -R ${vulns
          .slice(0, 5)
          .map((v) => v.name)
          .join(' ')}`,
      };
    }
    return { skip: `${ctx.pm} has no audit command doctor-project can read yet` };
  });
}

export const vulnerabilities: Check = {
  id: 'vulnerabilities',
  level: 'project',
  category: 'security',
  slow: true,
  async run(ctx) {
    if (!ctx.pkg || !Object.keys(allDeps(ctx.pkg)).length) return { status: 'skip', summary: 'No dependencies' };
    if (!ctx.lockfiles.length && !installed(ctx)) return { status: 'skip', summary: 'Needs a lockfile to know what gets installed' };
    const r = await audit(ctx);
    if ('skip' in r) return { status: 'skip', summary: r.skip };
    const vulns = r.vulns.filter((v) => v.severity !== 'info');
    if (!vulns.length) return { status: 'ok', summary: 'No known vulnerabilities in dependencies' };

    vulns.sort((a, b) => Number(b.prod) - Number(a.prod) || ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
    const count = (pred: (v: Vulnerability) => boolean) => vulns.filter(pred).length;
    const prodSevere = count((v) => v.prod && (v.severity === 'critical' || v.severity === 'high'));
    const devSevere = count((v) => !v.prod && (v.severity === 'critical' || v.severity === 'high'));
    const prodModerate = count((v) => v.prod && v.severity === 'moderate');
    const status: Status = prodSevere ? 'error' : prodModerate || devSevere ? 'warn' : 'ok';

    const parts = ORDER.filter((s) => s !== 'info')
      .map((s) => [s, count((v) => v.severity === s)] as const)
      .filter(([, n]) => n)
      .map(([s, n]) => `${n} ${s}`);
    const prodCount = count((v) => v.prod);
    const issues: Issue[] = vulns.map((v) => ({
      message: `${v.severity} ${v.name}: ${v.title}${v.prod ? '' : ' (dev only)'}${v.major ? ', fix needs a major upgrade' : ''}`,
    }));
    // the most severe first; between equals, what's in package.json is the one people can update
    const rank = (v: Vulnerability) => (v.prod ? 0 : 100) + ORDER.indexOf(v.severity) * 10 + (v.direct ? 0 : 1);
    const critical = [...vulns].sort((a, b) => rank(a) - rank(b))[0];
    return {
      status,
      summary: `${plural(vulns.length, 'vulnerable package')} (${parts.join(', ')}), ${prodCount ? `${prodCount} in production` : 'dev only'}`,
      issues,
      advice:
        status === 'ok'
          ? undefined
          : `Update vulnerable dependencies, starting with ${critical.name} (${critical.severity}${critical.prod ? ', in production' : ''})`,
      // fix moves each package only as far as its fixed release; a plain upgrade moves everything
      command: ['npm', 'pnpm', 'yarn'].includes(ctx.pm) ? 'npx doctor-project fix' : r.command || undefined,
      minutes: 10 + Math.min(vulns.length, 10) * 3,
      score: status === 'error' ? Math.max(0, 0.3 - prodSevere * 0.05) : status === 'warn' ? 0.6 : 0.9,
    };
  },
};
