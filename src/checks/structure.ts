import { installed, sourceFiles, TEST_RE } from '../context.js';
import { importGraph, jscpd, knip } from '../engines.js';
import type { Check } from '../types.js';
import { plural } from '../util.js';

export const circular: Check = {
  id: 'circular',
  level: 'project',
  category: 'structure',
  async run(ctx) {
    const files = sourceFiles(ctx);
    if (!files.length) return { status: 'skip', summary: 'No source files' };

    const graph = await importGraph(ctx);
    if (!graph) return { status: 'skip', summary: 'Could not build the import graph' };
    const cycles = graph.cycles;

    if (!cycles.length) return { status: 'ok', summary: 'No circular dependencies' };
    const show = (c: string[]) => [...c, c[0]].join(' → ');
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
    // a couple of copies in a small project make a big percentage, not a big problem
    const status = pct >= 5 && report.clones.length >= 5 ? 'error' : pct >= 2 ? 'warn' : 'ok';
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
    if (!installed(ctx))
      return {
        status: 'skip',
        summary: 'Install dependencies to check this: without them configs and plugins can’t be read and everything looks unused',
      };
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
        ...exports.map((e) => ({ message: `unused export ${e.name}`, file: e.line ? `${e.file}:${e.line}` : e.file })),
      ],
      advice: files.length ? `Delete ${plural(files.length, 'unused file')}` : undefined,
      // a handful is easy to look over before deleting; a long list goes through knip
      command: !files.length
        ? undefined
        : files.length <= 3
          ? `${ctx.git ? 'git rm' : 'rm'} ${files.join(' ')}`
          : 'npx knip --fix --fix-type files --allow-remove-files',
      minutes: files.length ? 3 + files.length : 0,
      score: Math.max(0, 1 - files.length * 0.05 - exports.length * 0.01),
    };
  },
};
