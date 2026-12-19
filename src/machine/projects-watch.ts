import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { audit } from '../checks/audit.js';
import { findDeprecated } from '../checks/deprecated.js';
import { createContext } from '../context.js';
import { list, plural } from '../util.js';
import { dirs } from './modules.js';

const DAY = 86_400_000;
const LOCKS = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
const STATE_FILE = join(homedir(), '.doctor-project', 'notify.json');

interface State {
  projects: Record<string, { checked: number; keys: string[] }>;
}

export function readState(file = STATE_FILE): State {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as State;
  } catch {
    return { projects: {} };
  }
}

function writeState(state: State, file = STATE_FILE) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state, null, 2));
}

export async function projectsIn(root: string, depth = 2): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, left: number) => {
    if (existsSync(join(dir, 'package.json'))) {
      // a worktree is another checkout of a project that's already on the list
      const worktree = existsSync(join(dir, '.git')) && !statSync(join(dir, '.git')).isDirectory();
      if (!worktree && LOCKS.some((l) => existsSync(join(dir, l)))) out.push(dir);
      return;
    }
    if (left <= 0) return;
    for (const d of await dirs(dir)) if (!d.startsWith('.') && d !== 'node_modules') await walk(join(dir, d), left - 1);
  };
  await walk(root, depth);
  return out.slice(0, 40);
}

export interface Finding {
  key: string;
  text: string;
}

// what's worth a notification: severe holes that production installs get, and packages nobody maintains or versions pulled for a reason
export async function projectFindings(dir: string): Promise<Finding[]> {
  const ctx = await createContext(dir, { quick: true });
  const out: Finding[] = [];
  const r = await audit(ctx).catch(() => null);
  if (r && !('skip' in r)) {
    for (const v of r.vulns)
      if (v.prod && (v.severity === 'critical' || v.severity === 'high'))
        out.push({ key: `vuln:${v.name}:${v.severity}`, text: `${v.name} (${v.severity})` });
  }
  for (const d of (await findDeprecated(ctx).catch(() => null)) ?? []) {
    if (!d.stub) out.push({ key: `deprecated:${d.name}@${d.version}`, text: `${d.name} deprecated` });
  }
  return out;
}

export function news(previous: string[] | undefined, found: Finding[]): Finding[] {
  const seen = new Set(previous ?? []);
  return found.filter((f) => !seen.has(f.key));
}

export async function checkProjects(
  root: string,
  send: (title: string, body: string) => Promise<void>,
  log: (line: string) => void,
  stateFile = STATE_FILE,
) {
  const state = readState(stateFile);
  const now = Date.now();
  for (const dir of await projectsIn(root)) {
    const entry = state.projects[dir];
    if (entry && now - entry.checked < DAY) continue;
    const found = await projectFindings(dir).catch(() => null);
    if (!found) continue;
    const rank = (f: Finding) => (f.key.endsWith(':critical') ? 0 : f.key.startsWith('vuln:') ? 1 : 2);
    const fresh = news(entry?.keys, found).sort((a, b) => rank(a) - rank(b));
    state.projects[dir] = { checked: now, keys: found.map((f) => f.key) };
    writeState(state, stateFile);
    if (!fresh.length) continue;
    const vulns = fresh.filter((f) => f.key.startsWith('vuln:')).length;
    const title = `${basename(dir)}: ${[vulns && `${plural(vulns, 'package')} with serious vulnerabilities`, fresh.length - vulns && `${fresh.length - vulns} deprecated`].filter(Boolean).join(', ')}`;
    const names = list(fresh.map((f) => f.text));
    const body = `${names}${names.endsWith('…') ? '' : '.'} Run npx doctor-project in ${basename(dir)}`;
    log(`${title}  ${body}`);
    await send(title, body).catch(() => {});
  }
}
