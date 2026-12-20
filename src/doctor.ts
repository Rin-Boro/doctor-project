import { basename } from 'node:path';
import { performance } from 'node:perf_hooks';
import * as apis from './checks/apis.js';
import { decisions } from './repo/decisions.js';
import * as auditChecks from './checks/audit.js';
import * as code from './checks/code.js';
import * as deprecated from './checks/deprecated.js';
import * as deps from './checks/dependencies.js';
import * as hygiene from './checks/hygiene.js';
import * as mediaChecks from './checks/media.js';
import * as measure from './checks/measure.js';
import * as next from './checks/next.js';
import * as nodeChecks from './checks/node.js';
import * as optimize from './checks/optimize.js';
import * as perf from './checks/performance.js';
import * as prisma from './checks/prisma.js';
import * as quality from './checks/quality.js';
import * as security from './checks/security.js';
import * as structure from './checks/structure.js';
import * as supabase from './checks/supabase.js';
import type { Comparison } from './baseline.js';
import { CONFIG_FILE } from './config.js';
import { canIsolate, runIsolated } from './isolate.js';
import { createContext, matcher, type Context } from './context.js';
import * as machine from './machine/checks.js';
import * as repo from './repo/checks.js';
import * as history from './repo/history.js';
import * as layout from './structure/checks.js';
import { checkScore, checkWeight, levelScore, overallScore } from './score.js';
import type { Check, CheckOutcome, Level } from './types.js';

export const CHECKS: Check[] = [
  quality.typescript,
  quality.lint,
  quality.formatter,
  deps.installed,
  deps.outdated,
  deprecated.deprecatedDeps,
  apis.deprecatedApis,
  apis.legacyApis,
  nodeChecks.nodeVersion,
  deps.unused,
  structure.circular,
  structure.deadCode,
  structure.duplicates,
  layout.placement,
  layout.boundaries,
  layout.naming,
  layout.drift,
  code.unlinkedPages,
  hygiene.leftovers,
  hygiene.asyncErrors,
  security.envValidation,
  hygiene.envExample,
  security.lockfile,
  auditChecks.vulnerabilities,
  quality.tests,
  perf.heavyDeps,
  perf.devInDeps,
  perf.bundle,
  perf.bigFiles,
  perf.assets,
  mediaChecks.media,
  code.renderLoopsCheck,
  code.requestsInLoops,
  code.pagination,
  prisma.prismaIndexes,
  supabase.supabaseRls,
  supabase.supabaseKeys,
  supabase.supabaseFunctions,
  supabase.supabaseFkIndexes,
  next.nextPractices,
  optimize.heavyClientImports,
  optimize.barrels,
  optimize.nextFetchCache,
  optimize.memoBreakers,
  optimize.graphqlNPlusOne,
  measure.buildTime,
  measure.testTime,
  measure.devServer,
  repo.gitRepo,
  repo.gitignore,
  security.secrets,
  history.historySecrets,
  repo.committedEnv,
  repo.largeFiles,
  repo.readme,
  decisions,
  repo.license,
  repo.ci,
  history.mergedBranches,
  history.dependencyUpdates,
];

// about the computer, not the project; off in CI where there's nothing to clean up
export const MACHINE_CHECKS: Check[] = [machine.processes, machine.memory, machine.ports];

export interface Recommendation {
  check: string;
  severity: 'error' | 'warn';
  text: string;
  command?: string;
  minutes: number;
  // score points it would bring back
  gain: number;
  heuristic?: boolean;
}

export interface Report {
  name: string;
  root: string;
  stack: string[];
  notes: string[];
  score: number;
  levels: Partial<Record<Level, number | null>>;
  checks: CheckOutcome[];
  recommendations: Recommendation[];
  minutes: number;
  ms: number;
  // set when the project has a baseline to compare with
  baseline?: Comparison;
}

export async function runCheck(check: Check, ctx: Context): Promise<CheckOutcome> {
  const start = performance.now();
  try {
    const result = await check.run(ctx);
    return {
      ...result,
      id: check.id,
      level: check.level,
      category: check.category,
      ms: Math.round(performance.now() - start),
      ...(check.heuristic && { heuristic: true }),
    };
  } catch (err) {
    return {
      id: check.id,
      level: check.level,
      category: check.category,
      status: 'skip',
      summary: `${check.id} failed: ${(err as Error).message}`,
      ms: Math.round(performance.now() - start),
    };
  }
}

// issues the config says to ignore drop out, and the check's score goes up by their share
function applyIgnores(o: CheckOutcome, ctx: Context): CheckOutcome {
  const rule = ctx.config.checks?.[o.id];
  const own = matcher(typeof rule === 'object' ? rule.ignore : undefined);
  if (!o.issues?.length) return o;
  const kept = o.issues.filter((i) => !i.file || !(ctx.ignored(i.file) || own(i.file)));
  const dropped = o.issues.length - kept.length;
  if (!dropped) return o;
  if (!kept.length && (o.status === 'warn' || o.status === 'error')) {
    return { ...o, status: 'ok', summary: `${o.summary} (ignored in config)`, issues: [], advice: undefined, command: undefined, score: 1 };
  }
  const score = o.score ?? { ok: 1, warn: 0.5, error: 0, skip: 1 }[o.status];
  return { ...o, issues: kept, summary: `${o.summary}, ${dropped} ignored`, score: score + (1 - score) * (dropped / o.issues.length) };
}

function recommend(checks: CheckOutcome[]): Recommendation[] {
  const recs = checks
    .filter((o) => (o.status === 'warn' || o.status === 'error') && o.advice)
    .map((o) => ({
      check: o.id,
      severity: o.status as 'error' | 'warn',
      text: o.advice!,
      command: o.command,
      minutes: o.minutes ?? 5,
      gain: Math.round(checkWeight(o, checks) * (1 - checkScore(o)) * 10) / 10,
      ...(o.heuristic && { heuristic: true }),
    }));
  // errors first, then the most points per minute of work
  return recs.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'error' ? -1 : 1;
    return b.gain / b.minutes - a.gain / a.minutes;
  });
}

function stackOf(ctx: Context): string[] {
  const stack = [...ctx.frameworks];
  if (ctx.typescript) stack.push('typescript');
  if (ctx.pkg) stack.push(ctx.pm);
  if (ctx.monorepo) stack.push('monorepo');
  return stack;
}

export async function diagnose(
  root: string,
  opts: { quick?: boolean; checks?: Check[]; machine?: boolean; measure?: boolean } = {},
): Promise<Report> {
  const start = performance.now();
  const ctx = await createContext(root, opts);
  const withMachine = opts.machine ?? !process.env.CI;
  const all = opts.checks ?? [...CHECKS, ...(withMachine ? MACHINE_CHECKS : [])];
  const off = (c: Check) => ctx.config.checks?.[c.id] === 'off';
  const selected = all.filter((c) => !(ctx.quick && c.slow) && (opts.measure || !c.measure) && !off(c));
  const regular = selected.filter((c) => !c.measure);
  // the built-in list goes through a watched worker; a hung check costs one line in the report, not the whole run
  const checks =
    !opts.checks && canIsolate()
      ? await runIsolated(
          root,
          regular.map((c) => c.id),
          { quick: ctx.quick, meta: (id) => regular.find((c) => c.id === id)! },
        )
      : await Promise.all(regular.map((c) => runCheck(c, ctx)));
  // one at a time and after everything else, so nothing competes with them for CPU
  for (const c of selected.filter((c) => c.measure)) checks.push(await runCheck(c, ctx));
  for (const c of all.filter(off)) {
    checks.push({ id: c.id, level: c.level, category: c.category, status: 'skip', summary: `${c.id}: turned off in config`, ms: 0 });
  }
  checks.forEach((o, i) => (checks[i] = applyIgnores(o, ctx)));

  const levels = {
    project: levelScore('project', checks),
    repo: levelScore('repo', checks),
    machine: levelScore('machine', checks),
  };
  const recommendations = recommend(checks);
  const notes: string[] = [];
  if (ctx.configError) notes.push(`${ctx.configError}, so it was not used.`);
  const known = new Set([...CHECKS, ...MACHINE_CHECKS].map((c) => c.id));
  const unknown = Object.keys(ctx.config.checks ?? {}).filter((id) => !known.has(id));
  if (unknown.length) notes.push(`Unknown checks in ${CONFIG_FILE}: ${unknown.join(', ')}.`);
  if (levels.project == null) notes.push('No package.json or JS/TS sources found, so only repository checks apply.');
  return {
    name: ctx.pkg?.name ?? basename(root),
    root,
    stack: stackOf(ctx),
    notes,
    score: overallScore(levels),
    levels,
    checks,
    recommendations,
    minutes: recommendations.reduce((s, r) => s + r.minutes, 0),
    ms: Math.round(performance.now() - start),
  };
}
