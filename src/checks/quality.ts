import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { installed, manifests, projectDeps, sourceFiles, TEST_RE, type Context } from '../context.js';
import type { Check } from '../types.js';
import { addDevCmd } from './dependencies.js';
import { list, parseJsonc, plural } from '../util.js';

type Options = Record<string, unknown>;

function resolveExtends(from: string, ext: string, root: string): string | null {
  if (ext.startsWith('.')) {
    const p = join(dirname(from), ext);
    return existsSync(p) ? p : existsSync(`${p}.json`) ? `${p}.json` : null;
  }
  const req = createRequire(join(root, 'package.json'));
  for (const candidate of [ext, `${ext}.json`, `${ext}/tsconfig.json`]) {
    try {
      return req.resolve(candidate);
    } catch {}
  }
  return null;
}

// missing: an extended config that couldn't be found, e.g. a shared tsconfig package before install
function compilerOptions(file: string, root: string, depth = 0): { opts: Options; missing?: string } {
  const json = parseJsonc(readFileSync(file, 'utf8'));
  if (!json || depth > 5) return { opts: {} };
  let base: Options = {};
  let missing: string | undefined;
  const exts = Array.isArray(json.extends) ? json.extends : json.extends ? [json.extends] : [];
  for (const ext of exts) {
    const p = resolveExtends(file, ext, root);
    if (!p) {
      missing ??= ext;
      continue;
    }
    const inner = compilerOptions(p, root, depth + 1);
    base = { ...base, ...inner.opts };
    missing ??= inner.missing;
  }
  return { opts: { ...base, ...json.compilerOptions }, missing };
}

export const typescript: Check = {
  id: 'typescript',
  level: 'project',
  category: 'types',
  async run(ctx) {
    const src = sourceFiles(ctx);
    if (!src.length) return { status: 'skip', summary: 'No source files' };
    if (!ctx.typescript) {
      return {
        status: 'warn',
        summary: 'TypeScript not configured',
        advice: 'Add TypeScript, or at least // @ts-check with JSDoc types',
        command: 'npx tsc --init',
        minutes: 30,
        score: 0.4,
      };
    }
    let configs = ctx.files.filter((f) => /(^|\/)tsconfig\.json$/.test(f));
    // JS projects type-checked through jsconfig.json (SvelteKit, Vite templates)
    if (!configs.length) configs = ctx.files.filter((f) => /(^|\/)jsconfig\.json$/.test(f));
    if (!configs.length) {
      return {
        status: 'warn',
        summary: 'TypeScript used but no tsconfig.json',
        command: 'npx tsc --init',
        advice: 'Add tsconfig.json',
        minutes: 5,
        score: 0.5,
      };
    }

    const loose: string[] = [];
    const partial: string[] = [];
    const unknown: { file: string; ext: string }[] = [];
    for (const rel of configs) {
      const { opts, missing } = compilerOptions(join(ctx.root, rel), ctx.root);
      const off = ['strictNullChecks', 'noImplicitAny', 'strictFunctionTypes'].filter((k) => opts[k] === false);
      if (opts.strict === undefined && missing) unknown.push({ file: rel, ext: missing });
      else if (opts.strict !== true) loose.push(rel);
      else if (off.length) partial.push(`${rel} (${off.join(', ')} off)`);
    }
    if (unknown.length === configs.length) {
      return {
        status: 'skip',
        // a package before install, or a generated file like .svelte-kit/tsconfig.json before the first build
        summary: `Can't read TypeScript settings: ${unknown[0].file} extends ${unknown[0].ext}, which isn't there${installed(ctx) ? ' yet' : ' (install dependencies first)'}`,
      };
    }
    const where = (files: string[]) => (configs.length > 1 ? ` in ${list(files)}` : '');
    if (loose.length) {
      return {
        status: 'warn',
        summary: `TypeScript strict mode is off${where(loose)}`,
        issues: loose.map((f) => ({ message: 'strict is off', file: f })),
        advice: `Enable "strict": true in ${list(loose)}`,
        minutes: 30 * loose.length,
        score: 0.3 + 0.5 * (1 - loose.length / configs.length),
      };
    }
    if (partial.length) {
      return {
        status: 'warn',
        summary: `TypeScript strict, but some checks disabled${where(partial)}`,
        issues: partial.map((f) => ({ message: f })),
        advice: `Re-enable strict checks in ${list(partial)}`,
        minutes: 20,
        score: 0.6,
      };
    }
    return { status: 'ok', summary: 'TypeScript strict mode' };
  },
};

function hasAny(ctx: Context, names: string[]): string | undefined {
  return names.find((n) => existsSync(join(ctx.root, n)));
}

// in a monorepo each app may carry its own config
function anywhere(ctx: Context, names: string[]): boolean {
  if (hasAny(ctx, names)) return true;
  if (!ctx.monorepo) return false;
  const set = new Set(names);
  return ctx.files.some((f) => set.has(f.slice(f.lastIndexOf('/') + 1)) && !f.includes('node_modules/'));
}

// xo and standard lint and enforce formatting in one go
function styleLinter(ctx: Context): string | undefined {
  const deps = projectDeps(ctx);
  if ('xo' in deps || ctx.pkg?.xo) return 'xo';
  if ('standard' in deps || 'ts-standard' in deps) return 'standard';
  return undefined;
}

const ESLINT_FILES = ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts']
  .map((e) => `eslint.config.${e}`)
  .concat(['.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yml', '.eslintrc.yaml']);

export const lint: Check = {
  id: 'lint',
  level: 'project',
  category: 'types',
  async run(ctx) {
    if (!sourceFiles(ctx).length) return { status: 'skip', summary: 'No source files' };
    const deps = projectDeps(ctx);
    if (anywhere(ctx, ESLINT_FILES) || ctx.pkg?.eslintConfig) return { status: 'ok', summary: 'ESLint configured' };
    if (anywhere(ctx, ['biome.json', 'biome.jsonc']) || '@biomejs/biome' in deps) return { status: 'ok', summary: 'Biome configured' };
    if (anywhere(ctx, ['.oxlintrc.json']) || 'oxlint' in deps) return { status: 'ok', summary: 'Oxlint configured' };
    const style = styleLinter(ctx);
    if (style) return { status: 'ok', summary: `${style} configured` };
    if (ctx.frameworks.includes('next') && Object.values(ctx.pkg?.scripts ?? {}).some((s) => s.includes('next lint'))) {
      return { status: 'ok', summary: 'Next.js lint configured' };
    }
    return {
      status: 'error',
      summary: 'No linter configured',
      advice: 'Add a linter',
      command: 'npm init @eslint/config@latest',
      minutes: 10,
    };
  },
};

export const formatter: Check = {
  id: 'formatter',
  level: 'project',
  category: 'types',
  async run(ctx) {
    if (!sourceFiles(ctx).length) return { status: 'skip', summary: 'No source files' };
    const prettier = hasAny(ctx, [
      '.prettierrc',
      '.prettierrc.json',
      '.prettierrc.js',
      '.prettierrc.cjs',
      '.prettierrc.mjs',
      '.prettierrc.yml',
      '.prettierrc.yaml',
      'prettier.config.js',
      'prettier.config.mjs',
      'prettier.config.cjs',
    ]);
    const deps = projectDeps(ctx);
    if (prettier || ctx.pkg?.prettier || 'prettier' in deps) return { status: 'ok', summary: 'Prettier configured' };
    if (anywhere(ctx, ['biome.json', 'biome.jsonc', '.dprint.json', 'dprint.json']) || '@biomejs/biome' in deps || 'dprint' in deps) {
      return { status: 'ok', summary: 'Formatter configured' };
    }
    const style = styleLinter(ctx);
    if (style) return { status: 'ok', summary: `Formatting enforced by ${style}` };
    if (['@stylistic/eslint-plugin', '@antfu/eslint-config', 'eslint-plugin-format'].some((d) => d in deps)) {
      return { status: 'ok', summary: 'Formatting enforced by ESLint Stylistic' };
    }
    return {
      status: 'warn',
      summary: 'No code formatter',
      advice: 'Add Prettier so formatting stops showing up in diffs',
      command: addDevCmd(ctx, 'prettier'),
      minutes: 5,
    };
  },
};

const RUNNERS = ['vitest', 'jest', 'mocha', 'ava', '@playwright/test', 'cypress', 'uvu', 'tap'];

export const tests: Check = {
  id: 'tests',
  level: 'project',
  category: 'testing',
  async run(ctx) {
    const src = sourceFiles(ctx);
    if (!src.length) return { status: 'skip', summary: 'No source files' };

    const testFiles = src.filter((f) => TEST_RE.test(f) || /^(test|tests)\//.test(f));
    // in a monorepo the tests usually run per workspace
    const scripts = manifests(ctx).map((m) => m.scripts?.test ?? '');
    const script = scripts.find((x) => x && !x.includes('no test specified')) ?? '';
    const placeholder = !script;
    const runner =
      RUNNERS.find((r) => r in projectDeps(ctx)) ?? (/node --test|bun test|deno test/.test(script) ? script.split(' ')[0] : undefined);

    if (!testFiles.length && (!runner || placeholder)) {
      return {
        status: 'error',
        summary: 'No tests configured',
        advice: 'Set up a test runner and write the first test for the most critical module',
        command: addDevCmd(ctx, 'vitest'),
        minutes: 15,
      };
    }
    if (!testFiles.length) {
      return { status: 'warn', summary: `${runner} installed but no test files`, advice: 'Write the first tests', minutes: 15, score: 0.3 };
    }
    if (placeholder) {
      return {
        status: 'warn',
        summary: `${plural(testFiles.length, 'test file')}, but no "test" script`,
        advice: testFiles.some((f) => /_test\.[cm]?[jt]sx?$/.test(f))
          ? 'Add a "test" script that runs `deno test` too, so the Deno tests run in CI'
          : 'Add a "test" script to package.json so CI and teammates can run the tests',
        minutes: 2,
        score: 0.7,
      };
    }
    const ratio = testFiles.length / Math.max(1, src.length - testFiles.length);
    if (ratio < 0.05) {
      return {
        status: 'warn',
        summary: `Few tests: ${plural(testFiles.length, 'test file')} for ${plural(src.length - testFiles.length, 'source file')}`,
        advice: 'Cover the core modules with tests',
        minutes: 30,
        score: 0.6,
      };
    }
    return { status: 'ok', summary: `Tests configured (${plural(testFiles.length, 'test file')})` };
  },
};
