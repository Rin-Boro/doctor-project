import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { installerName, installerUrl } from '../src/app.js';

describe('app install', () => {
  it('points at the asset the release workflow uploads', () => {
    expect(installerUrl('0.2.0')).toBe(
      'https://github.com/Rin-Boro/doctor-project/releases/download/v0.2.0/doctor-project-0.2.0-x64-setup.exe',
    );
    const workflow = readFileSync(new URL('../.github/workflows/app.yml', import.meta.url), 'utf8');
    expect(workflow).toContain(installerName('${VERSION}'));
  });

  it('keeps the app version in step with the package', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const cargo = readFileSync(new URL('../app/src-tauri/Cargo.toml', import.meta.url), 'utf8');
    expect(/^version = "(.+)"/m.exec(cargo)?.[1]).toBe(pkg.version);
  });
});
