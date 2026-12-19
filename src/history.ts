import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Report } from './doctor.js';
import { run } from './exec.js';
import { checkScore } from './score.js';

export interface Entry {
  date: string;
  commit?: string;
  branch?: string;
  score: number;
  levels: Report['levels'];
  // check id → 0..1
  checks: Record<string, number>;
}

export interface Trend {
  delta: number;
  since: string;
}

const FILE = '.doctor-project/history.json';
const MAX = 200;

export function readHistory(root: string): Entry[] {
  try {
    const list = JSON.parse(readFileSync(join(root, FILE), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function saveHistory(root: string, report: Report): Promise<Entry> {
  const git = async (...args: string[]) => {
    const r = await run('git', args, { cwd: root });
    return r.code === 0 ? r.stdout.trim() || undefined : undefined;
  };
  const entry: Entry = {
    date: new Date().toISOString(),
    commit: await git('rev-parse', '--short', 'HEAD'),
    branch: await git('branch', '--show-current'),
    score: report.score,
    levels: report.levels,
    checks: Object.fromEntries(report.checks.filter((c) => c.status !== 'skip').map((c) => [c.id, Math.round(checkScore(c) * 100) / 100])),
  };
  const file = join(root, FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify([...readHistory(root), entry].slice(-MAX), null, 2)}\n`);
  return entry;
}

export function trendOf(history: Entry[], score: number): Trend | null {
  const last = history.at(-1);
  if (!last) return null;
  const since = new Date(last.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return { delta: score - last.score, since };
}
