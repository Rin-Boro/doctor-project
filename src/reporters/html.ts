import type { Report } from '../doctor.js';
import type { CheckOutcome, Level } from '../types.js';
import { duration } from './terminal.js';

const LEVELS: [Level, string][] = [
  ['project', 'Project'],
  ['repo', 'Repository'],
  ['machine', 'Machine'],
];
const MAX_ISSUES = 100;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tone = (score: number) => (score >= 80 ? 'good' : score >= 60 ? 'fair' : 'poor');

function ring(score: number): string {
  const r = 52;
  const len = 2 * Math.PI * r;
  return `<svg viewBox="0 0 120 120" class="ring ${tone(score)}" role="img" aria-label="Health ${score} of 100">
  <circle cx="60" cy="60" r="${r}" class="track"/>
  <circle cx="60" cy="60" r="${r}" class="value" stroke-dasharray="${((score / 100) * len).toFixed(1)} ${len.toFixed(1)}" transform="rotate(-90 60 60)"/>
  <text x="60" y="58" class="num">${score}</text><text x="60" y="78" class="of">of 100</text>
</svg>`;
}

function check(c: CheckOutcome): string {
  const mark = { ok: '✓', warn: '!', error: '✕', skip: '–' }[c.status];
  const head = `<span class="mark ${c.status}">${mark}</span><span class="summary">${esc(c.summary)}</span>`;
  if (!c.issues?.length || c.status === 'skip' || (c.issues.length === 1 && c.summary.includes(c.issues[0].message))) {
    return `<li class="check">${head}</li>`;
  }
  const items = c.issues
    .slice(0, MAX_ISSUES)
    .map((i) => `<li>${i.file ? `<code>${esc(i.file)}</code> ` : ''}${esc(i.message)}</li>`)
    .join('');
  const more = c.issues.length > MAX_ISSUES ? `<li class="muted">…and ${c.issues.length - MAX_ISSUES} more</li>` : '';
  return `<li class="check"><details${c.status === 'error' ? ' open' : ''}><summary>${head}<span class="count">${c.issues.length}</span></summary><ul class="issues">${items}${more}</ul></details></li>`;
}

export function renderHtml(report: Report, generated = new Date()): string {
  const levels = LEVELS.filter(([l]) => report.levels[l] != null)
    .map(([l, name]) => {
      const score = report.levels[l]!;
      const checks = report.checks.filter((c) => c.level === l);
      const order = { error: 0, warn: 1, ok: 2, skip: 3 };
      const list = [...checks]
        .sort((a, b) => order[a.status] - order[b.status])
        .map(check)
        .join('\n');
      return `<section class="level">
  <h2>${name} <span class="score ${tone(score)}">${score}</span></h2>
  <ul class="checks">${list}</ul>
</section>`;
    })
    .join('\n');

  const recs = report.recommendations
    .map(
      (r) => `<li>
  <div class="rec"><span>${esc(r.text)}</span>${r.gain >= 1 ? `<span class="gain">+${Math.round(r.gain)}</span>` : ''}</div>
  ${r.command ? `<pre><code>${esc(r.command)}</code><button type="button" class="copy" data-cmd="${esc(r.command)}">Copy</button></pre>` : ''}
</li>`,
    )
    .join('\n');

  const date = generated.toISOString().slice(0, 16).replace('T', ' ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(report.name)}: health ${report.score}/100</title>
<style>
:root { color-scheme: light dark; --bg: #fafaf9; --card: #fff; --text: #1c1917; --muted: #78716c; --line: #e7e5e4;
  --good: #16a34a; --fair: #ca8a04; --poor: #dc2626; --code: #f5f5f4; }
@media (prefers-color-scheme: dark) { :root { --bg: #0c0a09; --card: #1c1917; --text: #f5f5f4; --muted: #a8a29e; --line: #292524;
  --good: #4ade80; --fair: #facc15; --poor: #f87171; --code: #292524; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 32px 20px 64px; }
header { display: flex; gap: 28px; align-items: center; margin-bottom: 28px; }
h1 { margin: 0 0 4px; font-size: 24px; }
h2 { font-size: 17px; margin: 0 0 12px; display: flex; gap: 10px; align-items: baseline; }
.muted, .stack { color: var(--muted); }
.ring { width: 120px; height: 120px; flex: none; }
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
section { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 18px 20px; margin-bottom: 16px; }
ul { list-style: none; margin: 0; padding: 0; }
.checks > li { padding: 7px 0; border-top: 1px solid var(--line); }
.checks > li:first-child { border-top: 0; }
summary { cursor: pointer; list-style: none; display: flex; align-items: baseline; gap: 10px; }
summary::-webkit-details-marker { display: none; }
.check > .mark, summary .mark { flex: none; }
.check { display: flex; gap: 10px; align-items: baseline; }
.check details { flex: 1; }
.mark { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; font-size: 12px; font-weight: 700; color: #fff; }
.mark.ok { background: var(--good); } .mark.warn { background: var(--fair); } .mark.error { background: var(--poor); }
.mark.skip { background: var(--line); color: var(--muted); }
.summary { flex: 1; }
.count { color: var(--muted); font-size: 13px; }
.issues { margin: 8px 0 4px 30px; font-size: 13px; }
.issues li { padding: 2px 0; overflow-wrap: anywhere; }
code { font: 12.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.recs > li { padding: 10px 0; border-top: 1px solid var(--line); }
.recs > li:first-child { border-top: 0; }
.rec { display: flex; justify-content: space-between; gap: 12px; }
.gain { color: var(--good); font-weight: 600; flex: none; }
pre { position: relative; margin: 8px 0 0; background: var(--code); border-radius: 8px; padding: 10px 70px 10px 12px; overflow-x: auto; }
.copy { position: absolute; top: 6px; right: 6px; border: 1px solid var(--line); background: var(--card); color: var(--text);
  border-radius: 6px; padding: 2px 10px; font-size: 12px; cursor: pointer; }
footer { color: var(--muted); font-size: 13px; text-align: center; margin-top: 24px; }
</style>
</head>
<body>
<main>
<header>
  ${ring(report.score)}
  <div>
    <h1>${esc(report.name)}</h1>
    <div class="stack">${esc(report.stack.join(' · '))}</div>
    <div class="levels">${LEVELS.filter(([l]) => report.levels[l] != null)
      .map(([l, name]) => `<span class="pill">${name} <b class="${tone(report.levels[l]!)}">${report.levels[l]}</b></span>`)
      .join('')}</div>
    ${report.notes.map((n) => `<p class="muted">${esc(n)}</p>`).join('')}
  </div>
</header>
${
  recs
    ? `<section><h2>Recommendations <span class="muted score">about ${duration(report.minutes)} of work</span></h2><ol class="recs">${recs}</ol></section>`
    : '<section><h2>Nothing to fix</h2></section>'
}
${levels}
<footer>repodoctor · ${date} · checked in ${(report.ms / 1000).toFixed(1)}s</footer>
</main>
<script>
document.addEventListener('click', (e) => {
  const b = e.target.closest('.copy');
  if (!b) return;
  navigator.clipboard.writeText(b.dataset.cmd).then(() => { b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy'), 1200); });
});
</script>
</body>
</html>
`;
}
