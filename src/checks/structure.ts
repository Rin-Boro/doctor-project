import { existsSync } from 'node:fs';
import { join } from 'node:path';
import madge from 'madge';
import { sourceFiles, TEST_RE } from '../context.js';
import { jscpd, knip } from '../engines.js';
import type { Check } from '../types.js';
import { plural } from '../util.js';

const EXCLUDE = [/node_modules/, /(^|[\\/])(dist|build|out|coverage|\.next|\.nuxt)[\\/]/, /\.d\.ts$/];

export const circular: Check = {
  id: 'circular',
  level: 'project',
  category: 'structure',
  async run(ctx) {
    const files = sourceFiles(ctx);
    if (!files.length) return { status: 'skip', summary: 'No source files' };

    const base = existsSync(join(ctx.root, 'src')) ? join(ctx.root, 'src') : ctx.root;
    const tsConfig = join(ctx.root, 'tsconfig.json');
    // type-only imports are erased at compile time, so they can't form a runtime cycle
    const detective = { skipTypeImports: true };
    let cycles: string[][];
    try {
      const res = await madge(base, {
        baseDir: ctx.root,
        fileExtensions: ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts'],
        excludeRegExp: EXCLUDE,
        tsConfig: existsSync(tsConfig) ? tsConfig : undefined,
        detectiveOptions: { ts: detective, tsx: detective, es6: detective },
      });
      cycles = res.circular();
    } catch {
      return { status: 'skip', summary: 'Could not build the import graph' };
    }

    if (!cycles.length) return { status: 'ok', summary: 'No circular dependencies' };
    const show = (c: string[]) => [...c, c[0]].map((f) => f.replace(/\\/g, '/')).join(' → ');
    const shortest = [...cycles].sort((a, b) => a.length - b.length)[0];
    return {
      status: 'error',
      summary: plural(cycles.length, 'circular dependency'),
      issues: cycles.map((c) => ({ message: show(c) })),
      advice: `Fix circular dependency: ${show(shortest)}`,
      minutes: cycles.length * 15,
      score: Math.max(0, 1 - cycles.length * 0.25),
    };
  },
};

export const duplicates: Check = {
  id: 'duplicates',
  level: 'project',
  category: 'structure',
  async run(ctx) {
    if (!sourceFiles(ctx).length) return { status: 'skip', summary: 'No source files' };
    const report = await jscpd(ctx);
    if (!report) return { status: 'skip', summary: 'Could not scan for duplicates' };

    const pct = Math.round(report.percentage * 10) / 10;
    if (!report.clones.length) return { status: 'ok', summary: 'No duplicated code' };
    const status = pct >= 5 ? 'error' : pct >= 2 ? 'warn' : 'ok';
    const biggest = [...report.clones].sort((a, b) => b.lines - a.lines)[0];
    return {
      status,
      summary: `${plural(report.clones.length, 'duplicated block')} (${pct}% of code)`,
      issues: report.clones.map((c) => ({ message: `${c.lines} lines: ${c.a} ↔ ${c.b}` })),
      advice: status === 'ok' ? undefined : `Extract duplicated code, starting with ${biggest.a} ↔ ${biggest.b}`,
      minutes: status === 'ok' ? 0 : Math.min(60, report.clones.length * 5),
      score: Math.max(0, 1 - pct / 10),
    };
  },
};

export const deadCode: Check = {
  id: 'dead-code',
  level: 'project',
  category: 'structure',
  async run(ctx) {
    if (!ctx.pkg || !sourceFiles(ctx).length) return { status: 'skip', summary: 'No source files' };
    const report = await knip(ctx);
    if (!report) return { status: 'skip', summary: 'Could not analyze unused code' };

    const files = report.files.filter((f) => !TEST_RE.test(f));
    const exports = report.exports;
    if (!files.length && !exports.length) return { status: 'ok', summary: 'No unused files or exports' };

    const parts = [files.length && plural(files.length, 'unused file'), exports.length && plural(exports.length, 'unused export')].filter(
      Boolean,
    );
    return {
      status: files.length ? 'warn' : 'ok',
      summary: parts.join(', '),
      issues: [
        ...files.map((f) => ({ message: 'unused file', file: f })),
        ...exports.map((e) => ({ message: `unused export ${e.name}`, file: e.file })),
      ],
      advice: files.length ? `Delete ${plural(files.length, 'unused file')} (npx knip --fix to clean up)` : undefined,
      minutes: files.length ? 3 + files.length : 0,
      score: Math.max(0, 1 - files.length * 0.05 - exports.length * 0.01),
    };
  },
};
