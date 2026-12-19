import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { diagnose, type Report } from './doctor.js';
import type { Status } from './types.js';

export interface Project {
  dir: string;
  // path from the workspace folder
  path: string;
  origin?: string;
  // another folder here is a clone of the same repository
  copyOf?: string;
}

export interface Shared {
  check: string;
  status: Status;
  // project paths it fails in
  projects: string[];
  summary: string;
}

export interface Workspace {
  root: string;
  projects: (Project & { report: Report })[];
  // the same problem in several projects: one fix to plan for all of them
  shared: Shared[];
  // critical and high vulnerabilities by package, with the projects that have them
  vulnerable: { name: string; severity: string; projects: string[] }[];
  skipped: { path: string; why: string }[];
  ms: number;
}

const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage', 'vendor']);

function originOf(dir: string): string | undefined {
  try {
    const config = readFileSync(join(dir, '.git', 'config'), 'utf8');
    const url = config.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/)?.[1];
    // https://token@github.com/a/b.git and git@github.com:a/b are the same repo
    return url
      ?.replace(/^[a-z+]+:\/\/([^@/]*@)?/i, '')
      .replace(/^[^@/]+@/, '')
      .replace(':', '/')
      .replace(/\.git$/, '')
      .toLowerCase();
  } catch {
    return undefined;
  }
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// a folder of projects: anything with a package.json one or two levels down.
// Worktrees (.git is a file) are branches of a project already in the list
export function findProjects(root: string): { projects: Project[]; skipped: { path: string; why: string }[] } {
  const projects: Project[] = [];
  const skipped: { path: string; why: string }[] = [];
  const visit = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (name.startsWith('.') || SKIP.has(name)) continue;
      const full = join(dir, name);
      if (!isDir(full)) continue;
      const path = relative(root, full).replace(/\\/g, '/');
      const git = join(full, '.git');
      if (existsSync(git) && !isDir(git)) {
        skipped.push({ path, why: 'git worktree' });
        continue;
      }
      // _repro, _backup, _old: kept aside on purpose
      if (name.startsWith('_')) {
        if (existsSync(join(full, 'package.json'))) skipped.push({ path, why: 'set aside (_ prefix)' });
        continue;
      }
      if (existsSync(join(full, 'package.json'))) projects.push({ dir: full, path, origin: originOf(full) });
      else if (depth < 2 && !existsSync(git)) visit(full, depth + 1);
    }
  };
  visit(root, 1);

  // the clone named after the repository is the main one
  const byOrigin = new Map<string, Project[]>();
  for (const p of projects) if (p.origin) byOrigin.set(p.origin, [...(byOrigin.get(p.origin) ?? []), p]);
  for (const [origin, list] of byOrigin) {
    if (list.length < 2) continue;
    const repo = basename(origin);
    const main = list.find((p) => basename(p.dir).toLowerCase() === repo) ?? list[0];
    for (const p of list) if (p !== main) p.copyOf = main.path;
  }
  return { projects, skipped };
}

// a folder that holds projects rather than being one. A stray package.json at the top doesn't make it a project
// when the folders inside are repositories of their own; a monorepo declares its workspaces
export function isWorkspace(root: string): boolean {
  if (existsSync(join(root, '.git'))) return false;
  let pkg: { workspaces?: unknown } | undefined;
  try {
    pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  } catch {}
  if (pkg?.workspaces || existsSync(join(root, 'pnpm-workspace.yaml'))) return false;
  const { projects } = findProjects(root);
  return pkg ? projects.some((p) => existsSync(join(p.dir, '.git'))) : projects.length > 0;
}

const VULN = /^(critical|high) (\S+):/;

// the part that's the same across projects: counts and the file named after "largest" or "starting with" vary
const tail = (summary: string) => summary.replace(/, (largest|starting with) .*$/, '');
const shape = (summary: string) => tail(summary).replace(/\d+(\.\d+)?/g, '#');
const numbersIn = (summary: string) => [...tail(summary).matchAll(/\d+(\.\d+)?/g)].map((m) => Number(m[0]));

// "26 outdated dependencies (19 major)" in one and "51 … (23 major)" in another: "26–51 outdated dependencies (19–23 major)"
function withRanges(summary: string, numbers: number[][]): string {
  let i = 0;
  return tail(summary).replace(/\d+(\.\d+)?/g, (m) => {
    const all = numbers.map((n) => n[i]).filter((n) => n !== undefined);
    i++;
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    return lo === hi ? m : `${lo}–${hi}`;
  });
}

export async function checkWorkspace(
  root: string,
  opts: { quick?: boolean; onProject?: (p: Project, i: number, total: number) => void } = {},
): Promise<Workspace> {
  const start = performance.now();
  const { projects, skipped } = findProjects(root);
  const done: Workspace['projects'] = [];
  // one at a time: knip, jscpd and the type checker on several big projects at once can take the machine down
  for (const [i, p] of projects.entries()) {
    opts.onProject?.(p, i, projects.length);
    done.push({ ...p, report: await diagnose(p.dir, { quick: opts.quick, machine: false }) });
  }

  // a copy repeats its original's findings, so it doesn't count twice
  const counted = done.filter((p) => !p.copyOf);
  const byCheck = new Map<string, Shared & { numbers: number[][] }>();
  const vulns = new Map<string, { name: string; severity: string; projects: string[] }>();
  for (const p of counted) {
    for (const c of p.report.checks) {
      if (c.status !== 'warn' && c.status !== 'error') continue;
      // grouped by what was found, not by check: "strict mode is off" and "no tsconfig.json" are different problems
      const key = `${c.id}\n${shape(c.summary)}`;
      const s = byCheck.get(key) ?? { check: c.id, status: c.status, projects: [], summary: c.summary, numbers: [] };
      s.projects.push(p.path);
      s.numbers.push(numbersIn(c.summary));
      if (c.status === 'error') s.status = 'error';
      byCheck.set(key, s);
      if (c.id !== 'vulnerabilities') continue;
      for (const issue of c.issues ?? []) {
        const m = issue.message.match(VULN);
        if (!m) continue;
        const v = vulns.get(m[2]) ?? { name: m[2], severity: m[1], projects: [] };
        if (!v.projects.includes(p.path)) v.projects.push(p.path);
        if (m[1] === 'critical') v.severity = 'critical';
        vulns.set(m[2], v);
      }
    }
  }
  const shared = [...byCheck.values()]
    .filter((s) => s.projects.length > 1)
    .map(({ numbers, ...s }) => ({ ...s, summary: withRanges(s.summary, numbers) }))
    .sort((a, b) => b.projects.length - a.projects.length || (a.status === 'error' ? -1 : 1));
  const rank = { critical: 0, high: 1 } as Record<string, number>;
  const vulnerable = [...vulns.values()].sort((a, b) => rank[a.severity] - rank[b.severity] || b.projects.length - a.projects.length);
  return { root, projects: done, shared, vulnerable, skipped, ms: Math.round(performance.now() - start) };
}
