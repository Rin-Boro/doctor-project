import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import * as p from '@clack/prompts';
import pc from 'picocolors';
import { renderMachine, since } from '../reporters/machine.js';
import { bytes, list, plural } from '../util.js';
import { cleanCache, packageCaches, type PackageCache } from './caches.js';
import { cleanJunk, machineJunk, type Junk } from './junk.js';
import { removeRegenerable, staleProjects } from './modules.js';
import { ago, bunch, scanMachine, type NodeApp } from './scan.js';
import { servers } from './servers.js';
import { stopApps } from './stop.js';

export interface MachineOptions {
  dir?: string;
  clean?: boolean;
  yes?: boolean;
  olderThan?: string;
  modules?: boolean;
  json?: boolean;
  watch?: boolean;
  interval?: string;
  caches?: boolean;
  allServers?: boolean;
}

export function parseAge(text: string): number | null {
  const m = text.trim().match(/^(\d+(?:\.\d+)?)\s*(m|min|h|d)$/i);
  if (!m) return null;
  const unit = { m: 60_000, min: 60_000, h: 3_600_000, d: 86_400_000 }[m[2].toLowerCase() as 'm' | 'min' | 'h' | 'd'];
  return Number(m[1]) * unit;
}

// run inside a project, the forgotten ones are usually its siblings
function modulesRoot(dir?: string): string {
  if (dir) return resolve(dir);
  const cwd = process.cwd();
  return existsSync(join(cwd, 'package.json')) ? dirname(cwd) : cwd;
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

export async function machineCommand(opts: MachineOptions) {
  const minAge = opts.olderThan ? parseAge(opts.olderThan) : 0;
  if (minAge === null) fail(`Can't read --older-than ${opts.olderThan}, use something like 30m, 2h or 1d`);
  if (opts.yes && !opts.olderThan) fail('--yes needs --older-than, so only processes you clearly forgot about get stopped');
  if (opts.clean && !opts.yes && !process.stdin.isTTY)
    fail('--clean asks what to stop; without a terminal use --clean --yes --older-than 2h');

  const root = modulesRoot(opts.dir);
  if (opts.watch) {
    const seconds = Number(opts.interval ?? 3);
    if (!(seconds >= 1)) fail('--interval is in seconds, 1 or more');
    const { watchMachine } = await import('./watch.js');
    return watchMachine({ intervalMs: seconds * 1000, modulesRoot: root });
  }
  const [scan, stale, caches] = await Promise.all([
    scanMachine().catch((err: Error) => fail(`Couldn't read the process list: ${err.message}`)),
    opts.modules === false ? null : staleProjects(root),
    opts.caches === false ? null : packageCaches(),
  ]);
  const { apps, snapshot } = scan;
  const running = [...snapshot.procs.values()].map((x) => x.cmd ?? '').filter(Boolean);
  const junk =
    opts.caches === false ? null : await machineJunk({ root, running, stale: stale?.map((x) => x.dir) }).catch(() => [] as Junk[]);
  const listening = servers(snapshot, apps);
  const now = snapshot.taken;
  // with --older-than, younger processes don't count as abandoned
  for (const app of apps) if (now - app.started < minAge!) app.reasons = [];

  if (opts.json && !opts.clean) {
    const plain = listening.map(({ node, ...s }) => ({ ...s, app: node?.pid }));
    process.stdout.write(
      `${JSON.stringify({ processes: apps, servers: plain, modules: stale && { root, stale }, caches, junk }, null, 2)}\n`,
    );
    return;
  }
  console.log(renderMachine(apps, now, stale && { root, stale }, { servers: listening, caches, junk, allServers: opts.allServers }));
  if (!opts.clean) return;

  if (opts.yes) {
    const targets = apps.filter((a) => a.reasons.length);
    if (!targets.length) return console.log('  Nothing to stop.\n');
    await stop(targets);
    if (stale?.length) console.log(pc.dim('  node_modules are only deleted interactively, run without --yes for that.\n'));
    return;
  }

  const candidates = bunch(apps.filter((a) => !a.protected));
  if (!candidates.length && !stale?.length) return;

  let chosenApps: NodeApp[] = [];
  if (candidates.length) {
    const picked = await p.multiselect({
      message: 'Stop these node processes? (space to toggle)',
      options: candidates.map((b, i) => ({
        value: i,
        label: `${b.first.label}${b.apps.length > 1 ? ` ×${b.apps.length}` : ''}${b.first.project ? pc.dim(` ${basename(b.first.project)}`) : ''}  ${ago(now - b.started)}  ${bytes(b.rss)}`,
        hint: b.first.reasons.join(', ') || (b.first.ports.length ? `:${b.first.ports.join(', :')}` : undefined),
      })),
      initialValues: candidates.flatMap((b, i) => (b.first.reasons.length ? [i] : [])),
      required: false,
    });
    if (p.isCancel(picked)) return p.cancel('Nothing changed.');
    chosenApps = candidates.filter((_, i) => picked.includes(i)).flatMap((b) => b.apps);
  }

  let chosenDirs = stale ?? [];
  if (chosenDirs.length) {
    const picked = await p.multiselect({
      message: 'Delete node_modules and build caches of these projects? npm install brings them back',
      options: chosenDirs.map((s) => ({ value: s.dir, label: `${s.name}  ${bytes(s.bytes)}`, hint: `${since(now - s.lastActive)} ago` })),
      initialValues: chosenDirs.map((s) => s.dir),
      required: false,
    });
    if (p.isCancel(picked)) return p.cancel('Nothing changed.');
    chosenDirs = chosenDirs.filter((s) => picked.includes(s.dir));
  }

  let chosenCaches: PackageCache[] = [];
  if (caches?.length) {
    const picked = await p.multiselect({
      message: 'Clear these package caches? Installs get slower until they fill up again',
      options: caches.map((c, i) => ({ value: i, label: `${c.tool}  ${bytes(c.bytes)}`, hint: c.command })),
      initialValues: [],
      required: false,
    });
    if (p.isCancel(picked)) return p.cancel('Nothing changed.');
    chosenCaches = caches.filter((_, i) => picked.includes(i));
  }

  const deletable = junk?.filter((j) => j.dirs?.length) ?? [];
  let chosenJunk: Junk[] = [];
  if (deletable.length) {
    const picked = await p.multiselect({
      message: 'Delete these too?',
      options: deletable.map((j, i) => ({ value: i, label: `${j.title}  ${bytes(j.bytes)}`, hint: j.note })),
      initialValues: [],
      required: false,
    });
    if (p.isCancel(picked)) return p.cancel('Nothing changed.');
    chosenJunk = deletable.filter((_, i) => picked.includes(i));
  }

  if (!chosenApps.length && !chosenDirs.length && !chosenCaches.length && !chosenJunk.length) return p.outro('Nothing selected.');
  const what = [
    chosenApps.length && `stop ${plural(chosenApps.length, 'process group')}`,
    chosenDirs.length && `delete ${bytes(chosenDirs.reduce((s, d) => s + d.bytes, 0))} in ${plural(chosenDirs.length, 'project')}`,
    chosenCaches.length && `clear ${bytes(chosenCaches.reduce((s, c) => s + c.bytes, 0))} of caches`,
    chosenJunk.length &&
      `delete ${list(
        chosenJunk.map((j) => j.title.toLowerCase()),
        5,
      )}`,
  ].filter(Boolean);
  const ok = await p.confirm({ message: `${what.join(' and ')}?` });
  if (p.isCancel(ok) || !ok) return p.cancel('Nothing changed.');

  if (chosenApps.length) await stop(chosenApps);
  if (chosenDirs.length) {
    const spin = p.spinner();
    spin.start('Deleting');
    let freed = 0;
    for (const dir of chosenDirs) {
      spin.message(`Deleting ${dir.name}`);
      try {
        await removeRegenerable(dir);
        freed += dir.bytes;
      } catch (err) {
        p.log.warn(`${dir.name}: ${(err as Error).message}`);
      }
    }
    spin.stop(`Freed ${bytes(freed)} of disk`);
  }
  if (chosenCaches.length) {
    const spin = p.spinner();
    spin.start('Clearing caches');
    let freed = 0;
    for (const c of chosenCaches) {
      spin.message(`Clearing ${c.tool}`);
      try {
        const skipped = await cleanCache(c, running);
        freed += c.bytes;
        if (skipped.length) p.log.warn(`${c.tool}: left ${skipped.join(', ')}, something runs from there`);
      } catch (err) {
        p.log.warn(`${c.tool}: ${(err as Error).message.split('\n')[0]}`);
      }
    }
    spin.stop(`Cleared about ${bytes(freed)} of caches`);
  }
  for (const j of chosenJunk) {
    try {
      const skipped = await cleanJunk(j, running);
      p.log.success(
        skipped.length ? `${j.title}: left ${skipped.join(', ')}, something runs from there` : `${j.title}: freed ${bytes(j.bytes)}`,
      );
    } catch (err) {
      p.log.warn(`${j.title}: ${(err as Error).message.split('\n')[0]}`);
    }
  }
}

async function stop(apps: NodeApp[]) {
  const results = await stopApps(apps);
  let freed = 0;
  for (const r of results) {
    if (r.ok) freed += r.app.rss;
    const mark = r.ok ? pc.green('✓') : pc.red('✗');
    console.log(`  ${mark} ${r.app.label} ${pc.dim(`pid ${r.app.pid}`)}${r.error ? pc.red(`  ${r.error}`) : ''}`);
  }
  console.log(`\n  Freed about ${pc.bold(bytes(freed))} of RAM\n`);
}
