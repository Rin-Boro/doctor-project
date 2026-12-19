import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { allDeps, extraLockfiles, projectDeps, readText, sourceFiles, TEST_RE, type Context } from '../context.js';
import type { Check, Issue, Status } from '../types.js';
import { list, plural } from '../util.js';

const ENV_RE = /(?:process\.env|import\.meta\.env)(?:\.([A-Z_][A-Z0-9_]*)|\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\])/g;
const DENO_ENV_RE = /Deno\.env\.get\(\s*['"`]([A-Z_][A-Z0-9_]*)['"`]\s*\)/g;
// set by the platform in every edge function, nobody puts them in an example
const DENO_BUILTIN = new Set([
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_DB_URL',
  'SUPABASE_PUBLISHABLE_KEYS',
  'SUPABASE_SECRET_KEYS',
  'SUPABASE_JWKS',
  'SB_REGION',
  'SB_EXECUTION_ID',
  'DENO_DEPLOYMENT_ID',
  'DENO_DIR',
  'DENO_REGION',
]);
const ENV_LIBS = [
  '@t3-oss/env-core',
  '@t3-oss/env-nextjs',
  '@t3-oss/env-nuxt',
  'envalid',
  'env-var',
  'znv',
  'dotenv-safe',
  'convict',
  '@julr/vite-plugin-validate-env',
];
// framework-provided, nobody validates these
const BUILTIN_ENV = new Set([
  'NODE_ENV',
  'CI',
  'PORT',
  'DEV',
  'PROD',
  'MODE',
  'SSR',
  'BASE_URL',
  'VERCEL',
  'VERCEL_ENV',
  'VERCEL_URL',
  'TERM',
  'NO_COLOR',
  'FORCE_COLOR',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'PATH',
  'SHELL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'DEBUG',
  'GITHUB_ACTIONS',
]);

export const ENV_EXAMPLES = ['.env.example', '.env.sample', '.env.template', '.env.dist'];

// env vars the app reads, and whether the code validates them itself
// deno: count Deno.env.get too. Edge functions get their settings from the platform, so they're left out of validation
export function envUsage(ctx: Context, within?: (file: string) => boolean, deno = false): { vars: string[]; validatedInCode: boolean } {
  const vars = new Set<string>();
  let validatedInCode = false;
  for (const file of sourceFiles(ctx)) {
    if (TEST_RE.test(file) || (within && !within(file))) continue;
    const text = readText(ctx, file);
    for (const m of text.matchAll(ENV_RE)) {
      const name = m[1] ?? m[2];
      // process.env.X ?? 'default' is optional by design, nothing to validate
      const optional = /^\s*(\?\?|\|\|)/.test(text.slice(m.index! + m[0].length, m.index! + m[0].length + 8));
      if (!BUILTIN_ENV.has(name) && !optional && !/^XDG_/.test(name)) vars.add(name);
    }
    if (deno && text.includes('Deno.env'))
      for (const m of text.matchAll(DENO_ENV_RE)) {
        // Deno.env.get gives undefined when unset, so ?.trim() || x is a default too
        const optional = /^\s*(\?\?|\|\||\?\.)/.test(text.slice(m.index! + m[0].length, m.index! + m[0].length + 8));
        if (!DENO_BUILTIN.has(m[1]) && !optional) vars.add(m[1]);
      }
    if (/\.(safe)?[pP]arse\(\s*(process\.env|import\.meta\.env)\s*\)/.test(text)) validatedInCode = true;
  }
  return { vars: [...vars].sort(), validatedInCode };
}

export const envValidation: Check = {
  id: 'env-validation',
  heuristic: true,
  level: 'project',
  category: 'security',
  async run(ctx) {
    const { vars: names, validatedInCode } = envUsage(ctx);
    if (!names.length) return { status: 'skip', summary: 'No environment variables used' };

    const lib = ENV_LIBS.find((d) => d in projectDeps(ctx));
    const example = ENV_EXAMPLES.find((f) => existsSync(join(ctx.root, f)));

    if (!lib && !validatedInCode) {
      // a missing var crashes an app at runtime; a CLI or library usually treats env as optional settings
      const app = ctx.frameworks.length > 0 || Boolean(ctx.pkg?.scripts?.start);
      return {
        status: app ? 'error' : 'warn',
        score: app ? 0 : 0.6,
        summary: 'Missing environment validation',
        issues: names.map((n) => ({ message: `unvalidated: ${n}` })),
        advice: `Validate ${plural(names.length, 'environment variable')} at startup (zod, @t3-oss/env-core or envalid)`,
        minutes: 15,
      };
    }
    if (!example) {
      return {
        status: 'warn',
        summary: 'Environment validated, but no .env.example',
        advice: `Add .env.example listing ${list(names, 5)}`,
        minutes: 5,
        score: 0.7,
      };
    }
    return { status: 'ok', summary: 'Environment variables validated' };
  },
};

export const SECRET_PATTERNS: [string, RegExp][] = [
  ['AWS access key', /AKIA[0-9A-Z]{16}/],
  ['GitHub token', /gh[pousr]_[A-Za-z0-9]{36,}/],
  ['Slack token', /xox[baprs]-[A-Za-z0-9-]{10,}/],
  ['Stripe live key', /[sr]k_live_[0-9a-zA-Z]{20,}/],
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
  ['OpenAI/Anthropic key', /sk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/],
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ['hardcoded secret', /(?:api[_-]?key|secret|password|passwd|token)["']?\s*[:=]\s*["']([^"'\s]{12,})["']/i],
];
export const KEY_BODY = /[A-Za-z0-9+/]{40}/;
export const PLACEHOLDER = /example|xxx|your|change.?me|placeholder|dummy|\*\*\*|<|\$\{|process\.env|…|\.\.\./i;
export const SKIP_FILES =
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock)$|\.(png|jpe?g|gif|ico|webp|svg|woff2?|ttf|eot|pdf|zip|gz|map|min\.js)$/i;

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

// a real secret looks random: letters and digits, no spaces, high entropy
export function looksRandom(value: string): boolean {
  // MY_SERVICE_TOKEN is the name of a variable, not its value
  if (/^[A-Z][A-Z0-9_]*$/.test(value)) return false;
  // GOOGLE_TOKEN = "https://oauth2.googleapis.com/token" names an endpoint; a url is only secret with credentials in it
  if (/^[a-z][\w+.-]*:\/\//i.test(value))
    return /:\/\/[^/\s:@]+:[^/\s@]+@/.test(value) || /[?&](key|token|secret|sig|signature|access_token|api_key|apikey)=/i.test(value);
  // check-db-1523-token: words and numbers joined by dashes, a fixture name rather than a key
  const parts = value.split(/[-_.]/);
  if (parts.length >= 3 && parts.every((p) => p.length <= 8)) return false;
  return value.length >= 16 && /\d/.test(value) && /[a-zA-Z]/.test(value) && !/\s/.test(value) && entropy(value) >= 3.5;
}

export function mask(s: string): string {
  return s.length <= 8 ? '****' : `${s.slice(0, 4)}…${s.slice(-2)}`;
}

export const secrets: Check = {
  id: 'secrets',
  heuristic: true,
  level: 'repo',
  category: 'security',
  async run(ctx) {
    const found: Issue[] = [];
    for (const file of ctx.files) {
      if (SKIP_FILES.test(file) || TEST_RE.test(file) || /(^|\/)\.env\.(example|sample|template|dist)$/.test(file)) continue;
      const text = readText(ctx, file);
      if (!text) continue;
      const markdown = /\.(md|mdx|txt|rst)$/i.test(file);
      const lines = text.split('\n');
      lines.forEach((line, i) => {
        for (const [kind, re] of SECRET_PATTERNS) {
          const m = line.match(re);
          if (!m) continue;
          const value = m[1] ?? m[0];
          if (kind === 'hardcoded secret' && (markdown || PLACEHOLDER.test(value) || !looksRandom(value))) continue;
          // a header alone is a placeholder or a format check; a real key has its base64 body right after
          if (kind === 'private key' && !KEY_BODY.test(line.slice(line.indexOf('KEY-----') + 8) + (lines[i + 1] ?? ''))) continue;
          found.push({ message: `${kind} (${mask(value)})`, file: `${file}:${i + 1}` });
          break;
        }
      });
    }
    if (!found.length) return { status: 'ok', summary: 'No secrets in code' };
    const strong = found.filter((f) => !f.message.startsWith('hardcoded secret'));
    const status: Status = strong.length ? 'error' : 'warn';
    return {
      status,
      summary: `${plural(found.length, 'possible secret')} in code`,
      issues: found,
      advice: `Move secrets to environment variables and rotate them, starting with ${found[0].file}`,
      minutes: 10 + found.length * 5,
      score: status === 'error' ? 0 : 0.5,
    };
  },
};

export const NODE_PIN = ['.nvmrc', '.node-version', '.tool-versions'];

// libraries often turn lockfiles off so their tests run against what users will install
function noLockfileOnPurpose(ctx: Context): boolean {
  try {
    return /^\s*package-lock\s*=\s*false/m.test(readFileSync(join(ctx.root, '.npmrc'), 'utf8'));
  } catch {
    return false;
  }
}

export const lockfile: Check = {
  id: 'lockfile',
  level: 'project',
  category: 'security',
  async run(ctx) {
    if (!ctx.pkg) return { status: 'skip', summary: 'No package.json' };
    const issues: Issue[] = [];
    let status: Status = 'ok';
    let advice: string | undefined;
    let command: string | undefined;
    let score = 1;

    const hasDeps = Object.keys(allDeps(ctx.pkg)).length > 0;
    if (ctx.lockfiles.length > 1) {
      status = 'error';
      issues.push({ message: `several lockfiles: ${ctx.lockfiles.join(', ')}` });
      const extra = extraLockfiles(ctx.lockfiles, ctx.pm);
      advice = `Keep one package manager: delete ${(extra.length ? extra : ctx.lockfiles.slice(1)).join(', ')}`;
      score = 0;
    } else if (hasDeps && !ctx.lockfiles.length && !noLockfileOnPurpose(ctx)) {
      status = 'warn';
      issues.push({ message: 'No lockfile' });
      advice = 'Commit a lockfile so installs are reproducible';
      command = ctx.pm === 'npm' ? 'npm install' : `${ctx.pm} install`;
      score = 0.4;
    } else if (ctx.git && ctx.lockfiles.length && !ctx.tracked.has(ctx.lockfiles[0])) {
      status = 'warn';
      issues.push({ message: `${ctx.lockfiles[0]} is not committed` });
      advice = `Commit ${ctx.lockfiles[0]}`;
      score = 0.5;
    }

    const pinned = NODE_PIN.some((f) => existsSync(join(ctx.root, f))) || ctx.pkg.engines?.node || ctx.pkg.volta;
    if (!pinned) {
      issues.push({ message: 'Node version is not pinned' });
      if (status === 'ok') {
        status = 'warn';
        advice = 'Pin the Node version (.nvmrc or "engines")';
        command = 'node -v > .nvmrc';
        score = 0.8;
      }
    }

    if (status === 'ok') return { status, summary: 'Lockfile and Node version in place' };
    return { status, summary: issues.map((i) => i.message).join('; '), issues, advice, command, minutes: 3, score };
  },
};
