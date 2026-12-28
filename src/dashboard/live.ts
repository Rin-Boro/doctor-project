import { cpus, freemem, totalmem } from 'node:os';
import { basename } from 'node:path';
import { tr } from '../i18n.js';
import { freeMemory } from '../machine/load.js';
import { poll } from '../machine/poll.js';
import { analyze, bunch, type NodeApp } from '../machine/scan.js';
import { servers } from '../machine/servers.js';
import type { Snapshot } from '../machine/snapshot.js';
import { stopApps, type StopResult } from '../machine/stop.js';
import { appName } from '../machine/watch.js';

export interface AppView {
  pid: number;
  pids: number[];
  count: number;
  label: string;
  kind: string;
  via?: string;
  project?: string;
  dir?: string;
  ports: number[];
  rss: number;
  cpu: number;
  age: number;
  reasons: string[];
  protected: boolean;
}

export interface MachineView {
  taken: number;
  cpu: number;
  total: number;
  free: number;
  apps: AppView[];
  servers: { port: number; label: string; process: string; pid: number; exposed: boolean; node: boolean }[];
  programs: { name: string; count: number; rss: number; cpu: number }[];
}

type Poll = typeof poll;

// keeps a process list fresh while someone is looking, and lets go of it when nobody is
export class Live {
  private snap?: Snapshot;
  private prev?: Snapshot;
  private apps: NodeApp[] = [];
  private systemCpu = 0;
  private cpuTimes = cpus().map((c) => c.times);
  private free = freemem();
  private stopPoll?: () => void;
  private lastAsked = 0;
  private idleTimer?: NodeJS.Timeout;
  private waiters: (() => void)[] = [];
  error = '';

  constructor(private opts: { intervalMs?: number; idleMs?: number; poll?: Poll } = {}) {}

  private start() {
    if (this.stopPoll) return;
    const run = this.opts.poll ?? poll;
    this.stopPoll = run(
      this.opts.intervalMs ?? 3000,
      (s) => void this.take(s),
      (e) => (this.error = e.message),
    );
    this.idleTimer = setInterval(() => {
      if (Date.now() - this.lastAsked > (this.opts.idleMs ?? 30_000)) this.close();
    }, 5000);
    this.idleTimer.unref();
  }

  private async take(s: Snapshot) {
    this.prev = this.snap;
    this.snap = s;
    const now = cpus().map((c) => c.times);
    let idle = 0;
    let total = 0;
    now.forEach((t, i) => {
      const p = this.cpuTimes[i] ?? t;
      const sum = (x: typeof t) => x.user + x.nice + x.sys + x.idle + x.irq;
      idle += t.idle - p.idle;
      total += sum(t) - sum(p);
    });
    this.cpuTimes = now;
    this.systemCpu = total > 0 ? (1 - idle / total) * 100 : 0;
    // the dashboard itself isn't something to stop from its own page
    this.apps = analyze(s).filter((a) => !a.pids.includes(process.pid));
    this.free = await freeMemory().catch(() => freemem());
    this.error = '';
    for (const w of this.waiters.splice(0)) w();
  }

  close() {
    this.stopPoll?.();
    this.stopPoll = undefined;
    clearInterval(this.idleTimer);
    // the next look starts from a fresh list rather than a stale one
    this.snap = undefined;
    this.prev = undefined;
  }

  private async ready(timeoutMs = 20_000) {
    this.lastAsked = Date.now();
    this.start();
    if (this.snap) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(this.error || 'the process list took too long')), timeoutMs);
      this.waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  // CPU of each process from the difference between two lists; a reused pid starts over
  private usage(): Map<number, number> {
    const out = new Map<number, number>();
    const { snap, prev } = this;
    if (!snap || !prev) return out;
    const seconds = (snap.taken - prev.taken) / 1000;
    const n = cpus().length;
    for (const p of snap.procs.values()) {
      const before = prev.procs.get(p.pid);
      if (!before || before.started !== p.started || p.cpu == null || before.cpu == null || seconds <= 0) continue;
      out.set(p.pid, Math.max(0, ((p.cpu - before.cpu) / seconds / n) * 100));
    }
    return out;
  }

  async view(): Promise<MachineView> {
    await this.ready();
    const snap = this.snap!;
    const usage = this.usage();
    const cpuOf = (pids: number[]) => pids.reduce((s, pid) => s + (usage.get(pid) ?? 0), 0);

    const apps = bunch(this.apps).map((b): AppView => {
      const a = b.first;
      const pids = b.apps.flatMap((x) => x.pids);
      return {
        pid: a.pid,
        pids: b.apps.map((x) => x.pid),
        count: b.apps.length,
        label: a.label,
        kind: a.kind,
        ...(a.via && { via: a.via }),
        ...(a.project && { project: basename(a.project), dir: a.project }),
        ports: a.ports,
        rss: b.rss,
        cpu: Math.round(cpuOf(pids) * 10) / 10,
        age: snap.taken - b.started,
        reasons: a.reasons.map(tr),
        protected: a.protected,
      };
    });

    const programs = new Map<string, MachineView['programs'][number]>();
    for (const p of snap.procs.values()) {
      const name = appName(p);
      const g = programs.get(name) ?? { name, count: 0, rss: 0, cpu: 0 };
      g.count++;
      g.rss += p.rss;
      g.cpu += usage.get(p.pid) ?? 0;
      programs.set(name, g);
    }

    return {
      taken: snap.taken,
      cpu: Math.round(this.systemCpu),
      total: totalmem(),
      free: this.free,
      apps,
      servers: servers(snap, this.apps)
        .filter((s) => s.kind === 'dev' && s.pid !== process.pid)
        .map((s) => ({ port: s.port, label: s.label, process: s.process, pid: s.pid, exposed: s.exposed, node: Boolean(s.node) })),
      programs: [...programs.values()]
        .sort((a, b) => b.rss - a.rss)
        .slice(0, 8)
        .map((g) => ({ ...g, cpu: Math.round(g.cpu) })),
    };
  }

  // only what the latest list shows as a node process of ours; agents and process managers stay
  async stop(pids: number[]): Promise<StopResult[]> {
    await this.ready();
    const wanted = new Set(pids);
    const targets = this.apps.filter((a) => wanted.has(a.pid) && !a.protected);
    const results = targets.length ? await stopApps(targets) : [];
    this.snap = undefined;
    return results;
  }
}
