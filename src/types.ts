import type { Context } from './context.js';

export type Level = 'project' | 'repo' | 'machine';

export type Category =
  | 'dependencies'
  | 'structure'
  | 'types'
  | 'testing'
  | 'security'
  | 'performance'
  | 'git'
  | 'ci'
  | 'docs'
  | 'processes'
  | 'memory'
  | 'ports';

export type Status = 'ok' | 'warn' | 'error' | 'skip';

export interface Issue {
  message: string;
  file?: string;
}

export interface Result {
  status: Status;
  summary: string;
  issues?: Issue[];
  // what to tell the user to do; shown in recommendations
  advice?: string;
  command?: string;
  minutes?: number;
  // 0..1, how much of the check's share is kept. Defaults: ok=1, warn=0.5, error=0
  score?: number;
}

export interface Check {
  id: string;
  level: Level;
  category: Category;
  slow?: boolean;
  // runs the project's own scripts; only with --measure
  measure?: boolean;
  // finds things by reading code patterns, not from a compiler, the registry or the schema: right most of the time, not always
  heuristic?: boolean;
  run(ctx: Context): Promise<Result>;
}

export interface CheckOutcome extends Result {
  id: string;
  level: Level;
  category: Category;
  ms: number;
  heuristic?: boolean;
}
