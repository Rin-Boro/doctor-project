import { ciRunsDenoTest, denoTests } from '../deno.js';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { envUsage } from '../checks/security.js';
import type { Context } from '../context.js';
import type { Check, Issue, Result } from '../types.js';
import { list, plural } from '../util.js';

function notGit(ctx: Context): Result | null {
  return ctx.git ? null : { status: 'skip', summary: 'Not a git repository' };
}

export const gitRepo: Check = {
  id: 'git',
  level: 'repo',
  category: 'git',
  async run(ctx) {
    if (ctx.git) return { status: 'ok', summary: 'Git repository' };
    return {
      status: 'error',
      summary: 'Not a git repository',
      advice: 'Put the project under version control',
      command: 'git init',
      minutes: 2,
    };
  },
};

// what .gitignore should have but doesn't; null when there's no .gitignore at all
export function ignoreGaps(ctx: Context): string[] | null {
  const file = join(ctx.root, '.gitignore');
  if (!existsSync(file)) return null;
  const lines = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^\//, '').replace(/\/$/, ''));
  // .env only matters once something reads env vars or a .env file is around
  const env = envUsage(ctx).vars.length > 0 || ctx.files.some((f) => /(^|\/)\.env(\.|$)/.test(f));
  const must = [...(ctx.pkg ? ['node_modules'] : []), ...(env ? ['.env'] : [])];
  return must.filter(
    (p) => !lines.some((l) => l === p || l === `${p}*` || l === `${p}/` || (p === '.env' && /^\.env(\*|\.\*|\.local)?$/.test(l))),
  );
}

export const gitignore: Check = {
  id: 'gitignore',
  level: 'repo',
  category: 'git',
  async run(ctx) {
    const skip = notGit(ctx);
    if (skip) return skip;
    const missing = ignoreGaps(ctx);
    if (!missing) {
      return {
        status: 'error',
        summary: 'No .gitignore',
        advice: 'Add .gitignore (node_modules, .env, build output)',
        command: 'npx gitignore node',
        minutes: 2,
      };
    }
    if (!missing.length) return { status: 'ok', summary: `.gitignore covers ${ctx.pkg ? 'node_modules and .env' : '.env'}` };
    return {
      status: 'warn',
      summary: `.gitignore misses ${list(missing)}`,
      advice: `Add ${list(missing)} to .gitignore`,
      minutes: 1,
      score: 0.5,
    };
  },
};

const PUBLIC_VAR = /^(export\s+)?(VITE|NEXT_PUBLIC|NUXT_PUBLIC|PUBLIC|EXPO_PUBLIC|REACT_APP|GATSBY|VUE_APP)_\w*\s*=/;

function publicOnly(ctx: Context, file: string): boolean {
  let text: string;
  try {
    text = readFileSync(join(ctx.root, file), 'utf8');
  } catch {
    return false;
  }
  const vars = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  return vars.length > 0 && vars.every((l) => PUBLIC_VAR.test(l.trim()));
}

export const committedEnv: Check = {
  id: 'committed-env',
  level: 'repo',
  category: 'security',
  async run(ctx) {
    const skip = notGit(ctx);
    if (skip) return skip;
    const env = [...ctx.tracked].filter((f) => /(^|\/)\.env(\.[\w-]+)?$/.test(f) && !/\.(example|sample|template|dist)$/.test(f));
    const modules = [...ctx.tracked].some((f) => f.startsWith('node_modules/'));
    const issues: Issue[] = env.map((f) => ({ message: 'env file in git', file: f }));
    if (modules) issues.push({ message: 'node_modules is committed' });
    if (!issues.length) return { status: 'ok', summary: 'No .env files or node_modules in git' };
    // VITE_*, NEXT_PUBLIC_* and the like end up in the browser bundle anyway; nothing in them is secret
    const exposed = env.filter((f) => !publicOnly(ctx, f));
    if (env.length && !exposed.length && !modules) {
      return {
        status: 'warn',
        summary: `${plural(env.length, '.env file')} in git, only public client variables`,
        issues,
        advice: `Keep ${list(env)} out of git anyway: the next variable added to it may be a secret. Commit an .env.example instead`,
        command: `git rm --cached ${env.join(' ')}`,
        minutes: 5,
        score: 0.7,
      };
    }
    return {
      status: env.length ? 'error' : 'warn',
      summary: env.length ? `${plural(env.length, '.env file')} committed to git` : 'node_modules committed to git',
      issues,
      advice: env.length ? `Remove ${list(env)} from git and rotate the secrets in it` : 'Remove node_modules from git',
      command: env.length ? `git rm --cached ${env.join(' ')}` : 'git rm -r --cached node_modules',
      minutes: env.length ? 15 : 3,
    };
  },
};

const LARGE = 1024 * 1024;

export const largeFiles: Check = {
  id: 'large-files',
  level: 'repo',
  category: 'git',
  async run(ctx) {
    const skip = notGit(ctx);
    if (skip) return skip;
    const big: { file: string; size: number }[] = [];
    for (const f of ctx.tracked) {
      if (/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/.test(f)) continue;
      try {
        const size = statSync(join(ctx.root, f)).size;
        if (size > LARGE) big.push({ file: f, size });
      } catch {}
    }
    if (!big.length) return { status: 'ok', summary: 'No large files in git' };
    big.sort((a, b) => b.size - a.size);
    const mb = (n: number) => `${(n / LARGE).toFixed(1)} MB`;
    return {
      status: 'warn',
      summary: `${plural(big.length, 'large file')} in git (${mb(big.reduce((s, b) => s + b.size, 0))})`,
      issues: big.map((b) => ({ message: mb(b.size), file: b.file })),
      advice: `Move large files out of git or to Git LFS, starting with ${big[0].file}`,
      minutes: 10,
      score: Math.max(0.3, 1 - big.length * 0.1),
    };
  },
};

export const readme: Check = {
  id: 'readme',
  level: 'repo',
  category: 'docs',
  async run(ctx) {
    const file = ['README.md', 'readme.md', 'README', 'Readme.md'].find((f) => existsSync(join(ctx.root, f)));
    if (!file) return { status: 'warn', summary: 'No README', advice: 'Add a README: what it is, how to run it', minutes: 15, score: 0 };
    const text = readFileSync(join(ctx.root, file), 'utf8');
    if (text.trim().split('\n').length < 5) {
      return {
        status: 'warn',
        summary: 'README is almost empty',
        advice: 'Explain in README how to install and run the project',
        minutes: 10,
        score: 0.4,
      };
    }
    return { status: 'ok', summary: 'README present' };
  },
};

export const license: Check = {
  id: 'license',
  level: 'repo',
  category: 'docs',
  async run(ctx) {
    if (ctx.pkg?.private) return { status: 'skip', summary: 'Private package' };
    const has = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'COPYING'].some((f) => existsSync(join(ctx.root, f)));
    if (has) return { status: 'ok', summary: 'License present' };
    return {
      status: 'warn',
      summary: 'No LICENSE file',
      advice: 'Add a LICENSE file (or set "private": true if it is not open source)',
      minutes: 2,
      score: 0.3,
    };
  },
};

const CI = [
  '.github/workflows',
  '.gitlab-ci.yml',
  '.circleci',
  'azure-pipelines.yml',
  'bitbucket-pipelines.yml',
  '.drone.yml',
  'Jenkinsfile',
  '.woodpecker.yml',
];

export const ci: Check = {
  id: 'ci',
  level: 'repo',
  category: 'ci',
  async run(ctx) {
    const skip = notGit(ctx);
    if (skip) return skip;
    if (CI.some((p) => existsSync(join(ctx.root, p)))) {
      const deno = denoTests(ctx);
      if (deno.length && !ciRunsDenoTest(ctx))
        return {
          status: 'warn',
          summary: `CI doesn't run the ${plural(deno.length, 'Deno test')}`,
          issues: deno.slice(0, 20).map((file) => ({ file, message: 'never runs in CI' })),
          advice: 'Run deno test in CI: denoland/setup-deno, then deno test on the folders with the tests',
          minutes: 10,
          score: 0.7,
        };
      return { status: 'ok', summary: 'CI configured' };
    }
    return {
      status: 'warn',
      summary: 'No CI',
      advice: 'Run lint and tests in CI on every push',
      minutes: 15,
      score: 0.2,
    };
  },
};
