import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { diagnose, type Report } from './doctor.js';
import { run } from './exec.js';
import { checkScore } from './score.js';
import type { CheckOutcome, Issue } from './types.js';

interface CheckChange {
  id: string;
  before: CheckOutcome;
  after: CheckOutcome;
}

interface IssueRef extends Issue {
  check: string;
}

export interface Diff {
  base: string;
  before: Report;
  after: Report;
  delta: number;
  worse: CheckChange[];
  better: CheckChange[];
  added: IssueRef[];
  fixed: IssueRef[];
}

async function git(cwd: string, ...args: string[]) {
  return run('git', args, { cwd, timeout: 120_000 });
}

async function resolveBase(root: string, base?: string): Promise<string> {
  const candidates = base ? [base] : ['origin/main', 'main', 'origin/master', 'master'];
  for (const ref of candidates) {
    if ((await git(root, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)).code === 0) return ref;
  }
  throw new Error(base ? `Unknown git ref: ${base}` : 'No main or master branch to compare with, pass one: doctor-project diff <base>');
}

// node_modules folders of the project and its workspaces, relative to root
function moduleDirs(root: string, dir = '', depth = 3, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name === '.git') continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.name === 'node_modules') out.push(rel);
    else if (depth > 0 && !e.name.startsWith('.')) moduleDirs(root, rel, depth - 1, out);
  }
  return out;
}

// checks out base next to the repo, borrows the installed node_modules and runs the same checks there
async function diagnoseAt(root: string, ref: string, opts: { quick?: boolean }): Promise<Report> {
  const top = (await git(root, 'rev-parse', '--show-toplevel')).stdout.trim();
  const tmp = mkdtempSync(join(tmpdir(), 'doctor-project-base-'));
  const add = await git(top, 'worktree', 'add', '--detach', tmp, ref);
  if (add.code !== 0) throw new Error(`git worktree add failed: ${add.stderr.trim()}`);
  // git answers with the real path (/private/var on a mac, the long name for C:\Users\RUNNER~1)
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return p;
    }
  };
  const base = join(tmp, relative(real(top), real(root)));
  const links: string[] = [];
  try {
    for (const rel of moduleDirs(root)) {
      const target = join(base, rel);
      if (existsSync(join(target, '..')) && !existsSync(target)) {
        // a junction needs no admin rights on windows
        symlinkSync(join(root, rel), target, 'junction');
        links.push(target);
      }
    }
    return await diagnose(base, { quick: opts.quick, machine: false });
  } finally {
    // unlink first: removing the worktree must not walk into the real node_modules
    for (const link of links) {
      try {
        unlinkSync(link);
      } catch {}
    }
    if ((await git(top, 'worktree', 'remove', '--force', tmp)).code !== 0) {
      rmSync(tmp, { recursive: true, force: true });
      await git(top, 'worktree', 'prune');
    }
  }
}

// line numbers move with every edit above them; the same issue shouldn't look new because of that
const keyOf = (check: string, i: Issue) => `${check}\n${i.file?.replace(/:\d+$/, '') ?? ''}\n${i.message}`;

function issues(report: Report): Map<string, IssueRef> {
  const map = new Map<string, IssueRef>();
  for (const c of report.checks) for (const i of c.issues ?? []) map.set(keyOf(c.id, i), { ...i, check: c.id });
  return map;
}

function compare(base: string, before: Report, after: Report): Diff {
  const worse: CheckChange[] = [];
  const better: CheckChange[] = [];
  for (const a of after.checks) {
    const b = before.checks.find((c) => c.id === a.id);
    if (!b || a.status === 'skip' || b.status === 'skip') continue;
    const d = checkScore(a) - checkScore(b);
    if (d < 0) worse.push({ id: a.id, before: b, after: a });
    else if (d > 0) better.push({ id: a.id, before: b, after: a });
  }
  const was = issues(before);
  const now = issues(after);
  return {
    base,
    before,
    after,
    delta: after.score - before.score,
    worse,
    better,
    added: [...now].filter(([k]) => !was.has(k)).map(([, i]) => i),
    fixed: [...was].filter(([k]) => !now.has(k)).map(([, i]) => i),
  };
}

export async function diff(root: string, opts: { base?: string; quick?: boolean } = {}): Promise<Diff> {
  const base = await resolveBase(root, opts.base);
  // one after the other: knip, the import graph and jscpd twice at once are heavy. Machine checks would compare the same computer
  const before = await diagnoseAt(root, base, opts);
  const after = await diagnose(root, { quick: opts.quick, machine: false });
  return compare(base, before, after);
}
