import { cpus, freemem, totalmem } from 'node:os';
import { basename } from 'node:path';
import pc from 'picocolors';
import { bytes, plural } from '../util.js';
import { cleanCache, packageCaches, type PackageCache } from './caches.js';
import { cleanJunk, machineJunk, type Junk } from './junk.js';
import { freeMemory } from './load.js';
import { removeRegenerable, staleProjects, type StaleProject } from './modules.js';
import { poll } from './poll.js';
import { ago, analyze, bunch, type Bunch, type NodeApp } from './scan.js';
import { servers, type Server } from './servers.js';
import type { Proc, Snapshot } from './snapshot.js';
import { stopApps } from './stop.js';

interface Suggestion {
  text: string;
  // done on its own key after a y/n; info-only suggestions have none
  action?: { confirm: string; run: () => Promise<string> };
}

interface AppUsage {
  name: string;
  count: number;
  rss: number;
  cpu: number;
}

const APP_NAMES: [RegExp, string][] = [
  [/^chrome/i, 'Chrome'],
  [/^msedge/i, 'Edge'],
  [/^firefox/i, 'Firefox'],
  [/^(code|code helper)/i, 'VS Code'],
  [/^cursor/i, 'Cursor'],
  [/^windsurf/i, 'Windsurf'],
  [/^(com\.docker|docker|vmmem|vmmemwsl|vpnkit)/i, 'Docker / WSL'],
  [/^(node|nodejs|next-server|npm|npx|pnpm|yarn)\b/i, 'node'],
  [/^(slack)/i, 'Slack'],
  [/^(discord)/i, 'Discord'],
  [/^(telegram)/i, 'Telegram'],
  [/^(teams|ms-teams)/i, 'Teams'],
  [/^(postgres)/i, 'PostgreSQL'],
  [/^(webstorm|idea|phpstorm|pycharm)/i, 'JetBrains IDE'],
];

const LEAK_BYTES = 300 * 1024 * 1024;
const LEAK_WINDOW = 2 * 60_000;
const HEAVY_APP = 2 * 1024 ** 3;

export const appName = (p: Proc) => APP_NAMES.find(([re]) => re.test(p.name))?.[1] ?? p.name.replace(/\.exe$/i, '');

function bar(fraction: number, width: number): string {
  const f = Math.max(0, Math.min(1, fraction));
  const full = Math.round(f * width);
  const color = f >= 0.85 ? pc.red : f >= 0.65 ? pc.yellow : pc.green;
  return color('█'.repeat(full)) + pc.dim('░'.repeat(width - full));
}

const pct = (n: number) => `${Math.round(n)}%`.padStart(4);
const fit = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s.padEnd(n));

export async function watchMachine(opts: { intervalMs: number; modulesRoot: string }) {
  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    console.error('--watch needs a terminal');
    process.exit(2);
  }
  const ncpu = cpus().length;
  let prev: Snapshot | undefined;
  let snap: Snapshot | undefined;
  let apps: NodeApp[] = [];
  let usage = new Map<number, number>();
  let systemCpu = 0;
  let cpuTimes = cpus().map((c) => c.times);
  const history = new Map<number, { t: number; rss: number }[]>();
  let caches: PackageCache[] | undefined;
  let stale: StaleProject[] | undefined;
  let junk: Junk[] = [];
  let suggestions: Suggestion[] = [];
  let pending: Suggestion | undefined;
  let busy = false;
  let message = '';
  let error = '';
  let free = freemem();

  // disk changes slowly and measuring it reads a lot of files, so every 10 minutes is plenty
  const measureDisk = () => {
    void packageCaches().then((c) => ((caches = c), draw()));
    void staleProjects(opts.modulesRoot)
      .then((s) => ((stale = s), draw()))
      .then(() => machineJunk({ root: opts.modulesRoot, running: cmds(), stale: stale?.map((x) => x.dir) }))
      .then((j) => ((junk = j), draw()))
      .catch(() => {});
  };
  const cmds = () => [...(snap?.procs.values() ?? [])].map((p) => p.cmd ?? '').filter(Boolean);
  measureDisk();
  const diskTimer = setInterval(measureDisk, 10 * 60_000);
  diskTimer.unref();

  const sampleCpu = () => {
    const now = cpus().map((c) => c.times);
    let idle = 0;
    let total = 0;
    now.forEach((t, i) => {
      const p = cpuTimes[i] ?? t;
      const sum = (x: typeof t) => x.user + x.nice + x.sys + x.idle + x.irq;
      idle += t.idle - p.idle;
      total += sum(t) - sum(p);
    });
    cpuTimes = now;
    systemCpu = total > 0 ? (1 - idle / total) * 100 : 0;
  };

  // per-process CPU from the difference between two snapshots; a reused pid starts over
  const processCpu = () => {
    usage = new Map();
    if (!prev || !snap) return;
    const seconds = (snap.taken - prev.taken) / 1000;
    for (const p of snap.procs.values()) {
      const before = prev.procs.get(p.pid);
      if (!before || before.started !== p.started || p.cpu == null || before.cpu == null) continue;
      usage.set(p.pid, Math.max(0, ((p.cpu - before.cpu) / seconds / ncpu) * 100));
    }
  };

  const appCpu = (pids: number[]) => pids.reduce((s, pid) => s + (usage.get(pid) ?? 0), 0);

  const remember = () => {
    const now = snap!.taken;
    const alive = new Set<number>();
    for (const app of apps) {
      alive.add(app.pid);
      const list = history.get(app.pid) ?? [];
      list.push({ t: now, rss: app.rss });
      while (list.length && now - list[0].t > 10 * 60_000) list.shift();
      history.set(app.pid, list);
    }
    for (const pid of history.keys()) if (!alive.has(pid)) history.delete(pid);
  };

  const growing = (app: NodeApp) => {
    const list = history.get(app.pid);
    if (!list || list.length < 4) return 0;
    const span = list.at(-1)!.t - list[0].t;
    if (span < LEAK_WINDOW) return 0;
    // steady growth: most samples higher than the one before
    const ups = list.slice(1).filter((s, i) => s.rss >= list[i].rss).length;
    const grew = list.at(-1)!.rss - list[0].rss;
    return grew >= LEAK_BYTES && ups >= (list.length - 1) * 0.7 ? grew : 0;
  };

  const stopAction = (targets: NodeApp[], what: string) => ({
    confirm: `Stop ${what}?`,
    run: async () => {
      const results = await stopApps(targets);
      const ok = results.filter((r) => r.ok);
      return `Stopped ${plural(ok.length, 'process group')}, freed about ${bytes(ok.reduce((s, r) => s + r.app.rss, 0))}`;
    },
  });

  const suggest = (bunches: Bunch[], list: Server[], top: AppUsage[]): Suggestion[] => {
    const out: Suggestion[] = [];
    for (const b of bunches.filter((x) => x.first.reasons.length && !x.first.protected)) {
      const name = `${b.first.label}${b.apps.length > 1 ? ` ×${b.apps.length}` : ''}${b.first.project ? ` (${basename(b.first.project)})` : ''}`;
      out.push({ text: `Stop ${name}: ${b.first.reasons[0]}, frees ${bytes(b.rss)}`, action: stopAction(b.apps, name) });
    }
    // two dev servers for one project: usually the old one was forgotten
    const dev = new Map<string, NodeApp[]>();
    for (const a of apps)
      if (a.kind === 'dev' && a.project && !a.protected && !a.reasons.length) dev.set(a.project, [...(dev.get(a.project) ?? []), a]);
    for (const [project, list2] of dev) {
      if (list2.length < 2) continue;
      const old = [...list2].sort((a, b) => a.started - b.started).slice(0, -1);
      const ports = old.flatMap((a) => a.ports.map((p) => `:${p}`)).join(', ');
      out.push({
        text: `${list2.length} dev servers for ${basename(project)}: stop the older ${old.length > 1 ? 'ones' : 'one'}${ports ? ` (${ports})` : ''}, frees ${bytes(old.reduce((s, a) => s + a.rss, 0))}`,
        action: stopAction(old, `the older dev server of ${basename(project)}`),
      });
    }
    for (const a of apps) {
      const grew = growing(a);
      if (grew && !a.protected) {
        out.push({
          text: `${a.label}${a.project ? ` (${basename(a.project)})` : ''} keeps growing: +${bytes(grew)} in ${ago(snap!.taken - history.get(a.pid)![0].t)}, looks like a leak; restart it`,
          action: stopAction([a], a.label),
        });
      }
    }
    for (const s of list.filter((x) => x.exposed && x.node && !x.node.protected && !['editor', 'mcp'].includes(x.node.kind))) {
      out.push({ text: `:${s.port} ${s.label} is reachable from your network; start it with --host 127.0.0.1 unless you test on a phone` });
    }
    if (stale?.length) {
      const total = stale.reduce((s, p) => s + p.bytes, 0);
      out.push({
        text: `${plural(stale.length, 'project')} untouched for 30+ days keep ${bytes(total)} of node_modules and build caches (${stale
          .slice(0, 3)
          .map((p) => p.name)
          .join(', ')}${stale.length > 3 ? '…' : ''})`,
        action: {
          confirm: `Delete node_modules and build caches in ${plural(stale.length, 'project')}? npm install brings them back`,
          run: async () => {
            let freed = 0;
            for (const p of stale!) {
              await removeRegenerable(p)
                .then(() => (freed += p.bytes))
                .catch(() => {});
            }
            stale = [];
            return `Freed ${bytes(freed)} of disk`;
          },
        },
      });
    }
    for (const c of caches ?? []) {
      out.push({
        text: `${c.tool} cache: ${bytes(c.bytes)}`,
        action: {
          confirm: `${c.command ? `Run ${c.command}` : `Clear the ${c.tool} cache`}? Installs download again what they need`,
          run: async () => {
            const running = [...snap!.procs.values()].map((p) => p.cmd ?? '').filter(Boolean);
            try {
              const skipped = await cleanCache(c, running);
              caches = caches?.filter((x) => x !== c);
              return skipped.length
                ? `${c.tool} cache cleared, except ${skipped.join(', ')}: something runs from there`
                : `${c.tool} cache cleared, about ${bytes(c.bytes)} freed`;
            } catch (err) {
              return `Couldn't clear the ${c.tool} cache: ${(err as Error).message.split('\n')[0]}`;
            }
          },
        },
      });
    }
    for (const j of junk) {
      out.push({
        text: `${j.title}: ${j.bytes ? bytes(j.bytes) : j.lines[0]}${j.dirs ? '' : j.command ? `, run ${j.command}` : ''}`,
        action: j.dirs?.length
          ? {
              confirm: `Delete ${j.title.toLowerCase()} (${bytes(j.bytes)})?`,
              run: async () => {
                try {
                  const skipped = await cleanJunk(j, cmds());
                  junk = junk.filter((x) => x !== j);
                  return skipped.length
                    ? `${j.title}: left ${skipped.length}, something runs from there`
                    : `${j.title}: freed ${bytes(j.bytes)}`;
                } catch (err) {
                  return `${j.title}: ${(err as Error).message.split('\n')[0]}`;
                }
              },
            }
          : undefined,
      });
    }
    for (const a of top.filter((x) => x.name !== 'node' && x.rss >= HEAVY_APP)) {
      out.push({
        text:
          a.count > 1
            ? `${a.name} uses ${bytes(a.rss)} in ${plural(a.count, 'process')}: close what you don't need there`
            : `${a.name} uses ${bytes(a.rss)}: close it if you're not using it`,
      });
    }
    return out;
  };

  function draw() {
    if (!snap) return;
    const out: string[] = [];
    const time = new Date(snap.taken).toLocaleTimeString();
    out.push(`${pc.bold(' Doctor Project · machine')}  ${pc.dim(`${time}, every ${opts.intervalMs / 1000}s`)}`);

    const total = totalmem();
    out.push('');
    out.push(
      ` CPU ${bar(systemCpu / 100, 24)} ${pct(systemCpu)}    RAM ${bar(1 - free / total, 24)} ${bytes(total - free)} of ${bytes(total)}, ${bytes(free)} free`,
    );

    // heaviest apps, every process grouped by program
    const groups = new Map<string, AppUsage>();
    for (const p of snap.procs.values()) {
      const name = appName(p);
      const g = groups.get(name) ?? { name, count: 0, rss: 0, cpu: 0 };
      g.count++;
      g.rss += p.rss;
      g.cpu += usage.get(p.pid) ?? 0;
      groups.set(name, g);
    }
    const top = [...groups.values()].sort((a, b) => b.rss - a.rss).slice(0, 7);
    out.push('', pc.bold(' Heaviest programs') + pc.dim('                         RAM    CPU'));
    for (const g of top)
      out.push(`   ${fit(`${g.name}${g.count > 1 ? pc.dim(` ×${g.count}`) : ''}`, 40)} ${bytes(g.rss).padStart(9)} ${pct(g.cpu)}`);

    const bunches = bunch(apps).sort((a, b) => b.rss - a.rss);
    out.push('', pc.bold(' Node') + pc.dim(`  ${plural(apps.length, 'process group')}`));
    for (const b of bunches.slice(0, 8)) {
      const a = b.first;
      const name = `${a.label}${b.apps.length > 1 ? ` ×${b.apps.length}` : ''}`;
      const where = a.project ? basename(a.project) : '';
      const ports = a.ports.length ? `:${a.ports.join(' :')}` : '';
      const flag = a.reasons.length ? pc.yellow(' ●') : '';
      const cpu = b.apps.reduce((s, x) => s + appCpu(x.pids), 0);
      out.push(
        `   ${fit(name, 26)} ${pc.dim(fit(where, 16))} ${fit(ports, 12)} ${bytes(b.rss).padStart(9)} ${pct(cpu)} ${pc.dim(ago(snap.taken - b.started).padStart(7))}${flag}`,
      );
    }
    if (bunches.length > 8) out.push(pc.dim(`   …and ${bunches.length - 8} more`));

    const list = servers(snap, apps);
    const mine = list.filter((s) => s.kind === 'dev');
    const rest = list.length - mine.length;
    out.push('', pc.bold(' Servers') + pc.dim(`  dev servers and databases${rest ? `, ${rest} ports of other programs hidden` : ''}`));
    for (const s of mine.slice(0, 10)) {
      const net = s.exposed ? pc.yellow('network') : pc.dim('local');
      out.push(`   ${pc.cyan(`:${s.port}`.padEnd(7))} ${fit(s.label, 38)} ${pc.dim(fit(`${s.process} ${s.pid}`, 20))} ${net}`);
    }
    if (mine.length > 10) out.push(pc.dim(`   …and ${mine.length - 10} more`));
    if (!mine.length) out.push(pc.dim('   no dev servers running'));

    suggestions = suggest(bunches, list, top);
    out.push('', pc.bold(' Suggestions'));
    if (!suggestions.length) out.push(pc.dim('   nothing to free up right now'));
    let n = 0;
    for (const s of suggestions.slice(0, 9)) {
      const key = s.action ? pc.cyan(`[${++n}]`) : pc.dim(' · ');
      out.push(`   ${key} ${s.text}`);
    }
    if (caches === undefined || stale === undefined) out.push(pc.dim('   measuring caches and old projects…'));

    out.push('');
    if (pending) out.push(pc.bold(` ${pending.action!.confirm} `) + pc.cyan('y/n'));
    else if (busy) out.push(pc.dim(' working…'));
    else if (message) out.push(` ${message}`);
    if (error) out.push(pc.red(` ${error}`));
    out.push(pc.dim(' 1–9 act on a suggestion   q quit'));

    process.stdout.write(`\x1b[H\x1b[2J${out.join('\n')}`);
  }

  const stop = poll(
    opts.intervalMs,
    async (s) => {
      prev = snap;
      snap = s;
      sampleCpu();
      processCpu();
      apps = analyze(s);
      remember();
      free = await freeMemory().catch(() => freemem());
      error = '';
      draw();
    },
    (e) => {
      error = e.message;
      draw();
    },
  );

  const quit = () => {
    stop();
    process.stdout.write('\x1b[?25h\x1b[?1049l');
    process.stdin.setRawMode(false);
    process.exit(0);
  };

  process.stdout.write('\x1b[?1049h\x1b[?25l');
  process.stdout.write(pc.dim(' Reading the process list…'));
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', async (key: string) => {
    if (key === '\u0003' || key === 'q' || key === 'Q') return quit();
    if (busy) return;
    if (pending) {
      const chosen = pending;
      pending = undefined;
      if (key === 'y' || key === 'Y') {
        busy = true;
        draw();
        message = await chosen.action!.run().catch((e: Error) => e.message);
        busy = false;
      } else message = 'Nothing changed.';
      return draw();
    }
    const n = Number(key);
    const actionable = suggestions.filter((s) => s.action);
    if (n >= 1 && n <= actionable.length) {
      pending = actionable[n - 1];
      message = '';
      draw();
    }
  });
  process.stdout.on('resize', draw);
  process.on('SIGTERM', quit);
}
