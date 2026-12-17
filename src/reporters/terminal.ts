import pc from 'picocolors';
import type { Report } from '../doctor.js';
import type { CheckOutcome, Level } from '../types.js';

const LEVEL_NAMES: Record<Level, string> = { project: 'Project', repo: 'Repository', machine: 'Machine' };
const MAX_ISSUES = 8;

function colorFor(score: number) {
  return score >= 80 ? pc.green : score >= 60 ? pc.yellow : pc.red;
}

function bar(score: number, width = 30): string {
  const filled = Math.round((score / 100) * width);
  return colorFor(score)('━'.repeat(filled)) + pc.dim('─'.repeat(width - filled));
}

function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function icon(o: CheckOutcome): string {
  if (o.status === 'ok') return pc.green('✓');
  if (o.status === 'warn') return pc.yellow('⚠');
  if (o.status === 'error') return pc.red('✗');
  return pc.dim('-');
}

function line(o: CheckOutcome, verbose: boolean): string[] {
  const text = o.status === 'skip' ? pc.dim(o.summary) : o.summary;
  const out = [`    ${icon(o)} ${text}${verbose ? pc.dim(`  ${o.ms}ms`) : ''}`];
  const redundant = o.issues?.length === 1 && o.summary.includes(o.issues[0].message);
  if (verbose && o.issues?.length && !redundant) {
    for (const issue of o.issues.slice(0, MAX_ISSUES)) {
      out.push(pc.dim(`        ${issue.file ? `${issue.file}  ` : ''}${issue.message}`));
    }
    if (o.issues.length > MAX_ISSUES) out.push(pc.dim(`        … and ${o.issues.length - MAX_ISSUES} more (--json for all)`));
  }
  return out;
}

export function renderTerminal(report: Report, opts: { verbose?: boolean; top?: number } = {}): string {
  const verbose = Boolean(opts.verbose);
  const top = opts.top ?? 5;
  const out: string[] = [''];

  const stack = report.stack.length ? pc.dim(` (${report.stack.join(', ')})`) : '';
  out.push(`  ${pc.bold('🩺 RepoDoctor')}  ${report.name}${stack}`, '');
  for (const note of report.notes) out.push(pc.dim(`  ${note}`), '');
  out.push(`  ${pc.bold('Health')}  ${colorFor(report.score)(pc.bold(`${report.score}/100`))}  ${bar(report.score)}`, '');

  for (const level of Object.keys(LEVEL_NAMES) as Level[]) {
    const score = report.levels[level];
    if (score == null) continue;
    out.push(`  ${pc.bold(LEVEL_NAMES[level])}  ${colorFor(score)(`${score}/100`)}`);
    const checks = report.checks.filter((o) => o.level === level && (verbose || o.status !== 'skip'));
    for (const o of checks) out.push(...line(o, verbose));
    out.push('');
  }

  const recs = report.recommendations.slice(0, top);
  if (recs.length) {
    out.push(`  ${pc.bold('Recommendations')}`);
    recs.forEach((r, i) => {
      const gain = r.gain >= 1 ? pc.green(`  +${Math.round(r.gain)}`) : '';
      out.push(`    ${i + 1}. ${r.text}${gain}`);
      for (const cmd of r.command?.split('\n') ?? []) out.push(`       ${pc.cyan(`$ ${cmd}`)}`);
    });
    const rest = report.recommendations.length - recs.length;
    if (rest > 0) out.push(pc.dim(`    … ${rest} more, run with --all`));
    out.push('');
    out.push(`  Estimated cleanup: ${pc.bold(duration(report.minutes))}`);
  } else {
    out.push(`  ${pc.green('Nothing to fix. Nice.')}`);
  }
  out.push(pc.dim(`  checked in ${(report.ms / 1000).toFixed(1)}s`), '');
  return out.join('\n');
}
