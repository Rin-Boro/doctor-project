import type { Category, CheckOutcome, Level } from './types.js';

export const WEIGHTS: Record<Level, Partial<Record<Category, number>>> = {
  project: { dependencies: 20, structure: 20, types: 15, testing: 15, security: 15, performance: 15 },
  repo: { security: 40, git: 30, docs: 15, ci: 15 },
  machine: { processes: 50, memory: 30, ports: 20 },
};

export const LEVEL_WEIGHTS: Record<Level, number> = { project: 60, repo: 25, machine: 15 };

const DEFAULT: Record<string, number> = { ok: 1, warn: 0.5, error: 0 };

export function checkScore(o: CheckOutcome): number {
  return o.score ?? DEFAULT[o.status] ?? 1;
}

// how many points of the level score this check is worth
export function checkWeight(o: CheckOutcome, all: CheckOutcome[]): number {
  const weights = WEIGHTS[o.level];
  const present = Object.keys(weights).filter((c) => all.some((x) => x.level === o.level && x.category === c && x.status !== 'skip'));
  const total = present.reduce((s, c) => s + (weights[c as Category] ?? 0), 0);
  const siblings = all.filter((x) => x.level === o.level && x.category === o.category && x.status !== 'skip').length;
  if (!total || !siblings) return 0;
  return (((weights[o.category] ?? 0) / total) * 100) / siblings;
}

export function levelScore(level: Level, all: CheckOutcome[]): number | null {
  const active = all.filter((o) => o.level === level && o.status !== 'skip');
  if (!active.length) return null;
  const earned = active.reduce((s, o) => s + checkWeight(o, all) * checkScore(o), 0);
  return Math.round(earned);
}

export function overallScore(levels: Partial<Record<Level, number | null>>): number {
  let earned = 0;
  let total = 0;
  for (const [level, score] of Object.entries(levels) as [Level, number | null][]) {
    if (score == null) continue;
    earned += score * LEVEL_WEIGHTS[level];
    total += LEVEL_WEIGHTS[level];
  }
  return total ? Math.round(earned / total) : 0;
}

export interface CategoryScore {
  category: Category;
  earned: number;
  max: number;
}

// where a level's points go: what each category could give and what it gave
export function categoryScores(level: Level, all: CheckOutcome[]): CategoryScore[] {
  return (Object.keys(WEIGHTS[level]) as Category[])
    .map((category) => {
      const active = all.filter((o) => o.level === level && o.category === category && o.status !== 'skip');
      const max = active.reduce((s, o) => s + checkWeight(o, all), 0);
      const earned = active.reduce((s, o) => s + checkWeight(o, all) * checkScore(o), 0);
      return { category, earned, max };
    })
    .filter((c) => c.max > 0);
}
