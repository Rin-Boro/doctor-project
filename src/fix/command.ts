import { resolve } from 'node:path';
import * as p from '@clack/prompts';
import pc from 'picocolors';
import { createContext } from '../context.js';
import { diagnose } from '../doctor.js';
import { run } from '../exec.js';
import { plural } from '../util.js';
import { planFixes, type Fix } from './fixers.js';

export interface FixOptions {
  dir?: string;
  yes?: boolean;
  dryRun?: boolean;
  allowDirty?: boolean;
  json?: boolean;
}

// fixes should land on a clean tree, so git diff shows exactly what they did
export async function notUndoable(root: string): Promise<string | null> {
  const status = await run('git', ['status', '--porcelain'], { cwd: root });
  if (status.code !== 0) return 'Not a git repository, so fixes could not be undone.';
  if (status.stdout.trim()) return 'There are uncommitted changes. Commit or stash them first, so the fixes are easy to review and undo.';
  return null;
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

function show(fixes: Fix[]) {
  for (const f of fixes) {
    console.log(`  ${f.safe ? pc.green('●') : pc.dim('○')} ${f.title}`);
    for (const line of f.preview.slice(0, 8)) console.log(pc.dim(`      ${line}`));
    if (f.preview.length > 8) console.log(pc.dim(`      … and ${f.preview.length - 8} more`));
  }
  console.log(pc.dim(`\n  ● applied with --yes   ○ only when you pick it\n`));
}

export async function fixCommand(opts: FixOptions) {
  const root = resolve(opts.dir ?? '.');
  const interactive = !opts.yes && !opts.dryRun;
  if (interactive && !process.stdin.isTTY) fail('fix asks what to apply; without a terminal use --yes (safe fixes only) or --dry-run');

  if (!opts.dryRun && !opts.allowDirty) {
    const blocker = await notUndoable(root);
    if (blocker) fail(`${blocker} Pass --allow-dirty to go ahead anyway.`);
  }

  const ctx = await createContext(root, { quick: true });
  const [before, fixes] = await Promise.all([diagnose(root, { quick: true, machine: false }), planFixes(ctx)]);

  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify(
        fixes.map(({ id, title, preview, safe }) => ({ id, title, preview, safe })),
        null,
        2,
      )}\n`,
    );
    if (opts.dryRun) return;
  }
  if (!fixes.length) {
    if (!opts.json)
      console.log(`\n  ${pc.green('Nothing doctor-project can fix on its own.')} The rest of the report needs a human (or an agent).\n`);
    return;
  }
  if (!opts.json) {
    console.log(`\n  ${pc.bold('🩺 Doctor Project')}  fix ${pc.dim(`(health ${before.score}/100)`)}\n`);
    show(fixes);
  }
  if (opts.dryRun) return;

  let chosen = fixes.filter((f) => f.safe);
  if (interactive) {
    const picked = await p.multiselect({
      message: 'Apply these fixes? (space to toggle)',
      options: fixes.map((f, i) => ({ value: i, label: f.title, hint: f.safe ? undefined : 'review after' })),
      initialValues: fixes.flatMap((f, i) => (f.safe ? [i] : [])),
      required: false,
    });
    if (p.isCancel(picked)) return p.cancel('Nothing changed.');
    chosen = fixes.filter((_, i) => picked.includes(i));
  }
  if (!chosen.length) return console.log('  Nothing selected.\n');

  let applied = 0;
  for (const f of chosen) {
    try {
      await f.apply();
      applied++;
      console.log(`  ${pc.green('✓')} ${f.title}`);
    } catch (err) {
      console.log(`  ${pc.red('✗')} ${f.title}: ${(err as Error).message}`);
    }
  }
  const after = await diagnose(root, { quick: true, machine: false });
  const delta = after.score - before.score;
  const change = delta > 0 ? pc.green(`↑ ${delta}`) : delta < 0 ? pc.red(`↓ ${-delta}`) : pc.dim('no change');
  console.log(`\n  ${plural(applied, 'fix')} applied. Health ${before.score} → ${pc.bold(String(after.score))}  ${change}`);
  console.log(pc.dim('  Look through git status and git diff before committing.\n'));
}
