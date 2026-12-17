import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { allDeps, sourceFiles, TEST_RE, type Context } from '../context.js';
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

function compilerOptions(file: string, root: string, depth = 0): Options {
  const json = parseJsonc(readFileSync(file, 'utf8'));
  if (!json || depth > 5) return {};
  let base: Options = {};
  const exts = Array.isArray(json.extends) ? json.extends : json.extends ? [json.extends] : [];
  for (const ext of exts) {
    const p = resolveExtends(file, ext, root);
    if (p) base = { ...base, ...compilerOptions(p, root, depth + 1) };
  }
  return { ...base, ...json.compilerOptions };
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
    const configs = ctx.files.filter((f) => /(^|\/)tsconfig\.json$/.test(f));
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
    for (const rel of configs) {
      const opts = compilerOptions(join(ctx.root, rel), ctx.root);
      const off = ['strictNullChecks', 'noImplicitAny', 'strictFunctionTypes'].filter((k) => opts[k] === false);
      if (opts.strict !== true) loose.push(rel);
      else if (off.length) partial.push(`${rel} (${off.join(', ')} off)`);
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

const ESLINT_FILES = ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts']
  .map((e) => `eslint.config.${e}`)
  .concat(['.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yml', '.eslintrc.yaml']);

export const lint: Check = {
  id: 'lint',
  level: 'project',
  category: 'types',
  async run(ctx) {
    if (!sourceFiles(ctx).length) return { status: 'skip', summary: 'No source files' };
    if (hasAny(ctx, ESLINT_FILES) || ctx.pkg?.eslintConfig) return { status: 'ok', summary: 'ESLint configured' };
    if (hasAny(ctx, ['biome.json', 'biome.jsonc'])) return { status: 'ok', summary: 'Biome configured' };
    if (hasAny(ctx, ['.oxlintrc.json']) || 'oxlint' in allDeps(ctx.pkg)) return { status: 'ok', summary: 'Oxlint configured' };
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
    if (prettier || ctx.pkg?.prettier || 'prettier' in allDeps(ctx.pkg)) return { status: 'ok', summary: 'Prettier configured' };
    if (hasAny(ctx, ['biome.json', 'biome.jsonc', '.dprint.json', 'dprint.json'])) return { status: 'ok', summary: 'Formatter configured' };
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
    const script = ctx.pkg?.scripts?.test ?? '';
    const placeholder = !script || script.includes('no test specified');
    const runner =
      RUNNERS.find((r) => r in allDeps(ctx.pkg)) ?? (/node --test|bun test|deno test/.test(script) ? script.split(' ')[0] : undefined);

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
        advice: 'Add a "test" script to package.json so CI and teammates can run the tests',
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
