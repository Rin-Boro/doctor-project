import type { Diff } from '../diff.js';
import type { Recommendation, Report } from '../doctor.js';
import { count, GUESS, t, tr } from '../i18n.js';
import type { CheckOutcome, Level } from '../types.js';

// the action finds its own comment by this line and edits it instead of adding a new one
export const MARKER = '<!-- doctor-project -->';

const LEVELS: [Level, string][] = [
  ['project', 'Project'],
  ['repo', 'Repository'],
  ['machine', 'Machine'],
];
const ICON = { ok: '✅', warn: '⚠️', error: '❌', skip: '➖' } as const;
const MAX_ISSUES = 20;

// check text gets translated on the way; base branch names don't contain anything it would touch
const esc = (s: string) => tr(s).replace(/\|/g, '\\|').replace(/</g, '&lt;');
const arrow = (d: number) => (d > 0 ? `▲ ${d}` : d < 0 ? `▼ ${-d}` : '');

function recs(list: Recommendation[]): string[] {
  if (!list.length) return [];
  const out = [`### ${t('Recommendations')}`, ''];
  list.slice(0, 10).forEach((r, i) => {
    out.push(`${i + 1}. ${esc(r.text)}${r.heuristic ? ' ≈' : ''}${r.gain >= 1 ? ` (+${Math.round(r.gain)})` : ''}`);
    if (r.command) out.push('', '   ```sh', ...r.command.split('\n').map((c) => `   ${c}`), '   ```');
  });
  if (list.length > 10) out.push('', `…${t('and {n} more', { n: list.length - 10 })}.`);
  return [...out, ''];
}

function details(checks: CheckOutcome[]): string[] {
  const out: string[] = [];
  for (const c of checks.filter((c) => c.issues?.length && (c.status === 'warn' || c.status === 'error'))) {
    out.push(`<details><summary>${ICON[c.status]} ${esc(c.summary)}</summary>`, '');
    for (const i of c.issues!.slice(0, MAX_ISSUES)) out.push(`- ${i.file ? `\`${i.file}\` ` : ''}${esc(i.message)}`);
    if (c.issues!.length > MAX_ISSUES) out.push(`- …${t('and {n} more', { n: c.issues!.length - MAX_ISSUES })}`);
    out.push('', '</details>', '');
  }
  return out;
}

export function renderMarkdown(report: Report): string {
  const out = [MARKER, `## 🩺 Doctor Project: ${report.score}/100`, ''];
  out.push(`| | ${t('Score')} |`, '|---|---|');
  for (const [level, name] of LEVELS) if (report.levels[level] != null) out.push(`| ${t(name)} | ${report.levels[level]} |`);
  out.push('');
  if (report.baseline) {
    const b = report.baseline;
    out.push(
      `**${t('Since baseline')} (${b.since}):** ${count(b.added.length, 'new')}, ${count(b.fixed, 'fixed')}, ${count(b.known, 'known')}`,
      '',
    );
    for (const a of b.added.slice(0, MAX_ISSUES))
      out.push(`- 🆕 ${a.issue ? `${a.issue.file ? `\`${a.issue.file}\` ` : ''}${esc(a.issue.message)}` : esc(a.summary)}`);
    if (b.added.length > MAX_ISSUES) out.push(`- …${t('and {n} more', { n: b.added.length - MAX_ISSUES })}`);
    if (b.added.length) out.push('');
  }
  const problems = report.checks.filter((c) => c.status === 'warn' || c.status === 'error');
  if (problems.length) {
    for (const c of problems) out.push(`- ${ICON[c.status]} ${esc(c.summary)}${c.heuristic ? ' ≈' : ''}`);
    if (problems.some((c) => c.heuristic)) out.push('', `≈ ${t(GUESS)}`);
    out.push('');
  } else out.push(`${t('Nothing to fix')}.`, '');
  out.push(...recs(report.recommendations), ...details(report.checks));
  return `${out.join('\n').trimEnd()}\n`;
}

export function renderDiffMarkdown(d: Diff): string {
  const out = [MARKER, `## 🩺 Doctor Project: ${d.after.score}/100 ${arrow(d.delta)}`.trimEnd(), ''];
  out.push(`Compared with \`${d.base}\`.`, '');
  out.push(`| | ${esc(d.base)} | ${t('This branch')} | |`, '|---|---|---|---|');
  out.push(`| **Health** | ${d.before.score} | **${d.after.score}** | ${arrow(d.delta)} |`);
  for (const [level, name] of LEVELS) {
    const a = d.before.levels[level];
    const b = d.after.levels[level];
    if (a == null && b == null) continue;
    out.push(`| ${t(name)} | ${a ?? '–'} | ${b ?? '–'} | ${a != null && b != null ? arrow(b - a) : ''} |`);
  }
  out.push('');
  if (d.worse.length) {
    out.push(`### ${t('Got worse')}`, '');
    for (const c of d.worse) out.push(`- ${ICON[c.after.status]} ${esc(c.after.summary)} (${t('was')}: ${esc(c.before.summary)})`);
    out.push('');
  }
  if (d.added.length) {
    out.push(`### ${t('New issues')} (${d.added.length})`, '');
    for (const i of d.added.slice(0, MAX_ISSUES)) out.push(`- ${i.file ? `\`${i.file}\` ` : ''}${esc(i.message)}`);
    if (d.added.length > MAX_ISSUES) out.push(`- …${t('and {n} more', { n: d.added.length - MAX_ISSUES })}`);
    out.push('');
  }
  if (d.better.length || d.fixed.length) {
    out.push(`### ${t('Got better')}`, '');
    for (const c of d.better) out.push(`- ${ICON[c.after.status]} ${esc(c.after.summary)} (${t('was')}: ${esc(c.before.summary)})`);
    if (d.fixed.length) out.push(`- ${count(d.fixed.length, 'issue fixed')}`);
    out.push('');
  }
  if (!d.worse.length && !d.added.length && !d.better.length && !d.fixed.length) out.push(`${t('No changes in health')}.`, '');
  out.push(...recs(d.after.recommendations));
  return `${out.join('\n').trimEnd()}\n`;
}

export function badge(score: number) {
  const color = score >= 80 ? 'brightgreen' : score >= 60 ? 'yellow' : 'red';
  return { schemaVersion: 1, label: 'health', message: `${score}/100`, color };
}
