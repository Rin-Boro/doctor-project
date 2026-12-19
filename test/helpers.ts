import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const made: string[] = [];

export function fixture(
  files: Record<string, string | Buffer | object>,
  opts: { git?: boolean; force?: string[]; installed?: boolean } = {},
): string {
  const root = mkdtempSync(join(tmpdir(), 'doctor-project-test-'));
  made.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content, null, 2));
  }
  if (opts.git) {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('add', '-A');
    // files a careless commit would sneak past .gitignore
    if (opts.force?.length) git('add', '-f', ...opts.force);
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  }
  // knip-based checks skip projects without node_modules; an empty one is enough for them to run
  if (opts.installed) mkdirSync(join(root, 'node_modules'), { recursive: true });
  return root;
}

export function cleanup() {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}
