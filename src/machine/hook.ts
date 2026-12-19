import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MARK = 'session-cleanup';

interface HookEntry {
  type: string;
  command: string;
  timeout?: number;
}
interface HookGroup {
  matcher?: string;
  hooks: HookEntry[];
}
type Settings = { hooks?: Record<string, HookGroup[]> } & Record<string, unknown>;

export function settingsFile(project?: string): string {
  return project ? join(resolve(project), '.claude', 'settings.json') : join(homedir(), '.claude', 'settings.json');
}

// a global install keeps working; a copy npx unpacked into its cache may be gone tomorrow
function command(): string {
  const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
  if (/[\\/]_npx[\\/]/.test(cli)) return `npx -y doctor-project ${MARK}`;
  return `node "${cli.replace(/\\/g, '/')}" ${MARK}`;
}

function read(file: string): Settings {
  if (!existsSync(file)) return {};
  const text = readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as Settings;
  } catch {
    throw new Error(`${file} is not valid JSON; fix it first so nothing in it gets lost`);
  }
}

function installed(s: Settings): boolean {
  return (s.hooks?.SessionEnd ?? []).some((g) => g.hooks?.some((h) => h.command?.includes(MARK)));
}

export function hookStatus(project?: string): { file: string; installed: boolean } {
  const file = settingsFile(project);
  return { file, installed: installed(read(file)) };
}

export function installHook(project?: string): { file: string; changed: boolean; command: string } {
  const file = settingsFile(project);
  const s = read(file);
  const cmd = command();
  if (installed(s)) return { file, changed: false, command: cmd };
  s.hooks ??= {};
  s.hooks.SessionEnd ??= [];
  s.hooks.SessionEnd.push({ hooks: [{ type: 'command', command: cmd, timeout: 30 }] });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(s, null, 2)}\n`);
  return { file, changed: true, command: cmd };
}

export function uninstallHook(project?: string): { file: string; changed: boolean } {
  const file = settingsFile(project);
  const s = read(file);
  if (!installed(s)) return { file, changed: false };
  const groups = s
    .hooks!.SessionEnd!.map((g) => ({ ...g, hooks: g.hooks.filter((h) => !h.command?.includes(MARK)) }))
    .filter((g) => g.hooks.length);
  if (groups.length) s.hooks!.SessionEnd = groups;
  else delete s.hooks!.SessionEnd;
  if (!Object.keys(s.hooks!).length) delete s.hooks;
  writeFileSync(file, `${JSON.stringify(s, null, 2)}\n`);
  return { file, changed: true };
}
