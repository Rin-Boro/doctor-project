import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import type { Report } from '../doctor.js';
import { lastActive } from '../machine/modules.js';
import { findProjects, isWorkspace } from '../workspace.js';

export interface Found {
  dir: string;
  name: string;
  // the folder it was found in
  root: string;
  // from the folder above the root: GitHub/shop
  path: string;
  copyOf?: string;
}

export interface Summary {
  dir: string;
  score: number;
  levels: Report['levels'];
  errors: number;
  warns: number;
  // the worst few findings, as the checks wrote them
  top: { status: string; summary: string }[];
  checked: number;
  // newest change in the project when it was checked
  changed: number;
  quick: boolean;
  failed?: string;
}

const HOME = homedir();
const FOLDERS = [
  'GitHub',
  'github',
  'Projects',
  'projects',
  'code',
  'Code',
  'dev',
  'src',
  'repos',
  'work',
  'Documents/GitHub',
  'source/repos',
  'WebstormProjects',
];
const DAY = 86_400_000;

export const STORE = join(HOME, '.doctor-project', 'dashboard');

// C:\, D:\ and the rest that are there; on Windows code often lives right at the top of a drive
function drives(): string[] {
  if (process.platform !== 'win32') return [];
  return 'CDEFGH'
    .split('')
    .map((l) => `${l}:\\`)
    .filter((d) => existsSync(d));
}

// where people keep their code; only the ones that exist
export function defaultRoots(home = HOME, tops = drives()): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const base of [home, ...tops]) {
    for (const f of FOLDERS) {
      const dir = join(base, f);
      // GitHub and github are one folder on Windows and macOS
      const key = dir.toLowerCase();
      if (seen.has(key) || !existsSync(dir)) continue;
      seen.add(key);
      out.push(dir);
    }
  }
  return out;
}

export function discover(roots: string[]): Found[] {
  const byDir = new Map<string, Found>();
  const add = (dir: string, root: string, copyOf?: string) => {
    const key = dir.toLowerCase();
    if (byDir.has(key)) return;
    const path = relative(dirname(root), dir).replace(/\\/g, '/');
    byDir.set(key, { dir, name: basename(dir), root, path, ...(copyOf && { copyOf }) });
  };
  const visit = (dir: string, root: string, copyOf?: string, depth = 0) => {
    // a folder of repositories with a stray package.json on top is not one project
    if (depth < 2 && (dir === root || !existsSync(join(dir, '.git'))) && isWorkspace(dir)) {
      for (const p of findProjects(dir).projects) visit(p.dir, root, p.copyOf, depth + 1);
    } else add(dir, root, copyOf);
  };
  for (const root of roots) {
    // a root can be a project itself
    if (existsSync(join(root, 'package.json')) && !isWorkspace(root)) add(root, root);
    else visit(root, root);
  }
  return [...byDir.values()];
}

export function summarize(report: Report, changed: number, quick: boolean, now = Date.now()): Summary {
  const bad = report.checks.filter((c) => c.status === 'error' || c.status === 'warn');
  const order = { error: 0, warn: 1 } as Record<string, number>;
  return {
    dir: report.root,
    score: report.score,
    levels: report.levels,
    errors: bad.filter((c) => c.status === 'error').length,
    warns: bad.filter((c) => c.status === 'warn').length,
    top: [...bad]
      .sort((a, b) => order[a.status] - order[b.status])
      .slice(0, 3)
      .map((c) => ({ status: c.status, summary: c.summary })),
    checked: now,
    changed,
    quick,
  };
}

// worth checking again: never checked, edited since, or a day old
export function isStale(s: Summary | undefined, changed: number, now = Date.now()): boolean {
  return !s || changed > s.changed || now - s.checked > DAY;
}

export const newestChange = (dir: string) => lastActive(dir);

const idOf = (dir: string) => createHash('sha1').update(dir.toLowerCase()).digest('hex').slice(0, 16);

// summaries in one small file the page reads often, full reports one per project for when someone opens them
export class Store {
  constructor(private dir = STORE) {}

  private get index() {
    return join(this.dir, 'index.json');
  }

  summaries(): Record<string, Summary> {
    try {
      return JSON.parse(readFileSync(this.index, 'utf8')) as Record<string, Summary>;
    } catch {
      return {};
    }
  }

  save(summary: Summary, report?: Report) {
    mkdirSync(join(this.dir, 'reports'), { recursive: true });
    if (report) writeFileSync(join(this.dir, 'reports', `${idOf(summary.dir)}.json`), JSON.stringify(report));
    const all = this.summaries();
    all[summary.dir.toLowerCase()] = summary;
    // written aside and moved, so a page reading it mid-write never gets half a file
    const tmp = `${this.index}.tmp`;
    writeFileSync(tmp, JSON.stringify(all));
    renameSync(tmp, this.index);
  }

  report(dir: string): Report | null {
    try {
      return JSON.parse(readFileSync(join(this.dir, 'reports', `${idOf(dir)}.json`), 'utf8')) as Report;
    } catch {
      return null;
    }
  }
}
