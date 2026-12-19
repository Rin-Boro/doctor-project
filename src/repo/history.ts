import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { KEY_BODY, looksRandom, mask, PLACEHOLDER, SECRET_PATTERNS, SKIP_FILES } from '../checks/security.js';
import { readText, TEST_RE, type Context } from '../context.js';
import { run } from '../exec.js';
import type { Check, Issue } from '../types.js';
import { list, plural } from '../util.js';

// --- secrets that were committed once -----------------------------------------

const MAX_COMMITS = 5000;
const TIME_LIMIT = 90_000;
const ENV_FILE = /(^|\/)\.env(\.[\w-]+)?$/;
const EXAMPLE = /(^|\/)\.env\.(example|sample|template|dist)$/;

export interface HistorySecret {
  kind: string;
  value: string;
  file: string;
  commit: string;
  date: string;
}

// scans the added lines of `git log -p` output; strong patterns anywhere, random-looking values in .env files
export function scanPatch(lines: Iterable<string>): HistorySecret[] {
  const found = new Map<string, HistorySecret>();
  let commit = '';
  let date = '';
  let file = '';
  let skip = false;
  let pendingKey: HistorySecret | undefined;
  for (const line of lines) {
    if (line.startsWith('\u0001')) {
      [commit, date] = line.slice(1).split('\u0002');
      continue;
    }
    if (line.startsWith('+++ ')) {
      file = line.slice(4).replace(/^b\//, '');
      skip = file === '/dev/null' || SKIP_FILES.test(file) || TEST_RE.test(file) || EXAMPLE.test(file);
      continue;
    }
    if (skip || !line.startsWith('+') || line.startsWith('+++')) continue;
    const text = line.slice(1);
    if (pendingKey) {
      if (KEY_BODY.test(text)) found.set(pendingKey.value, pendingKey);
      pendingKey = undefined;
    }
    let hit: [string, string] | undefined;
    for (const [kind, re] of SECRET_PATTERNS) {
      if (kind === 'hardcoded secret') continue;
      const m = text.match(re);
      if (m) {
        hit = [kind, m[0]];
        break;
      }
    }
    if (!hit && ENV_FILE.test(file)) {
      const m = text.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*["']?([^"'\s#]+)/);
      if (m && /KEY|SECRET|TOKEN|PASSWORD|PASS|PRIVATE|DATABASE_URL|DSN/.test(m[1]) && !PLACEHOLDER.test(m[2]) && looksRandom(m[2]))
        hit = [`${m[1]} in ${file}`, m[2]];
    }
    if (hit?.[0] === 'private key' && !KEY_BODY.test(text.slice(text.indexOf('KEY-----') + 8))) {
      // the body comes on the next added line, or it was only a header
      pendingKey = { kind: hit[0], value: `${file}@${commit.slice(0, 8)}`, file, commit: commit.slice(0, 8), date };
      continue;
    }
    // the oldest commit wins: git log goes newest first, so keep overwriting
    if (hit) found.set(hit[1], { kind: hit[0], value: hit[1], file, commit: commit.slice(0, 8), date });
  }
  return [...found.values()];
}

async function gitLogLines(cwd: string, onLine: (l: string) => void): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      'git',
      ['log', '--all', `--max-count=${MAX_COMMITS}`, '-p', '-U0', '--no-color', '--no-ext-diff', '--format=%x01%H%x02%as'],
      { cwd, windowsHide: true },
    );
    let finished = true;
    const timer = setTimeout(() => {
      finished = false;
      child.kill();
    }, TIME_LIMIT);
    const rl = createInterface({ input: child.stdout });
    rl.on('line', onLine);
    child.on('error', () => resolve(false));
    child.on('close', () => {
      clearTimeout(timer);
      resolve(finished);
    });
  });
}

export const historySecrets: Check = {
  id: 'history-secrets',
  heuristic: true,
  level: 'repo',
  category: 'security',
  slow: true,
  async run(ctx: Context) {
    if (!ctx.git) return { status: 'skip', summary: 'Not a git repository' };
    const lines: string[] = [];
    const found: HistorySecret[] = [];
    // in batches, so a huge history never sits in memory whole
    const flush = () => {
      found.push(...scanPatch(lines));
      lines.length = 0;
    };
    const complete = await gitLogLines(ctx.root, (l) => {
      lines.push(l);
      if (lines.length > 20_000 && l.startsWith('\u0001')) flush();
    });
    flush();
    // what's still in the files is the secrets check's business
    const current = ctx.files
      .filter((f) => !SKIP_FILES.test(f))
      .map((f) => readText(ctx, f))
      .join('\n');
    const byValue = new Map<string, HistorySecret>();
    for (const s of found) {
      if (current.includes(s.value)) continue;
      // the file still shows keys like it in the open: lessons and docs with made-up examples
      const prefix = s.value.match(/^[a-z]+_(live|test)_|^[A-Za-z]{2,4}[_-]/)?.[0];
      if (prefix && ctx.files.includes(s.file) && readText(ctx, s.file).includes(prefix)) continue;
      byValue.set(s.value, s);
    }
    const gone = [...byValue.values()];
    const scope = complete ? '' : ` (only the newest commits, the history is long)`;
    if (!gone.length) return { status: 'ok', summary: `No secrets in git history${scope}` };
    const issues: Issue[] = gone.map((s) => ({
      file: s.file,
      message: `${s.kind} (${mask(s.value)}) added in ${s.commit} on ${s.date}, deleted since but still in history`,
    }));
    return {
      status: 'error',
      summary: `${plural(gone.length, 'secret')} still in git history${scope}`,
      issues,
      advice:
        'Rotate these keys: deleting the file left them in every clone. Rewriting history (git filter-repo) is optional after rotating, and needs everyone to reclone',
      minutes: 15 + gone.length * 10,
      score: 0,
    };
  },
};

// --- branches merged long ago ---------------------------------------------------

async function git(cwd: string, ...args: string[]) {
  return (await run('git', args, { cwd, timeout: 20_000 }).catch(() => null))?.stdout.trim() ?? '';
}

export async function defaultBranch(cwd: string): Promise<{ local?: string; remote?: string }> {
  const head = await git(cwd, 'symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD');
  const remote = head ? head.replace('refs/remotes/', '') : undefined;
  const locals = (await git(cwd, 'branch', '--format=%(refname:short)')).split('\n').filter(Boolean);
  const local = [remote?.replace(/^origin\//, ''), 'main', 'master', 'develop'].find((b) => b && locals.includes(b));
  return { local, remote };
}

export const mergedBranches: Check = {
  id: 'merged-branches',
  level: 'repo',
  category: 'git',
  async run(ctx) {
    if (!ctx.git) return { status: 'skip', summary: 'Not a git repository' };
    const { local, remote } = await defaultBranch(ctx.root);
    if (!local && !remote) return { status: 'skip', summary: 'No main or master branch' };
    const current = await git(ctx.root, 'branch', '--show-current');
    // a branch checked out in a worktree can't be deleted
    const worktrees = (await git(ctx.root, 'worktree', 'list', '--porcelain'))
      .split('\n')
      .filter((l) => l.startsWith('branch refs/heads/'))
      .map((l) => l.slice('branch refs/heads/'.length));
    const keep = new Set([local, current, 'main', 'master', 'develop', 'dev', 'staging', 'production', ...worktrees].filter(Boolean));
    const mergedLocal = local
      ? (await git(ctx.root, 'branch', '--merged', local, '--format=%(refname:short)'))
          .split('\n')
          .filter((b) => b && !b.startsWith('(') && !keep.has(b))
      : [];
    const mergedRemote = remote
      ? (await git(ctx.root, 'branch', '-r', '--merged', remote, '--format=%(refname:short)'))
          .split('\n')
          .filter((b) => b.startsWith('origin/') && b !== remote && b !== 'origin/HEAD' && b !== 'origin' && !keep.has(b.slice(7)))
      : [];
    const total = mergedLocal.length + mergedRemote.length;
    if (!total) return { status: 'ok', summary: 'No merged branches left over' };
    const issues: Issue[] = [
      ...mergedLocal.map((b) => ({ message: `${b} is merged into ${local}` })),
      ...mergedRemote.map((b) => ({ message: `${b} is merged into ${remote}` })),
    ];
    // hundreds of names make a command nobody reads before running; the next check offers the rest
    const BATCH = 20;
    const commands = [
      mergedLocal.length && `git branch -d ${mergedLocal.slice(0, BATCH).join(' ')}`,
      mergedRemote.length &&
        `git push origin --delete ${mergedRemote
          .slice(0, BATCH)
          .map((b) => b.slice(7))
          .join(' ')}`,
    ].filter(Boolean);
    const more = mergedLocal.length > BATCH || mergedRemote.length > BATCH;
    return {
      status: total >= 5 ? 'warn' : 'ok',
      summary: `${plural(total, 'merged branch')} not deleted${mergedRemote.length ? `, ${mergedRemote.length} on origin` : ''}`,
      issues,
      advice:
        total >= 5
          ? `Delete merged branches: ${list([...mergedLocal, ...mergedRemote], 4)}${more ? ` (the command covers ${BATCH} at a time)` : ''}`
          : undefined,
      command: commands.join(' && '),
      minutes: 2,
      score: total >= 5 ? 0.6 : 0.9,
    };
  },
};

// --- dependency updates on autopilot ------------------------------------------

const RENOVATE = [
  'renovate.json',
  'renovate.json5',
  '.renovaterc',
  '.renovaterc.json',
  '.github/renovate.json',
  '.github/renovate.json5',
  '.gitlab/renovate.json',
];
const DEPENDABOT = ['.github/dependabot.yml', '.github/dependabot.yaml'];

export const dependencyUpdates: Check = {
  id: 'dependency-updates',
  level: 'repo',
  category: 'dependencies',
  async run(ctx) {
    if (!ctx.git || !ctx.pkg) return { status: 'skip', summary: ctx.git ? 'No package.json' : 'Not a git repository' };
    const remote = await git(ctx.root, 'remote', 'get-url', 'origin');
    if (!remote) return { status: 'skip', summary: 'No remote, nothing could open update pull requests' };
    const dependabot = DEPENDABOT.find((f) => existsSync(join(ctx.root, f)));
    if (dependabot) {
      const text = readText(ctx, dependabot);
      if (!/package-ecosystem:\s*["']?npm/.test(text))
        return {
          status: 'warn',
          summary: 'Dependabot is set up, but not for npm',
          advice: `Add a package-ecosystem: "npm" entry to ${dependabot}`,
          minutes: 5,
          score: 0.5,
        };
      return { status: 'ok', summary: 'Dependabot keeps dependencies up to date' };
    }
    if (RENOVATE.some((f) => existsSync(join(ctx.root, f))) || 'renovate' in ctx.pkg)
      return { status: 'ok', summary: 'Renovate keeps dependencies up to date' };
    const github = /github\.com[:/]/.test(remote);
    return {
      status: 'warn',
      summary: 'Dependencies are updated by hand',
      advice: github
        ? 'Add .github/dependabot.yml (package-ecosystem: npm, weekly) so updates and security fixes come as pull requests'
        : 'Set up Renovate so updates and security fixes come as merge requests',
      minutes: 10,
      score: 0.5,
    };
  },
};
