import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { Context } from '../context.js';
import { addDevCmd, removeCmd } from '../checks/dependencies.js';
import { misplacedDevTools } from '../checks/performance.js';
import { ENV_EXAMPLES, envUsage, NODE_PIN } from '../checks/security.js';
import { knip } from '../engines.js';
import { run } from '../exec.js';
import { ignoreGaps } from '../repo/checks.js';
import { misplaced } from '../structure/checks.js';
import { list, plural } from '../util.js';
import { Mover } from './move.js';

export interface Fix {
  id: string;
  title: string;
  // what will change, shown before anything is touched
  preview: string[];
  // picked by default; the rest is offered but left to the user
  safe: boolean;
  apply(): Promise<void>;
}

async function sh(ctx: Context, line: string) {
  const [cmd, ...args] = line.split(' ');
  const res = await run(cmd, args, { cwd: ctx.root, timeout: 300_000 });
  if (res.code !== 0) throw new Error(`${line} failed: ${(res.stderr || res.stdout).trim().split('\n').slice(-3).join(' ')}`);
}

const ENV_IGNORE = ['.env', '.env.*', '!.env.example'];

function gitignore(ctx: Context): Fix[] {
  if (!ctx.git) return [];
  const missing = ignoreGaps(ctx);
  if (missing && !missing.length) return [];
  const lines =
    missing === null
      ? ['node_modules', 'dist', 'coverage', ...ENV_IGNORE, '.DS_Store']
      : missing.flatMap((m) => (m === '.env' ? ENV_IGNORE : [m]));
  return [
    {
      id: 'gitignore',
      title: missing === null ? 'Create .gitignore' : `Add ${list(missing)} to .gitignore`,
      preview: lines.map((l) => `+ ${l}`),
      safe: true,
      async apply() {
        const file = join(ctx.root, '.gitignore');
        const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
        const gap = before && !before.endsWith('\n') ? '\n' : '';
        appendFileSync(file, `${gap}${lines.join('\n')}\n`);
      },
    },
  ];
}

function committedEnv(ctx: Context): Fix[] {
  if (!ctx.git) return [];
  const env = [...ctx.tracked].filter((f) => /(^|\/)\.env(\.[\w-]+)?$/.test(f) && !/\.(example|sample|template|dist)$/.test(f));
  const modules = [...ctx.tracked].some((f) => f.startsWith('node_modules/'));
  const fixes: Fix[] = [];
  if (env.length) {
    fixes.push({
      id: 'committed-env',
      title: `Stop tracking ${list(env)}`,
      preview: [...env.map((f) => `git rm --cached ${f}   (the file stays on disk)`), 'The secrets are still in git history: rotate them.'],
      safe: true,
      apply: () => sh(ctx, `git rm --cached --quiet ${env.join(' ')}`),
    });
  }
  if (modules) {
    fixes.push({
      id: 'committed-env',
      title: 'Stop tracking node_modules',
      preview: ['git rm -r --cached node_modules   (the folder stays on disk)'],
      safe: true,
      apply: () => sh(ctx, 'git rm -r --cached --quiet node_modules'),
    });
  }
  return fixes;
}

function nodeVersion(ctx: Context): Fix[] {
  if (!ctx.pkg || ctx.pkg.engines?.node || ctx.pkg.volta || NODE_PIN.some((f) => existsSync(join(ctx.root, f)))) return [];
  const major = process.versions.node.split('.')[0];
  return [
    {
      id: 'lockfile',
      title: `Pin Node ${major} in .nvmrc`,
      preview: [`+ .nvmrc: ${major}   (the version running repodoctor now)`],
      safe: true,
      apply: async () => writeFileSync(join(ctx.root, '.nvmrc'), `${major}\n`),
    },
  ];
}

function envExample(ctx: Context): Fix[] {
  if (ENV_EXAMPLES.some((f) => existsSync(join(ctx.root, f)))) return [];
  const { vars } = envUsage(ctx);
  if (!vars.length) return [];
  return [
    {
      id: 'env-validation',
      title: `Create .env.example with ${plural(vars.length, 'variable')}`,
      preview: vars.map((v) => `+ ${v}=`),
      // in a CLI or library env vars are usually optional settings, not something every setup needs
      safe: ctx.frameworks.length > 0 || Boolean(ctx.pkg?.scripts?.start),
      apply: async () => writeFileSync(join(ctx.root, '.env.example'), `${vars.map((v) => `${v}=`).join('\n')}\n`),
    },
  ];
}

async function unusedDeps(ctx: Context): Promise<Fix[]> {
  if (!ctx.pkg) return [];
  const report = await knip(ctx);
  if (!report) return [];
  const deps = [...report.dependencies, ...report.devDependencies];
  const byManifest = new Map<string, string[]>();
  for (const d of deps) byManifest.set(d.file, [...(byManifest.get(d.file) ?? []), d.name]);
  const fixes: Fix[] = [];
  if (deps.length) {
    const commands = [...byManifest].map(([file, names]) => removeCmd(ctx, names, file));
    fixes.push({
      id: 'deps-unused',
      title: `Remove ${plural(deps.length, 'unused dependency')}`,
      preview: commands.map((c) => `$ ${c}`),
      safe: true,
      async apply() {
        for (const c of commands) await sh(ctx, c);
      },
    });
  }
  if (report.files.length) {
    const files = report.files;
    fixes.push({
      id: 'dead-code',
      title: `Delete ${plural(files.length, 'unused file')}`,
      preview: files.map((f) => `- ${f}`),
      // knip can miss dynamic imports and files loaded by tools, so this one is opt-in
      safe: false,
      async apply() {
        for (const f of files) rmSync(join(ctx.root, f), { force: true });
      },
    });
  }
  return fixes;
}

async function devTools(ctx: Context): Promise<Fix[]> {
  // unused ones get removed instead of moved
  const unused = new Set((await knip(ctx))?.dependencies.map((d) => d.name));
  const names = misplacedDevTools(ctx).filter((n) => !unused.has(n));
  if (!names.length) return [];
  const cmd = addDevCmd(ctx, names.join(' '));
  return [
    { id: 'dev-in-deps', title: `Move ${list(names)} to devDependencies`, preview: [`$ ${cmd}`], safe: true, apply: () => sh(ctx, cmd) },
  ];
}

function lockfiles(ctx: Context): Fix[] {
  // only when package.json says which manager is meant; otherwise it's a guess
  const declared = typeof ctx.pkg?.packageManager === 'string' ? ctx.pkg.packageManager.split('@')[0] : '';
  if (ctx.lockfiles.length < 2 || !declared) return [];
  const extra = ctx.lockfiles.filter((f) => !f.startsWith(declared === 'npm' ? 'package-lock' : declared));
  if (!extra.length || extra.length === ctx.lockfiles.length) return [];
  return [
    {
      id: 'lockfile',
      title: `Delete ${list(extra)} (package.json says ${declared})`,
      preview: extra.map((f) => `- ${f}`),
      safe: true,
      async apply() {
        for (const f of extra) rmSync(join(ctx.root, f), { force: true });
      },
    },
  ];
}

function placement(ctx: Context): Fix[] {
  const found = misplaced(ctx);
  if (!Array.isArray(found)) return [];
  const mover = new Mover(ctx);
  const fixes: Fix[] = [];
  for (const m of found) {
    // pulling a component out of a page means editing code, not moving a file
    if (m.moving !== m.file || posix.basename(m.file).startsWith('index.')) continue;
    if (existsSync(join(ctx.root, m.target))) continue;
    const affected = mover.affected(m.file);
    fixes.push({
      id: 'structure-placement',
      title: `Move ${m.file} to ${m.target}`,
      preview: [
        `${m.file} → ${m.target}`,
        ...(affected.length ? [`imports updated in ${plural(affected.length, 'file')}: ${list(affected, 4)}`] : []),
      ],
      safe: false,
      apply: async () => {
        await mover.move(m.file, m.target);
      },
    });
  }
  return fixes;
}

export async function planFixes(ctx: Context): Promise<Fix[]> {
  return [
    ...gitignore(ctx),
    ...committedEnv(ctx),
    ...nodeVersion(ctx),
    ...envExample(ctx),
    ...lockfiles(ctx),
    ...(await devTools(ctx)),
    ...(await unusedDeps(ctx)),
    ...placement(ctx),
  ];
}
