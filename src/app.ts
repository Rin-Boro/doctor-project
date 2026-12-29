import { execFileSync, spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO = 'Rin-Boro/doctor-project';
const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Doctor Project';

export function installerName(version: string): string {
  return `doctor-project-${version}-x64-setup.exe`;
}

export function installerUrl(version: string): string {
  return `https://github.com/${REPO}/releases/download/v${version}/${installerName(version)}`;
}

export interface Installed {
  version?: string;
  uninstaller: string;
}

function regValue(name: string): string | undefined {
  try {
    const out = execFileSync('reg', ['query', KEY, '/v', name], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return /REG_SZ\s+(.+)/.exec(out)?.[1].trim();
  } catch {
    return undefined;
  }
}

export function installed(): Installed | undefined {
  if (process.platform !== 'win32') return undefined;
  const uninstaller = regValue('UninstallString')?.replace(/^"|"$/g, '');
  if (!uninstaller || !existsSync(uninstaller)) return undefined;
  return { version: regValue('DisplayVersion'), uninstaller };
}

function windowsOnly(): boolean {
  if (process.platform === 'win32') return true;
  console.error('The tray app is Windows only for now. The dashboard works everywhere: doctor-project dashboard');
  process.exitCode = 2;
  return false;
}

export async function installApp(version: string, silent: boolean): Promise<void> {
  if (!windowsOnly()) return;
  const now = installed();
  if (now?.version === version) {
    console.log(`Doctor Project ${version} is already installed. Run it from the Start menu.`);
    return;
  }
  const url = installerUrl(version);
  console.log(`Downloading ${url}`);
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    console.error(`Download failed: ${(err as Error).message}`);
    process.exitCode = 1;
    return;
  }
  if (!res.ok) {
    console.error(
      res.status === 404
        ? `No installer for ${version} yet. See https://github.com/${REPO}/releases`
        : `Download failed: HTTP ${res.status}`,
    );
    process.exitCode = 1;
    return;
  }
  const file = join(tmpdir(), installerName(version));
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  // the installer is not signed, so Windows SmartScreen may ask first
  spawn(file, silent ? ['/S'] : [], { detached: true, stdio: 'ignore' }).unref();
  console.log(silent ? 'Installing in the background; the icon appears in the tray when it is done.' : 'The installer is open.');
}

export function uninstallApp(): void {
  if (!windowsOnly()) return;
  const now = installed();
  if (!now) {
    console.log('Doctor Project is not installed.');
    return;
  }
  spawn(now.uninstaller, [], { detached: true, stdio: 'ignore' }).unref();
  console.log('The uninstaller is open.');
}

export function appStatus(version: string): void {
  if (!windowsOnly()) return;
  const now = installed();
  if (!now) console.log('Not installed. Run: doctor-project app install');
  else if (now.version && now.version !== version)
    console.log(`Installed: ${now.version}, this CLI is ${version}. Run doctor-project app install to update.`);
  else console.log(`Installed: ${now.version ?? 'unknown version'}`);
}
