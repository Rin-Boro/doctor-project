import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Report } from './doctor.js';
import type { CheckOutcome, Issue } from './types.js';

// next to doctor-project.config.json, and committed with it: the whole team compares against the same list
export const BASELINE_FILE = 'doctor-project.baseline.json';

export interface Baseline {
  created: string;
  score: number;
  // fingerprint → how many times it was there
  known: Record<string, number>;
}

export interface Comparison {
  since: string;
  score: number;
  added: { check: string; summary: string; issue?: Issue }[];
  fixed: number;
  known: number;
}

// line numbers move with every edit above, and counts in messages change ("412 KB"): neither makes an issue new
const norm = (s: string) => s.replace(/\d+(\.\d+)?/g, '#');
const place = (file?: string) => (file ?? '').replace(/:\d+(:\d+)?$/, '');

function* fingerprints(c: CheckOutcome): Generator<[string, Issue | undefined]> {
  if (c.status !== 'warn' && c.status !== 'error') return;
  // a finding with no list ("No code formatter") is one item
  if (!c.issues?.length) {
    yield [`${c.id}\t\t${norm(c.summary)}`, undefined];
    return;
  }
  for (const i of c.issues) yield [`${c.id}\t${place(i.file)}\t${norm(i.message)}`, i];
}

// what this computer runs isn't the project's to answer for
const counted = (report: Report) => report.checks.filter((c) => c.level !== 'machine');

export function makeBaseline(report: Report): Baseline {
  const known: Record<string, number> = {};
  for (const c of counted(report)) for (const [key] of fingerprints(c)) known[key] = (known[key] ?? 0) + 1;
  return { created: new Date().toISOString(), score: report.score, known };
}

export function readBaseline(root: string): Baseline | null {
  const file = join(root, BASELINE_FILE);
  if (!existsSync(file)) return null;
  try {
    const b = JSON.parse(readFileSync(file, 'utf8'));
    return b && typeof b.known === 'object' ? b : null;
  } catch {
    return null;
  }
}

export function writeBaseline(root: string, report: Report): Baseline {
  const b = makeBaseline(report);
  writeFileSync(join(root, BASELINE_FILE), `${JSON.stringify(b, null, 1)}\n`);
  return b;
}

export function compare(report: Report, baseline: Baseline): Comparison {
  const left = { ...baseline.known };
  const added: Comparison['added'] = [];
  let known = 0;
  for (const c of counted(report)) {
    for (const [key, issue] of fingerprints(c)) {
      if (left[key] > 0) {
        left[key]--;
        known++;
      } else added.push({ check: c.id, summary: c.summary, issue });
    }
  }
  const fixed = Object.values(left).reduce((s, n) => s + n, 0);
  const since = new Date(baseline.created).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return { since, score: baseline.score, added, fixed, known };
}
