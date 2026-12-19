// Runs the checks over real projects and shows what changed since the last accepted run.
// Every change to a check should leave this quiet, or the new findings should be ones you agree with.
//
//   .corpus/projects.txt   one path per line (a project or a folder of projects), # for comments
//   .corpus/wrong.txt      known false positives: check id, a tab, a piece of the finding; they're counted, not listed
//
//   npm run corpus                 compare
//   npm run corpus -- --accept     save the current findings as the new snapshot
//   npm run corpus -- --only foo   just the projects whose path contains foo
//
// .corpus is git-ignored: the paths and findings belong to other people's code.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, '..', 'dist');
if (!existsSync(join(dist, 'doctor.js'))) {
  console.error('Build first: npm run build');
  process.exit(1);
}
const { diagnose } = await import(new URL(`file:///${join(dist, 'doctor.js').replace(/\\/g, '/')}`));
const { makeBaseline } = await import(new URL(`file:///${join(dist, 'baseline.js').replace(/\\/g, '/')}`));
const { findProjects, isWorkspace } = await import(new URL(`file:///${join(dist, 'workspace.js').replace(/\\/g, '/')}`));

const dir = join(here, '..', '.corpus');
const args = process.argv.slice(2);
const accept = args.includes('--accept');
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined;
const SHOW = 8;

const lines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
    : [];

const listed = lines(join(dir, 'projects.txt'));
if (!listed.length) {
  mkdirSync(dir, { recursive: true });
  console.error(`No projects yet: list them in ${join(dir, 'projects.txt')}, one path per line`);
  process.exit(1);
}
const wrong = lines(join(dir, 'wrong.txt')).map((l) => l.split('\t'));
const isWrong = (fp) => wrong.some(([check, piece]) => fp.startsWith(`${check}\t`) && (!piece || fp.includes(piece)));

const roots = listed.flatMap((p) => {
  const root = resolve(p);
  if (!existsSync(root)) {
    console.error(`missing: ${root}`);
    return [];
  }
  return isWorkspace(root)
    ? findProjects(root)
        .projects.filter((x) => !x.copyOf)
        .map((x) => x.dir)
    : [root];
});

const slug = (root) =>
  root
    .replace(/^[a-z]:/i, '')
    .split(/[\\/]+/)
    .filter(Boolean)
    .slice(-3)
    .join('-')
    .replace(/[^\w.-]/g, '_');

const show = (fp) => {
  const [check, file, message] = fp.split('\t');
  return `${check}  ${file ? `${file}  ` : ''}${message}`;
};

let changed = 0;
for (const root of roots.filter((r) => !only || r.includes(only))) {
  const started = Date.now();
  let report;
  try {
    report = await diagnose(root, { quick: true, machine: false });
  } catch (e) {
    console.log(`\n${basename(root)}  failed: ${e.message}`);
    changed++;
    continue;
  }
  const now = { score: report.score, known: makeBaseline(report).known, checks: {} };
  for (const c of report.checks) if (c.level !== 'machine') now.checks[c.id] = `${c.status}\t${c.summary}`;

  const file = join(dir, `${slug(root)}.json`);
  const before = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  const secs = `${((Date.now() - started) / 1000).toFixed(0)}s`;
  const flagged = Object.keys(now.known).filter(isWrong).length;
  const tail = flagged ? `, ${flagged} known false positives still reported` : '';

  if (accept || !before) {
    writeFileSync(file, JSON.stringify(now, null, 2));
    console.log(`${basename(root)}  ${now.score}  ${before ? 'accepted' : 'first snapshot'}  ${secs}${tail}`);
    continue;
  }

  const added = Object.keys(now.known).filter((k) => !(k in before.known));
  const gone = Object.keys(before.known).filter((k) => !(k in now.known));
  const statuses = Object.keys({ ...before.checks, ...now.checks }).filter((id) => before.checks[id] !== now.checks[id]);
  const quiet = !added.length && !gone.length && !statuses.length && before.score === now.score;
  if (quiet) {
    console.log(`${basename(root)}  ${now.score}  no change  ${secs}${tail}`);
    continue;
  }
  changed++;
  const score = before.score === now.score ? `${now.score}` : `${before.score} → ${now.score}`;
  console.log(`\n${basename(root)}  ${score}  +${added.length} new, −${gone.length} gone  ${secs}${tail}`);
  for (const id of statuses) {
    const [b = 'none', bs = ''] = (before.checks[id] ?? '').split('\t');
    const [a = 'none', as = ''] = (now.checks[id] ?? '').split('\t');
    console.log(`  ~ ${id}: ${b} "${bs}" → ${a} "${as}"`);
  }
  for (const fp of added.slice(0, SHOW)) console.log(`  + ${show(fp)}${isWrong(fp) ? '  (known wrong)' : ''}`);
  if (added.length > SHOW) console.log(`    … ${added.length - SHOW} more new`);
  for (const fp of gone.slice(0, SHOW)) console.log(`  - ${show(fp)}`);
  if (gone.length > SHOW) console.log(`    … ${gone.length - SHOW} more gone`);
}

if (!accept && changed) console.log(`\n${changed} project(s) changed. If that's right: npm run corpus -- --accept`);
process.exit(0);
