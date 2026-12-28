import { basename } from 'node:path';
import type { Comparison } from '../baseline.js';
import type { Diff } from '../diff.js';
import type { Recommendation, Report } from '../doctor.js';
import type { Entry } from '../history.js';
import { categoryScores } from '../score.js';
import type { Category, CheckOutcome, Issue, Level } from '../types.js';
import type { Workspace } from '../workspace.js';
import { count, GUESS, lang, t, tr } from '../i18n.js';
import { duration } from './terminal.js';

const LEVELS: [Level, string][] = [
  ['project', 'Project'],
  ['repo', 'Repository'],
  ['machine', 'Machine'],
];
const CATEGORY_NAMES: Record<Category, string> = {
  dependencies: 'Dependencies',
  structure: 'Structure',
  types: 'Types & linting',
  testing: 'Tests',
  security: 'Security',
  performance: 'Performance',
  git: 'Git',
  ci: 'CI',
  docs: 'Docs',
  processes: 'Processes',
  memory: 'Memory',
  ports: 'Ports',
};
const MAX_ISSUES = 200;
const MARKS = { ok: '✓', warn: '!', error: '✕', skip: '–' };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tone = (score: number) => (score >= 80 ? 'good' : score >= 60 ? 'fair' : 'poor');

// paths inside messages: "src/a.tsx:479-532 ↔ src/b.tsx:12-40", "imports src/pages/Profile.tsx (ui → pages)"
const PATH_RE =
  /(^|[\s(])((?:[\w@.[\]-]+\/)*[\w@.[\]-]+\.(?:[mc]?[jt]sx?|json|vue|svelte|astro|css|scss|md|ya?ml|png|jpe?g|svg|webp|gif|mp4))(?::(\d+)(?:-\d+)?)?/g;

function fileLink(path: string, line?: string, label = line ? `${path}:${line}` : path): string {
  return `<a class="file" data-path="${esc(path)}"${line ? ` data-line="${line}"` : ''}>${esc(label)}</a>`;
}

function linkify(text: string): string {
  return esc(tr(text)).replace(PATH_RE, (m, pre: string, path: string, line?: string) =>
    path.includes('/') || /\.(json|[mc]?[jt]sx?)$/.test(path) ? `${pre}${fileLink(path, line, m.slice(pre.length))}` : m,
  );
}

function issueFile(file: string): string {
  const m = /^(.*?):(\d+)(?:-\d+)?$/.exec(file);
  return m ? fileLink(m[1], m[2], file) : fileLink(file);
}

function issueItem(i: Issue): string {
  return `<li>${i.file ? `${issueFile(i.file)} ` : ''}${linkify(i.message)}</li>`;
}

function ring(score: number): string {
  const r = 52;
  const len = 2 * Math.PI * r;
  return `<svg viewBox="0 0 120 120" width="120" height="120" class="ring ${tone(score)}" role="img" aria-label="${t('Health')} ${score} ${t('of 100')}">
  <circle cx="60" cy="60" r="${r}" class="track"/>
  <circle cx="60" cy="60" r="${r}" class="value" stroke-dasharray="${((score / 100) * len).toFixed(1)} ${len.toFixed(1)}" transform="rotate(-90 60 60)"/>
  <text x="60" y="58" class="num">${score}</text><text x="60" y="78" class="of">${t('of 100')}</text>
</svg>`;
}

function trend(history: Entry[], score: number, now: Date): string {
  const points = history.map((h) => ({ date: h.date, score: h.score }));
  // with --save the current run is already the last entry
  const last = history.at(-1);
  if (!last || now.getTime() - Date.parse(last.date) > 60_000) points.push({ date: now.toISOString(), score });
  if (points.length < 2) return '';
  const w = 220;
  const h = 48;
  const lo = Math.min(...points.map((p) => p.score));
  const span = Math.max(Math.max(...points.map((p) => p.score)) - lo, 10);
  const xy = points.map((p, i) => [(i / (points.length - 1)) * (w - 8) + 4, h - 6 - ((p.score - lo) / span) * (h - 12)]);
  const end = xy.at(-1)!;
  const delta = score - points[0].score;
  const since = new Date(points[0].date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const title = points.map((p) => `${p.date.slice(0, 10)}: ${p.score}`).join('\n');
  const change = delta > 0 ? `<span class="good">▲ ${delta}</span>` : delta < 0 ? `<span class="poor">▼ ${-delta}</span>` : 'no change';
  return `<div class="trend" title="${esc(title)}">
  <svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline points="${xy.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ')}"/><circle cx="${end[0].toFixed(1)}" cy="${end[1].toFixed(1)}" r="3.5"/></svg>
  <span>${change} <span class="muted">since ${since}, ${points.length} runs</span></span>
</div>`;
}

function categories(level: Level, checks: CheckOutcome[]): string {
  const rows = categoryScores(level, checks).map((c) => {
    const pct = (c.earned / c.max) * 100;
    const lost = Math.round(c.max - c.earned);
    return `<div class="cat" title="${Math.round(c.earned)} of ${Math.round(c.max)} points"><span>${t(CATEGORY_NAMES[c.category])}</span><span class="bar"><span class="fill ${tone(pct)}" style="width:${pct.toFixed(0)}%"></span></span><span class="lost">${lost >= 1 ? `−${lost}` : '✓'}</span></div>`;
  });
  return rows.length ? `<div class="cats">${rows.join('')}</div>` : '';
}

const guess = () => `<span class="guess" title="${t(GUESS)}">≈</span>`;

function check(c: CheckOutcome): string {
  const flag = c.heuristic && (c.status === 'warn' || c.status === 'error') ? guess() : '';
  const head = `<span class="mark ${c.status}">${MARKS[c.status]}</span><span class="summary">${linkify(c.summary)}${flag}</span>`;
  const attrs = `class="check" data-status="${c.status}" title="${esc(c.id)}"`;
  const simple = !c.issues?.length || c.status === 'skip' || (c.issues.length === 1 && c.summary.includes(c.issues[0].message));
  if (simple) return `<li ${attrs}>${head}</li>`;
  const issues = c.issues!;
  const items = issues.slice(0, MAX_ISSUES).map(issueItem).join('');
  const more = issues.length > MAX_ISSUES ? `<li class="muted">…${t('and {n} more', { n: issues.length - MAX_ISSUES })}</li>` : '';
  return `<li ${attrs}><details${c.status === 'error' ? ' open' : ''}><summary>${head}<span class="count">${issues.length}</span></summary><ul class="issues">${items}${more}</ul></details></li>`;
}

function recommendations(list: Recommendation[], minutes: number): string {
  if (!list.length) return `<section><h2>${t('Nothing to fix')}</h2></section>`;
  const items = list.map((r) => {
    const gain = r.gain >= 1 ? `+${Math.round(r.gain)}` : r.gain > 0 ? '+&lt;1' : '';
    const cmd = r.command
      ? `<pre><code>${esc(r.command)}</code><button type="button" class="copy" data-cmd="${esc(r.command)}">${t('Copy')}</button></pre>`
      : '';
    return `<li><div class="rec"><span>${linkify(r.text)}${r.heuristic ? guess() : ''}</span>${gain ? `<span class="gain" title="${t('points back for this level')}">${gain}</span>` : ''}</div>${cmd}</li>`;
  });
  return `<section><h2>${t('Recommendations')} <span class="muted score">${t('about {t} of work', { t: duration(minutes) })}</span></h2><ol class="recs">${items.join('\n')}</ol></section>`;
}

const EDITORS: [string, string][] = [
  ['vscode', 'VS Code'],
  ['cursor', 'Cursor'],
  ['windsurf', 'Windsurf'],
  ['zed', 'Zed'],
  ['webstorm', 'WebStorm'],
  ['idea', 'IntelliJ IDEA'],
  ['none', 'nowhere'],
];

export const CSS = `
:root { color-scheme: light dark; --bg: #fafaf9; --card: #fff; --text: #1c1917; --muted: #78716c; --line: #e7e5e4;
  --good: #16a34a; --fair: #ca8a04; --poor: #dc2626; --code: #f5f5f4; --link: #2563eb; }
@media (prefers-color-scheme: dark) { :root { --bg: #0c0a09; --card: #1c1917; --text: #f5f5f4; --muted: #a8a29e; --line: #292524;
  --good: #4ade80; --fair: #facc15; --poor: #f87171; --code: #292524; --link: #93c5fd; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 880px; margin: 0 auto; padding: 32px 20px 64px; }
header { display: flex; gap: 28px; align-items: center; margin-bottom: 24px; flex-wrap: wrap; }
h1 { margin: 0 0 4px; font-size: 24px; }
h2 { font-size: 17px; margin: 0 0 12px; display: flex; gap: 10px; align-items: baseline; }
h3 { font-size: 15px; margin: 18px 0 8px; }
.muted, .stack { color: var(--muted); }
.ring { flex: none; }
.ring circle { fill: none; stroke-width: 10; }
.ring .track { stroke: var(--line); }
.ring.good .value { stroke: var(--good); } .ring.fair .value { stroke: var(--fair); } .ring.poor .value { stroke: var(--poor); }
.ring .value { stroke-linecap: round; }
.ring text { text-anchor: middle; fill: var(--text); }
.ring .num { font-size: 32px; font-weight: 700; } .ring .of { font-size: 12px; fill: var(--muted); }
.levels { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 10px; }
.pill { border: 1px solid var(--line); border-radius: 999px; padding: 2px 12px; font-size: 13px; }
.score { font-size: 14px; font-weight: 600; }
.good { color: var(--good); } .fair { color: var(--fair); } .poor { color: var(--poor); }
.trend { display: flex; align-items: center; gap: 10px; margin-top: 10px; font-size: 13px; }
.trend polyline { fill: none; stroke: var(--muted); stroke-width: 2; stroke-linejoin: round; }
.trend circle { fill: var(--text); }
section { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 18px 20px; margin-bottom: 16px; }
ul, ol { margin: 0; padding: 0; }
ul { list-style: none; }
ol { padding-left: 22px; }
.cats { display: grid; gap: 6px; margin: 0 0 14px; font-size: 13px; }
.cat { display: grid; grid-template-columns: 130px 1fr 36px; gap: 10px; align-items: center; }
.bar { height: 8px; background: var(--line); border-radius: 4px; overflow: hidden; }
.fill { display: block; height: 100%; border-radius: 4px; }
.fill.good { background: var(--good); } .fill.fair { background: var(--fair); } .fill.poor { background: var(--poor); }
.lost { text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; }
.checks > li { padding: 7px 0; border-top: 1px solid var(--line); }
.checks > li:first-child { border-top: 0; }
summary { cursor: pointer; list-style: none; display: flex; align-items: baseline; gap: 10px; }
summary::-webkit-details-marker { display: none; }
.check { display: flex; gap: 10px; align-items: baseline; }
.check details { flex: 1; }
.mark { flex: none; display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; font-size: 12px; font-weight: 700; color: #fff; }
.mark.ok { background: var(--good); } .mark.warn { background: var(--fair); } .mark.error { background: var(--poor); }
.mark.skip { background: var(--line); color: var(--muted); }
.summary { flex: 1; }
.count { color: var(--muted); font-size: 13px; }
.issues { margin: 8px 0 4px 30px; font-size: 13px; }
.issues li { padding: 2px 0; overflow-wrap: anywhere; }
code, a.file { font: 12.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
a.file { color: var(--link); text-decoration: none; }
a.file[href]:hover { text-decoration: underline; }
a.file:not([href]) { color: inherit; }
.recs > li { padding: 10px 0; border-top: 1px solid var(--line); }
.recs > li:first-child { border-top: 0; }
.rec { display: flex; justify-content: space-between; gap: 12px; }
.gain { color: var(--good); font-weight: 600; flex: none; }
.guess { color: var(--muted); cursor: help; margin-left: 0.35em; }
pre { position: relative; margin: 8px 0 0; background: var(--code); border-radius: 8px; padding: 10px 70px 10px 12px; overflow-x: auto; }
.copy { position: absolute; top: 6px; right: 6px; border: 1px solid var(--line); background: var(--card); color: var(--text);
  border-radius: 6px; padding: 2px 10px; font-size: 12px; cursor: pointer; }
.toolbar { position: sticky; top: 0; z-index: 1; display: flex; gap: 14px; align-items: center; flex-wrap: wrap;
  background: var(--bg); padding: 10px 0; margin-bottom: 6px; font-size: 13px; }
.toolbar input[type=search] { flex: 1; min-width: 200px; padding: 7px 10px; border: 1px solid var(--line); border-radius: 8px;
  background: var(--card); color: var(--text); font: inherit; }
.toolbar select { padding: 5px 6px; border: 1px solid var(--line); border-radius: 6px; background: var(--card); color: var(--text); font: inherit; }
.hidden { display: none !important; }
table { border-collapse: collapse; font-size: 14px; margin-top: 8px; }
td, th { padding: 2px 16px 2px 0; text-align: left; }
table.projects { width: 100%; }
table.projects td, table.projects th { padding: 8px 16px 8px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
table.projects a { color: inherit; font-weight: 600; }
th { color: var(--muted); font-weight: 500; }
footer { color: var(--muted); font-size: 13px; text-align: center; margin-top: 24px; }
`;

// editor links from data-path, the filter, and copy buttons
const SCRIPT = `
const root = document.body.dataset.root;
const urls = {
  vscode: (f, l) => 'vscode://file/' + f + (l ? ':' + l : ''),
  cursor: (f, l) => 'cursor://file/' + f + (l ? ':' + l : ''),
  windsurf: (f, l) => 'windsurf://file/' + f + (l ? ':' + l : ''),
  zed: (f, l) => 'zed://file/' + f + (l ? ':' + l : ''),
  webstorm: (f, l) => 'webstorm://open?file=' + encodeURIComponent(f) + (l ? '&line=' + l : ''),
  idea: (f, l) => 'idea://open?file=' + encodeURIComponent(f) + (l ? '&line=' + l : ''),
};
const abs = (p) => (/^([a-zA-Z]:|\\/)/.test(p) ? p : root + '/' + p).replace(/\\\\/g, '/');
const editor = document.getElementById('editor');
function relink() {
  const make = urls[editor.value];
  for (const a of document.querySelectorAll('a.file')) {
    if (make) a.href = make(abs(a.dataset.path), a.dataset.line);
    else a.removeAttribute('href');
  }
}
try { editor.value = localStorage.getItem('doctor-project-editor') || 'vscode'; } catch {}
editor.addEventListener('change', () => { try { localStorage.setItem('doctor-project-editor', editor.value); } catch {} relink(); });
relink();

const search = document.getElementById('search');
const problems = document.getElementById('problems');
function filter() {
  const q = search.value.trim().toLowerCase();
  for (const li of document.querySelectorAll('.level .checks > li')) {
    const quiet = problems.checked && (li.dataset.status === 'ok' || li.dataset.status === 'skip');
    const own = !q || li.querySelector('.summary').textContent.toLowerCase().includes(q);
    let hit = own;
    for (const item of li.querySelectorAll('.issues > li')) {
      const match = !q || item.textContent.toLowerCase().includes(q);
      item.classList.toggle('hidden', !match && !own);
      if (match) hit = true;
    }
    const details = li.querySelector('details');
    if (details && q) details.open = hit;
    li.classList.toggle('hidden', quiet || !hit);
  }
}
if (search) {
  search.addEventListener('input', filter);
  problems.addEventListener('change', filter);
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('.copy');
  if (!b) return;
  const done = () => { b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy'), 1200); };
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(b.dataset.cmd).then(done);
  // pages opened from disk may not get the clipboard API
  const t = document.createElement('textarea');
  t.value = b.dataset.cmd;
  document.body.append(t);
  t.select();
  document.execCommand('copy');
  t.remove();
  done();
});
`;

function page(title: string, root: string, body: string, generated: Date): string {
  const date = generated.toISOString().slice(0, 16).replace('T', ' ');
  return `<!DOCTYPE html>
<html lang="${lang()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body data-root="${esc(root.replace(/\\/g, '/'))}">
<main>
${body}
<footer>doctor-project · ${date}</footer>
</main>
<script>${SCRIPT.replace("'Copied'", JSON.stringify(t('Copied'))).replace("'Copy'", JSON.stringify(t('Copy')))}</script>
</body>
</html>
`;
}

const editorPicker = () =>
  `<label>${t('Open files in')} <select id="editor">${EDITORS.map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}</select></label>`;

function baselineSection(b: Comparison): string {
  const head = `<h2>${t('Since baseline')} <span class="muted score">${esc(b.since)}: ${b.added.length ? `<span class="poor">${count(b.added.length, 'new')}</span>` : `<span class="good">${t('nothing new')}</span>`}, ${count(b.fixed, 'fixed')}, ${count(b.known, 'known')}</span></h2>`;
  if (!b.added.length) return `<section>${head}</section>`;
  const items = b.added
    .slice(0, MAX_ISSUES)
    .map((a) => (a.issue ? issueItem(a.issue) : `<li>${linkify(a.summary)}</li>`))
    .join('');
  return `<section>${head}<ul class="issues">${items}</ul></section>`;
}

export function renderHtml(report: Report, opts: { history?: Entry[]; generated?: Date } = {}): string {
  const now = opts.generated ?? new Date();
  const present = LEVELS.filter(([l]) => report.levels[l] != null);
  const order = { error: 0, warn: 1, ok: 2, skip: 3 };
  const levels = present
    .map(([l, name]) => {
      const score = report.levels[l]!;
      const list = report.checks
        .filter((c) => c.level === l)
        .sort((a, b) => order[a.status] - order[b.status])
        .map(check)
        .join('\n');
      return `<section class="level">
  <h2>${t(name)} <span class="score ${tone(score)}">${score}</span></h2>
  ${categories(l, report.checks)}
  <ul class="checks">${list}</ul>
</section>`;
    })
    .join('\n');

  const pills = present.map(
    ([l, name]) => `<span class="pill">${t(name)} <b class="${tone(report.levels[l]!)}">${report.levels[l]}</b></span>`,
  );
  const body = `<header>
  ${ring(report.score)}
  <div>
    <h1>${esc(report.name)}</h1>
    <div class="stack">${esc(report.stack.join(' · '))}</div>
    <div class="levels">${pills.join('')}</div>
    ${trend(opts.history ?? [], report.score, now)}
    ${report.notes.map((n) => `<p class="muted">${esc(n)}</p>`).join('')}
  </div>
</header>
${report.baseline ? baselineSection(report.baseline) : ''}
${recommendations(report.recommendations, report.minutes)}
<div class="toolbar">
  <input id="search" type="search" placeholder="${t('Filter by file, package or word')}" aria-label="${t('Filter')}">
  <label><input id="problems" type="checkbox"> ${t('Only problems')}</label>
  ${editorPicker()}
</div>
${levels}
<p class="muted" style="text-align:center">${t('Checked in')} ${(report.ms / 1000).toFixed(1)}${t('s')}</p>`;
  return page(`${report.name}: health ${report.score}/100`, report.root, body, now);
}

export function renderDiffHtml(d: Diff, generated = new Date()): string {
  const arrow = (n: number) => (n > 0 ? `<span class="good">▲ ${n}</span>` : n < 0 ? `<span class="poor">▼ ${-n}</span>` : '');
  const rows = LEVELS.filter(([l]) => d.before.levels[l] != null || d.after.levels[l] != null).map(([l, name]) => {
    const a = d.before.levels[l];
    const b = d.after.levels[l];
    return `<tr><td>${t(name)}</td><td>${a ?? '–'}</td><td><b>${b ?? '–'}</b></td><td>${a != null && b != null ? arrow(b - a) : ''}</td></tr>`;
  });
  const change = (c: Diff['worse'][number]) =>
    `<li class="check" data-status="${c.after.status}"><span class="mark ${c.after.status}">${MARKS[c.after.status]}</span><span class="summary">${linkify(c.after.summary)} <span class="muted">(${t('was')}: ${linkify(c.before.summary)})</span></span></li>`;
  const issues = (list: Issue[], open: boolean) =>
    `<details${open ? ' open' : ''}><summary><span class="summary">${count(list.length, 'issue')}</span></summary><ul class="issues">${list.slice(0, MAX_ISSUES).map(issueItem).join('')}</ul></details>`;

  const sections: string[] = [];
  if (d.worse.length || d.added.length) {
    sections.push(`<section><h2>${t('Got worse')}</h2>
  ${d.worse.length ? `<ul class="checks">${d.worse.map(change).join('')}</ul>` : ''}
  ${d.added.length ? `<h3>${t('New issues')}</h3>${issues(d.added, true)}` : ''}
</section>`);
  }
  if (d.better.length || d.fixed.length) {
    sections.push(`<section><h2>${t('Got better')}</h2>
  ${d.better.length ? `<ul class="checks">${d.better.map(change).join('')}</ul>` : ''}
  ${d.fixed.length ? `<h3>${t('Fixed issues')}</h3>${issues(d.fixed, false)}` : ''}
</section>`);
  }
  if (!sections.length) sections.push(`<section><h2>${t('No changes in health')}</h2></section>`);

  const body = `<header>
  ${ring(d.after.score)}
  <div>
    <h1>${esc(d.after.name)} ${arrow(d.delta)}</h1>
    <div class="stack">${t('compared with')} <code>${esc(d.base)}</code></div>
    <table><tr><th></th><th>${esc(d.base)}</th><th>${t('This branch')}</th><th></th></tr>
    <tr><td>${t('Health')}</td><td>${d.before.score}</td><td><b>${d.after.score}</b></td><td>${arrow(d.delta)}</td></tr>${rows.join('')}</table>
  </div>
</header>
<div class="toolbar">${editorPicker()}</div>
${sections.join('\n')}
${recommendations(d.after.recommendations, d.after.minutes)}`;
  return page(`${d.after.name}: ${d.after.score}/100 vs ${d.base}`, d.after.root, body, generated);
}

// one page over a folder of projects, linking to a report for each
export function renderWorkspaceHtml(ws: Workspace, files: Map<string, string>, generated = new Date()): string {
  const counted = ws.projects.filter((p) => !p.copyOf).length;
  const avg = Math.round(ws.projects.filter((p) => !p.copyOf).reduce((s, p) => s + p.report.score, 0) / Math.max(1, counted));
  const cell = (n: number | null | undefined) => (n == null ? '<td class="muted">–</td>' : `<td><b class="${tone(n)}">${n}</b></td>`);
  const rows = [...ws.projects]
    .sort((a, b) => a.report.score - b.report.score)
    .map((p) => {
      const file = files.get(p.path);
      const name = file ? `<a href="${esc(file)}">${esc(p.path)}</a>` : esc(p.path);
      const copy = p.copyOf ? ` <span class="muted">${t('clone of')} ${esc(p.copyOf)}</span>` : '';
      const top = p.report.recommendations[0];
      return `<tr><td>${name}${copy}<div class="muted">${esc(p.report.stack.join(' · '))}</div></td>${cell(p.report.score)}${cell(p.report.levels.project)}${cell(p.report.levels.repo)}<td>${top ? linkify(top.text) : `<span class="good">${t('nothing to fix')}</span>`}</td></tr>`;
    });
  const vulns = ws.vulnerable.length
    ? `<section><h2>${t('Vulnerable packages')} <span class="muted score">${t('one upgrade fixes it everywhere')}</span></h2><table>
<tr><th>${t('Package')}</th><th>${t('Severity')}</th><th>${t('Projects')}</th></tr>
${ws.vulnerable.map((v) => `<tr><td><code>${esc(v.name)}</code></td><td class="${v.severity === 'critical' ? 'poor' : 'fair'}">${v.severity}</td><td>${v.projects.length}/${counted}: ${esc(v.projects.join(', '))}</td></tr>`).join('\n')}
</table></section>`
    : '';
  const shared = ws.shared.length
    ? `<section><h2>${t('In several projects')} <span class="muted score">${t('one decision for all of them')}</span></h2><ul class="checks">
${ws.shared.map((s) => `<li class="check" data-status="${s.status}"><span class="mark ${s.status}">${MARKS[s.status]}</span><span class="summary">${linkify(s.summary)} <span class="muted">· ${s.projects.length}/${counted}: ${esc(s.projects.join(', '))}</span></span></li>`).join('\n')}
</ul></section>`
    : '';
  const body = `<header>
  ${ring(avg)}
  <div>
    <h1>${esc(basename(ws.root))}</h1>
    <div class="stack">${count(counted, 'project')}${ws.skipped.length ? `, ${t('skipped')}: ${ws.skipped.length}` : ''} · ${t('average health')}</div>
  </div>
</header>
<section><h2>Projects</h2><table class="projects">
<tr><th>${t('Project')}</th><th>${t('Health')}</th><th>${t('Code')}</th><th>${t('Repo')}</th><th>${t('Start with')}</th></tr>
${rows.join('\n')}
</table></section>
${vulns}
${shared}
<p class="muted" style="text-align:center">${t('Checked in')} ${(ws.ms / 1000).toFixed(1)}${t('s')}</p>`;
  return page(`${basename(ws.root)}: ${counted} projects`, ws.root, body, generated);
}
