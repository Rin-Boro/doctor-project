import pc from 'picocolors';
import type { Diff } from '../diff.js';
import type { Comparison } from '../baseline.js';
import type { Report } from '../doctor.js';
import type { Trend } from '../history.js';
import type { CheckOutcome, Level } from '../types.js';
import type { Workspace } from '../workspace.js';
import { count, GUESS, t, tr } from '../i18n.js';

const LEVEL_NAMES: Record<Level, string> = { project: 'Project', repo: 'Repository', machine: 'Machine' };
const levelName = (l: Level) => t(LEVEL_NAMES[l]);
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}${t('s')}`;
const MAX_ISSUES = 8;

function colorFor(score: number) {
  return score >= 80 ? pc.green : score >= 60 ? pc.yellow : pc.red;
}

function bar(score: number, width = 30): string {
  const filled = Math.round((score / 100) * width);
  return colorFor(score)('━'.repeat(filled)) + pc.dim('─'.repeat(width - filled));
}

export function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} ${t('min')}`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} ${t('h')} ${m} ${t('min')}` : `${h} ${t('h')}`;
}

function icon(o: CheckOutcome): string {
  if (o.status === 'ok') return pc.green('✓');
  if (o.status === 'warn') return pc.yellow('⚠');
  if (o.status === 'error') return pc.red('✗');
  return pc.dim('-');
}

function line(o: CheckOutcome, verbose: boolean): string[] {
  const text = o.status === 'skip' ? pc.dim(tr(o.summary)) : tr(o.summary);
  const guess = o.heuristic && (o.status === 'warn' || o.status === 'error') ? pc.dim(' ≈') : '';
  const out = [`    ${icon(o)} ${text}${guess}${verbose ? pc.dim(`  ${o.ms}ms`) : ''}`];
  const redundant = o.issues?.length === 1 && o.summary.includes(o.issues[0].message);
  if (verbose && o.issues?.length && !redundant) {
    for (const issue of o.issues.slice(0, MAX_ISSUES)) {
      out.push(pc.dim(`        ${issue.file ? `${issue.file}  ` : ''}${tr(issue.message)}`));
    }
    if (o.issues.length > MAX_ISSUES) out.push(pc.dim(`        … ${t('and {n} more', { n: o.issues.length - MAX_ISSUES })} (--json)`));
  }
  return out;
}

function change(d: number): string {
  return d > 0 ? pc.green(`↑ ${d}`) : d < 0 ? pc.red(`↓ ${-d}`) : pc.dim(t('no change'));
}

function baselineLines(b: Comparison): string[] {
  const head = `  ${pc.bold(t('Since baseline'))} ${pc.dim(`(${b.since})`)}  ${b.added.length ? pc.red(count(b.added.length, 'new')) : pc.green(t('nothing new'))}, ${b.fixed ? pc.green(count(b.fixed, 'fixed')) : count(0, 'fixed')}, ${count(b.known, 'known')}`;
  const out = [head];
  for (const a of b.added.slice(0, 10)) {
    out.push(
      `    ${pc.red('+')} ${a.issue ? `${a.issue.file ? `${a.issue.file}  ` : ''}${tr(a.issue.message)}` : tr(a.summary)} ${pc.dim(`(${a.check})`)}`,
    );
  }
  if (b.added.length > 10) out.push(pc.dim(`    … ${t('and {n} more', { n: b.added.length - 10 })}`));
  return [...out, ''];
}

export function renderTerminal(report: Report, opts: { verbose?: boolean; top?: number; trend?: Trend | null } = {}): string {
  const verbose = Boolean(opts.verbose);
  const top = opts.top ?? 5;
  const out: string[] = [''];

  const stack = report.stack.length ? pc.dim(` (${report.stack.join(', ')})`) : '';
  out.push(`  ${pc.bold('🩺 Doctor Project')}  ${report.name}${stack}`, '');
  for (const note of report.notes) out.push(pc.dim(`  ${tr(note)}`), '');
  const trend = opts.trend ? `  ${change(opts.trend.delta)} ${pc.dim(`${t('since')} ${opts.trend.since}`)}` : '';
  out.push(`  ${pc.bold(t('Health'))}  ${colorFor(report.score)(pc.bold(`${report.score}/100`))}  ${bar(report.score)}${trend}`, '');
  if (report.baseline) out.push(...baselineLines(report.baseline));

  for (const level of Object.keys(LEVEL_NAMES) as Level[]) {
    const score = report.levels[level];
    if (score == null) continue;
    out.push(`  ${pc.bold(levelName(level))}  ${colorFor(score)(`${score}/100`)}`);
    const checks = report.checks.filter((o) => o.level === level && (verbose || o.status !== 'skip'));
    for (const o of checks) out.push(...line(o, verbose));
    out.push('');
  }

  const recs = report.recommendations.slice(0, top);
  if (recs.length) {
    out.push(`  ${pc.bold(t('Recommendations'))}`);
    recs.forEach((r, i) => {
      const gain = r.gain >= 1 ? pc.green(`  +${Math.round(r.gain)}`) : '';
      out.push(`    ${i + 1}. ${tr(r.text)}${r.heuristic ? pc.dim(' ≈') : ''}${gain}`);
      for (const cmd of r.command?.split('\n') ?? []) out.push(`       ${pc.cyan(`$ ${cmd}`)}`);
    });
    const rest = report.recommendations.length - recs.length;
    if (rest > 0) out.push(pc.dim(`    … ${rest} ${t('more, run with --all')}`));
    out.push('');
    out.push(`  ${t('Estimated cleanup')}: ${pc.bold(duration(report.minutes))}`);
  } else {
    out.push(`  ${pc.green(t('Nothing to fix. Nice.'))}`);
  }
  if (report.checks.some((c) => c.heuristic && (c.status === 'warn' || c.status === 'error'))) out.push(pc.dim(`  ≈ ${t(GUESS)}`));
  out.push(pc.dim(`  ${t('checked in')} ${secs(report.ms)}`), '');
  return out.join('\n');
}

export function renderDiff(d: Diff): string {
  const out: string[] = ['', `  ${pc.bold('🩺 Doctor Project')}  ${d.after.name} ${pc.dim(`${t('compared with')} ${d.base}`)}`, ''];
  out.push(`  ${pc.bold(t('Health'))}  ${d.before.score} → ${colorFor(d.after.score)(pc.bold(String(d.after.score)))}  ${change(d.delta)}`);
  for (const level of Object.keys(LEVEL_NAMES) as Level[]) {
    const a = d.before.levels[level];
    const b = d.after.levels[level];
    if (a == null || b == null) continue;
    out.push(`  ${levelName(level).padEnd(12)}  ${a} → ${b}  ${b !== a ? change(b - a) : ''}`);
  }
  out.push('');
  if (d.worse.length) {
    out.push(`  ${pc.bold(t('Got worse'))}`);
    for (const c of d.worse) out.push(`    ${icon(c.after)} ${tr(c.after.summary)} ${pc.dim(`(${t('was')}: ${tr(c.before.summary)})`)}`);
    out.push('');
  }
  if (d.added.length) {
    out.push(`  ${pc.bold(`${t('New issues')} (${d.added.length})`)}`);
    for (const i of d.added.slice(0, MAX_ISSUES)) out.push(`    ${pc.red('+')} ${i.file ? `${i.file}  ` : ''}${i.message}`);
    if (d.added.length > MAX_ISSUES) out.push(pc.dim(`    … ${t('and {n} more', { n: d.added.length - MAX_ISSUES })} (--json)`));
    out.push('');
  }
  if (d.better.length || d.fixed.length) {
    out.push(`  ${pc.bold(t('Got better'))}`);
    for (const c of d.better) out.push(`    ${icon(c.after)} ${tr(c.after.summary)} ${pc.dim(`(${t('was')}: ${tr(c.before.summary)})`)}`);
    if (d.fixed.length) out.push(`    ${pc.green('−')} ${count(d.fixed.length, 'issue fixed')}`);
    out.push('');
  }
  if (!d.worse.length && !d.added.length && !d.better.length && !d.fixed.length)
    out.push(`  ${pc.dim(`${t('No changes in health')}.`)}`, '');
  return out.join('\n');
}

export function renderWorkspace(ws: Workspace, opts: { reports?: string } = {}): string {
  const out: string[] = ['', `  ${pc.bold('🩺 Doctor Project')}  ${ws.root} ${pc.dim(`(${count(ws.projects.length, 'project')})`)}`, ''];
  const width = Math.max(...ws.projects.map((p) => p.path.length), 7);
  const cell = (n: number | null | undefined) => (n == null ? pc.dim('  –') : colorFor(n)(String(n).padStart(3)));
  out.push(pc.dim(`    ${t('Project').padEnd(width)}  ${t('Health')}  ${t('Code')}  ${t('Repo')}  ${t('Top problem')}`));
  for (const p of [...ws.projects].sort((a, b) => a.report.score - b.report.score)) {
    const r = p.report;
    const top = tr(r.recommendations[0]?.text) || t('nothing to fix');
    const name = p.copyOf ? `${p.path}${pc.dim('*')}` : p.path;
    const pad = ' '.repeat(Math.max(0, width - p.path.length - (p.copyOf ? 1 : 0)));
    out.push(
      `    ${name}${pad}    ${cell(r.score)}   ${cell(r.levels.project)}   ${cell(r.levels.repo)}  ${pc.dim(top.length > 70 ? `${top.slice(0, 69)}…` : top)}`,
    );
  }
  const copies = ws.projects.filter((p) => p.copyOf);
  if (copies.length)
    out.push(
      pc.dim(`    * ${t('a clone of')} ${copies.map((c) => `${c.copyOf} (${c.path})`).join(', ')}: ${t('left out of the shared counts')}`),
    );
  out.push('');

  const counted = ws.projects.filter((p) => !p.copyOf).length;
  if (ws.vulnerable.length) {
    out.push(`  ${pc.bold(t('Vulnerable packages'))} ${pc.dim(t('critical and high, one upgrade each fixes every project'))}`);
    for (const v of ws.vulnerable.slice(0, 8)) {
      const sev = v.severity === 'critical' ? pc.red(v.severity) : pc.yellow(v.severity);
      out.push(`    ${sev.padEnd(18)} ${v.name.padEnd(24)} ${pc.dim(`${v.projects.length}/${counted}: ${v.projects.join(', ')}`)}`);
    }
    if (ws.vulnerable.length > 8) out.push(pc.dim(`    … ${t('and {n} more', { n: ws.vulnerable.length - 8 })}`));
    out.push('');
  }
  if (ws.shared.length) {
    out.push(`  ${pc.bold(t('In several projects'))} ${pc.dim(t('one decision for all of them'))}`);
    for (const s of ws.shared.slice(0, 12)) {
      const mark = s.status === 'error' ? pc.red('✗') : pc.yellow('⚠');
      out.push(`    ${mark} ${pc.dim(`${s.projects.length}/${counted}`)}  ${tr(s.summary)} ${pc.dim(`(${s.check})`)}`);
    }
    if (ws.shared.length > 12) out.push(pc.dim(`    … ${t('and {n} more', { n: ws.shared.length - 12 })}`));
    out.push('');
  }
  if (ws.skipped.length) {
    const why = new Map<string, number>();
    for (const s of ws.skipped) why.set(s.why, (why.get(s.why) ?? 0) + 1);
    out.push(pc.dim(`  ${t('Skipped')}: ${[...why].map(([w, n]) => count(n, w)).join(', ')}`));
  }
  out.push(
    pc.dim(
      opts.reports
        ? `  ${t('Reports for each project')}: ${opts.reports}`
        : `  ${t('Details per project: doctor-project <dir>/<project>, or --html for one page each')}`,
    ),
  );
  out.push(pc.dim(`  ${t('checked in')} ${secs(ws.ms)}`), '');
  return out.join('\n');
}

// checks run side by side, so these add up to more than the total
export function renderTimings(report: Report): string {
  const list = [...report.checks].sort((a, b) => b.ms - a.ms).filter((c) => c.ms >= 100);
  const out = [`  ${pc.bold(t('Timings'))} ${pc.dim(`${t('checks run side by side')}; ${secs(report.ms)} ${t('in all')}`)}`];
  for (const c of list.slice(0, 15)) {
    const s = (c.ms / 1000).toFixed(1).padStart(6);
    out.push(`    ${c.ms > 10_000 ? pc.yellow(s) : s}${t('s')}  ${c.id}`);
  }
  return [...out, ''].join('\n');
}
