import type { Lang } from '../i18n.js';
import { CSS } from '../reporters/html.js';

const TEXT = {
  en: {
    title: 'Doctor Project',
    machine: 'This computer',
    cpu: 'CPU',
    ram: 'Memory',
    free: 'free',
    of: 'of',
    abandoned: '{n} abandoned node processes hold {mem}',
    abandoned1: '1 abandoned node process holds {mem}',
    stopAll: 'Stop them',
    confirmAll: 'Stop {n} abandoned processes and everything they started?',
    confirmOne: 'Stop {name} and everything it started?',
    node: 'Node processes',
    noNode: 'No node processes running',
    servers: 'Dev servers',
    noServers: 'No dev servers running',
    network: 'network',
    local: 'local',
    programs: 'Heaviest programs',
    projects: 'Projects',
    search: 'Filter projects',
    sortWorst: 'Worst first',
    sortName: 'By name',
    sortChecked: 'Recently checked',
    rescan: 'Find projects again',
    checking: 'checking…',
    queued: 'in the queue',
    notChecked: 'not checked yet',
    checked: 'checked {ago} ago',
    quick: 'quick check',
    full: 'full check',
    checkFull: 'Full check',
    report: 'Report',
    copyOf: 'a copy of {name}',
    failed: 'check failed: {why}',
    status: 'Checking {name}, {n} more in the queue',
    statusOne: 'Checking {name}',
    statusIdle: 'All projects checked',
    statusQueued: '{n} projects waiting to be checked',
    busy: 'Checks paused: {why}',
    stop: 'Stop',
    stopped: 'Stopped, freed about {mem}',
    stopFailed: 'Could not stop: {why}',
    roots: 'Looking in {roots}',
    noProjects: 'No projects found in {roots}. Start it with the folders to look in: doctor-project dashboard ~/code',
    offline: 'Lost the connection to doctor-project. Is it still running?',
    level_project: 'Project',
    level_repo: 'Repo',
    level_machine: 'Machine',
    s: 's',
    m: 'm',
    h: 'h',
    d: 'd',
  },
  ru: {
    title: 'Doctor Project',
    machine: 'Компьютер',
    cpu: 'Процессор',
    ram: 'Память',
    free: 'свободно',
    of: 'из',
    abandoned: 'Брошенных node-процессов: {n}, держат {mem}',
    abandoned1: 'Брошенный node-процесс держит {mem}',
    stopAll: 'Остановить',
    confirmAll: 'Остановить брошенные процессы ({n}) и всё, что они запустили?',
    confirmOne: 'Остановить {name} и всё, что он запустил?',
    node: 'Node-процессы',
    noNode: 'Node-процессы не запущены',
    servers: 'Dev-серверы',
    noServers: 'Dev-серверы не запущены',
    network: 'из сети',
    local: 'локально',
    programs: 'Самые тяжёлые программы',
    projects: 'Проекты',
    search: 'Найти проект',
    sortWorst: 'Сначала худшие',
    sortName: 'По имени',
    sortChecked: 'Недавно проверенные',
    rescan: 'Найти проекты заново',
    checking: 'проверяется…',
    queued: 'в очереди',
    notChecked: 'ещё не проверен',
    checked: 'проверен {ago} назад',
    quick: 'быстрая проверка',
    full: 'полная проверка',
    checkFull: 'Полная проверка',
    report: 'Отчёт',
    copyOf: 'копия {name}',
    failed: 'проверка не удалась: {why}',
    status: 'Проверяется {name}, в очереди ещё {n}',
    statusOne: 'Проверяется {name}',
    statusIdle: 'Все проекты проверены',
    statusQueued: 'Ждут проверки: {n}',
    busy: 'Проверки на паузе: {why}',
    stop: 'Остановить',
    stopped: 'Остановлено, освободилось около {mem}',
    stopFailed: 'Не удалось остановить: {why}',
    roots: 'Ищу в {roots}',
    noProjects: 'В {roots} проектов не нашлось. Укажите папки при запуске: doctor-project dashboard ~/code',
    offline: 'Нет связи с doctor-project. Он ещё запущен?',
    level_project: 'Проект',
    level_repo: 'Репозиторий',
    level_machine: 'Компьютер',
    s: 'с',
    m: 'мин',
    h: 'ч',
    d: 'д',
  },
} satisfies Record<Lang, Record<string, string>>;

const PAGE_CSS = `
main { max-width: 1180px; }
.top { display: flex; justify-content: space-between; align-items: center; gap: 20px; flex-wrap: wrap; margin-bottom: 18px; }
.top h1 { display: flex; gap: 10px; align-items: baseline; }
.top h1 small { font-size: 13px; font-weight: 400; color: var(--muted); }
.meters { display: flex; gap: 22px; flex-wrap: wrap; font-size: 13px; }
.meter { display: grid; gap: 4px; min-width: 210px; }
.meter .bar { height: 10px; }
.alert { display: flex; justify-content: space-between; align-items: center; gap: 16px; border: 1px solid var(--poor);
  background: color-mix(in srgb, var(--poor) 10%, var(--card)); border-radius: 12px; padding: 12px 18px; margin-bottom: 16px; font-weight: 600; }
.grid { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 16px; align-items: start; }
@media (max-width: 900px) { .grid { grid-template-columns: 1fr; } }
table.list { width: 100%; margin: 0; }
table.list td, table.list th { padding: 7px 10px 7px 0; border-bottom: 1px solid var(--line); vertical-align: middle; }
table.list tr:last-child td { border-bottom: 0; }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.why { color: var(--poor); font-size: 13px; }
.quiet { color: var(--muted); }
button { border: 1px solid var(--line); background: var(--card); color: var(--text); border-radius: 7px; padding: 4px 12px;
  font: inherit; font-size: 13px; cursor: pointer; }
button:hover { border-color: var(--muted); }
button.danger { border-color: var(--poor); color: var(--poor); }
button[disabled] { opacity: .5; cursor: default; }
a.port { color: var(--link); text-decoration: none; font: 12.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 14px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; display: grid; gap: 8px; align-content: start; }
.card.clone { opacity: .6; }
.card header { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; margin: 0; flex-wrap: nowrap; }
.card .name { font-weight: 650; overflow-wrap: anywhere; }
.card .path { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.big { font-size: 28px; font-weight: 750; line-height: 1; font-variant-numeric: tabular-nums; }
.card ul { font-size: 13px; display: grid; gap: 3px; }
.card li { display: flex; gap: 7px; align-items: baseline; }
.dot { flex: none; width: 8px; height: 8px; border-radius: 50%; transform: translateY(-1px); }
.dot.error { background: var(--poor); } .dot.warn { background: var(--fair); }
.card footer { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin: 4px 0 0; text-align: left; flex-wrap: wrap; }
.state { font-size: 12px; color: var(--link); }
.status { color: var(--muted); font-size: 13px; }
.toast { position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%); background: var(--text); color: var(--bg);
  padding: 8px 16px; border-radius: 8px; font-size: 14px; }
`;

const SCRIPT = String.raw`
const T = JSON.parse(document.getElementById('text').textContent);
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fill = (key, vars = {}) => (T[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
const bytes = (n) => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e7 ? Math.round(n / 1e6) + ' MB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.round(n / 1e3) + ' KB';
const ago = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); if (s < 60) return s + ' ' + T.s; const m = Math.round(s / 60); if (m < 60) return m + ' ' + T.m;
  const h = Math.floor(m / 60); if (h < 48) return h + ' ' + T.h + (m % 60 && h < 10 ? ' ' + (m % 60) + ' ' + T.m : ''); return Math.floor(h / 24) + ' ' + T.d; };
const grade = (n) => n >= 80 ? 'good' : n >= 50 ? 'fair' : 'poor';
const bar = (f) => { const p = Math.round(Math.max(0, Math.min(1, f)) * 100); return '<span class="bar"><span class="fill ' + (p >= 85 ? 'poor' : p >= 65 ? 'fair' : 'good') + '" style="width:' + p + '%"></span></span>'; };

async function api(path, data) {
  const res = await fetch(path, data === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  if (!res.ok && res.status !== 400) throw new Error(res.status + ' ' + (await res.text()));
  return res.json();
}

let toastTimer;
function toast(text) {
  let el = $('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.append(el); }
  el.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 4000);
}

let machine = null;
async function stop(pids, question) {
  if (!confirm(question)) return;
  try {
    const { results, error } = await api('api/stop', { pids });
    if (error) return toast(fill('stopFailed', { why: error }));
    const bad = results.filter((r) => !r.ok);
    const freed = results.filter((r) => r.ok).reduce((s, r) => s + r.rss, 0);
    toast(bad.length ? fill('stopFailed', { why: bad[0].error }) : fill('stopped', { mem: bytes(freed) }));
  } catch (e) { toast(fill('stopFailed', { why: e.message })); }
  loadMachine();
}

function renderMachine(m) {
  const used = m.total - m.free;
  $('#meters').innerHTML =
    '<div class="meter"><span>' + T.cpu + ' <b>' + m.cpu + '%</b></span>' + bar(m.cpu / 100) + '</div>' +
    '<div class="meter"><span>' + T.ram + ' <b>' + bytes(used) + '</b> ' + T.of + ' ' + bytes(m.total) + ', ' + bytes(m.free) + ' ' + T.free + '</span>' + bar(used / m.total) + '</div>';

  const bad = m.apps.filter((a) => a.reasons.length && !a.protected);
  const pids = bad.flatMap((a) => a.pids);
  const mem = bad.reduce((s, a) => s + a.rss, 0);
  $('#alert').innerHTML = bad.length
    ? '<div class="alert"><span>' + esc(pids.length === 1 ? fill('abandoned1', { mem: bytes(mem) }) : fill('abandoned', { n: pids.length, mem: bytes(mem) })) +
      '</span><button class="danger" data-stop="' + pids.join(',') + '" data-ask="' + esc(fill('confirmAll', { n: pids.length })) + '">' + T.stopAll + '</button></div>'
    : '';

  $('#node').innerHTML = m.apps.length
    ? '<table class="list">' + m.apps.map((a) => {
        const quiet = ['agent', 'editor', 'mcp', 'service', 'pm'].includes(a.kind);
        const ports = a.ports.map((p) => '<a class="port" target="_blank" rel="noreferrer" href="http://localhost:' + p + '">:' + p + '</a>').join(' ');
        const name = esc(a.label) + (a.count > 1 ? ' <span class="quiet">×' + a.count + '</span>' : '');
        const note = a.reasons.length ? '<div class="why">' + esc(a.reasons.join(', ')) + '</div>' : a.via ? '<div class="quiet">' + esc(a.via) + '</div>' : '';
        const btn = a.protected ? '' : '<button class="' + (a.reasons.length ? 'danger' : '') + '" data-stop="' + a.pids.join(',') + '" data-ask="' + esc(fill('confirmOne', { name: a.label })) + '">' + T.stop + '</button>';
        return '<tr class="' + (quiet ? 'quiet' : '') + '"><td>' + name + note + '</td><td class="quiet">' + esc(a.project ?? '') + '</td><td>' + ports +
          '</td><td class="num">' + bytes(a.rss) + '</td><td class="num">' + Math.round(a.cpu) + '%</td><td class="num quiet">' + ago(a.age) + '</td><td class="num">' + btn + '</td></tr>';
      }).join('') + '</table>'
    : '<p class="muted">' + T.noNode + '</p>';

  $('#servers').innerHTML = m.servers.length
    ? '<table class="list">' + m.servers.map((s) => '<tr><td><a class="port" target="_blank" rel="noreferrer" href="http://localhost:' + s.port + '">:' + s.port + '</a></td><td>' + esc(s.label) +
        '</td><td class="num ' + (s.exposed ? 'fair' : 'quiet') + '">' + (s.exposed ? T.network : T.local) + '</td></tr>').join('') + '</table>'
    : '<p class="muted">' + T.noServers + '</p>';

  $('#programs').innerHTML = '<table class="list">' + m.programs.map((p) => '<tr><td>' + esc(p.name) + (p.count > 1 ? ' <span class="quiet">×' + p.count + '</span>' : '') +
    '</td><td class="num">' + bytes(p.rss) + '</td><td class="num">' + p.cpu + '%</td></tr>').join('') + '</table>';
}

async function loadMachine() {
  try {
    machine = await api('api/machine');
    renderMachine(machine);
    $('#offline').classList.add('hidden');
  } catch { $('#offline').classList.remove('hidden'); }
}

let projects = null;
function renderProjects() {
  if (!projects) return;
  const q = $('#q').value.trim().toLowerCase();
  const sort = $('#sort').value;
  const list = projects.projects.filter((p) => !q || (p.name + ' ' + p.dir).toLowerCase().includes(q));
  const score = (p) => p.summary && !p.summary.failed ? p.summary.score : 999;
  list.sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : sort === 'checked' ? (b.summary?.checked ?? 0) - (a.summary?.checked ?? 0)
    : Boolean(a.copyOf) - Boolean(b.copyOf) || score(a) - score(b) || a.name.localeCompare(b.name));
  const roots = projects.roots.join(', ');
  $('#roots').textContent = fill('roots', { roots });
  if (!projects.projects.length) { $('#cards').innerHTML = '<p class="muted">' + esc(fill('noProjects', { roots })) + '</p>'; return; }
  const now = Date.now();
  $('#cards').innerHTML = list.map((p) => {
    const s = p.summary;
    const levels = s && !s.failed ? Object.entries(s.levels).filter(([, v]) => v != null).map(([k, v]) => '<span class="pill">' + (T['level_' + k] ?? k) + ' <b class="' + grade(v) + '">' + v + '</b></span>').join(' ') : '';
    const top = s && !s.failed ? '<ul>' + s.top.map((x) => '<li><span class="dot ' + x.status + '"></span><span>' + esc(x.summary) + '</span></li>').join('') + '</ul>' : '';
    const state = p.state === 'checking' ? T.checking : p.state === 'queued' ? T.queued : '';
    const when = s ? fill('checked', { ago: ago(now - s.checked) }) + ', ' + (s.quick ? T.quick : T.full) : T.notChecked;
    return '<article class="card' + (p.copyOf ? ' clone' : '') + '"><header><div><div class="name">' + esc(p.name) + '</div><div class="path">' + esc(p.path) +
      (p.copyOf ? ' · ' + esc(fill('copyOf', { name: p.copyOf })) : '') + '</div></div>' +
      (s && !s.failed ? '<div class="big ' + grade(s.score) + '">' + s.score + '</div>' : '') + '</header>' +
      (levels ? '<div class="levels" style="margin:0">' + levels + '</div>' : '') + top +
      (s?.failed ? '<div class="why">' + esc(fill('failed', { why: s.failed })) + '</div>' : '') +
      '<footer><span class="status">' + (state ? '<span class="state">' + state + '</span>' : esc(when)) + '</span><span>' +
      '<button data-check="' + esc(p.dir) + '"' + (p.state === 'checking' ? ' disabled' : '') + '>' + T.checkFull + '</button> ' +
      (s && !s.failed ? '<a href="report?dir=' + encodeURIComponent(p.dir) + '" target="_blank"><button>' + T.report + '</button></a>' : '') +
      '</span></footer></article>';
  }).join('');
  const name = projects.checking && projects.projects.find((p) => p.dir === projects.checking)?.name;
  $('#status').textContent = projects.busy ? fill('busy', { why: projects.busy }) : name ? fill(projects.queued ? 'status' : 'statusOne', { name, n: projects.queued })
    : projects.queued ? fill('statusQueued', { n: projects.queued }) : T.statusIdle;
}

async function loadProjects() {
  try { projects = await api('api/projects'); renderProjects(); } catch {}
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('button');
  if (!el) return;
  if (el.dataset.stop) return stop(el.dataset.stop.split(',').map(Number), el.dataset.ask);
  if (el.dataset.check) { el.disabled = true; projects = await api('api/check', { dir: el.dataset.check, full: true }); renderProjects(); }
  if (el.id === 'rescan') { el.disabled = true; projects = await api('api/rescan', {}); renderProjects(); el.disabled = false; }
});
$('#q').addEventListener('input', renderProjects);
$('#sort').addEventListener('change', renderProjects);

// a hidden tab stops asking, so the process list behind it goes quiet too
const tick = () => { if (document.visibilityState === 'visible') { loadMachine(); loadProjects(); } };
document.addEventListener('visibilitychange', tick);
tick();
setInterval(() => document.visibilityState === 'visible' && loadMachine(), 3000);
setInterval(() => document.visibilityState === 'visible' && loadProjects(), 5000);
`;

export function renderPage(opts: { lang: Lang; version: string }): string {
  const T = TEXT[opts.lang];
  // inside a script tag nothing may close it early
  const text = JSON.stringify(T).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="${opts.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${T.title}</title>
<style>${CSS}${PAGE_CSS}</style>
</head>
<body>
<main>
  <div class="top">
    <h1>🩺 ${T.title} <small>${opts.version}</small></h1>
    <div class="meters" id="meters"></div>
  </div>
  <p id="offline" class="why hidden">${T.offline}</p>
  <div id="alert"></div>
  <div class="grid">
    <section><h2>${T.node}</h2><div id="node"><p class="muted">…</p></div></section>
    <div>
      <section><h2>${T.servers}</h2><div id="servers"><p class="muted">…</p></div></section>
      <section><h2>${T.programs}</h2><div id="programs"><p class="muted">…</p></div></section>
    </div>
  </div>
  <h2 style="margin-top:28px">${T.projects} <span class="status" id="status"></span></h2>
  <div class="toolbar">
    <input type="search" id="q" placeholder="${T.search}">
    <select id="sort"><option value="worst">${T.sortWorst}</option><option value="name">${T.sortName}</option><option value="checked">${T.sortChecked}</option></select>
    <button id="rescan">${T.rescan}</button>
  </div>
  <div class="cards" id="cards"><p class="muted">…</p></div>
  <footer id="roots"></footer>
</main>
<script type="application/json" id="text">${text}</script>
<script>${SCRIPT}</script>
</body>
</html>`;
}
