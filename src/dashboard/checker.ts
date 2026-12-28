import { diagnose, type Report } from '../doctor.js';
import { systemLoad, tooBusy, type Load } from '../machine/load.js';
import { isStale, newestChange, summarize, type Found, type Store } from './projects.js';

interface Job {
  dir: string;
  quick: boolean;
}

export interface CheckerDeps {
  check?: (dir: string, quick: boolean) => Promise<Report>;
  load?: () => Promise<Load>;
  changed?: (dir: string) => Promise<number>;
  // how long to wait when there's nothing to do or the machine is busy
  idleMs?: number;
}

// one project at a time: knip and the type checker on several big projects at once can take the machine down
export class Checker {
  current: Job | null = null;
  busyReason: string | null = null;
  private queue: Job[] = [];
  private running = false;
  private wake: (() => void) | null = null;
  private check: NonNullable<CheckerDeps['check']>;
  private load: NonNullable<CheckerDeps['load']>;
  private changed: NonNullable<CheckerDeps['changed']>;
  private idleMs: number;

  constructor(
    private store: Store,
    deps: CheckerDeps = {},
  ) {
    this.check = deps.check ?? ((dir, quick) => diagnose(dir, { quick, machine: false }));
    this.load = deps.load ?? (() => systemLoad());
    this.changed = deps.changed ?? newestChange;
    this.idleMs = deps.idleMs ?? 30_000;
  }

  get waiting(): string[] {
    return this.queue.map((j) => j.dir);
  }

  // asked for by hand: goes first, and a full check replaces a quick one already waiting
  enqueue(dir: string, quick: boolean, first = false) {
    const key = dir.toLowerCase();
    if (this.current?.dir.toLowerCase() === key && (quick || !this.current.quick)) return;
    const at = this.queue.findIndex((j) => j.dir.toLowerCase() === key);
    if (at >= 0) {
      if (!first && (quick || !this.queue[at].quick)) return;
      quick = quick && this.queue[at].quick;
      this.queue.splice(at, 1);
    }
    if (first) this.queue.unshift({ dir, quick });
    else this.queue.push({ dir, quick });
    this.wake?.();
  }

  // copies of a repository repeat their original, so only originals are checked on their own
  async refresh(found: Found[]) {
    const summaries = this.store.summaries();
    const due: { dir: string; age: number }[] = [];
    for (const p of found) {
      if (p.copyOf) continue;
      const s = summaries[p.dir.toLowerCase()];
      const changed = await this.changed(p.dir).catch(() => 0);
      if (isStale(s, changed)) due.push({ dir: p.dir, age: s?.checked ?? 0 });
    }
    // never checked first, then the oldest
    for (const d of due.sort((a, b) => a.age - b.age)) this.enqueue(d.dir, true);
  }

  start() {
    if (this.running) return;
    this.running = true;
    void this.loop();
  }

  stop() {
    this.running = false;
    this.wake?.();
  }

  private sleep(ms: number) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      timer.unref();
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wake = done;
    }).finally(() => (this.wake = null));
  }

  private async loop() {
    while (this.running) {
      const job = this.queue[0];
      if (!job) {
        await this.sleep(this.idleMs);
        continue;
      }
      this.busyReason = tooBusy(await this.load().catch((): Load => ({ free: Infinity, total: Infinity, cpu: 0 })));
      if (this.busyReason) {
        await this.sleep(this.idleMs);
        continue;
      }
      this.queue.shift();
      this.current = job;
      const changed = await this.changed(job.dir).catch(() => Date.now());
      try {
        const report = await this.check(job.dir, job.quick);
        this.store.save(summarize(report, changed, job.quick), report);
      } catch (err) {
        const old = this.store.summaries()[job.dir.toLowerCase()];
        this.store.save({
          ...(old ?? { dir: job.dir, score: 0, levels: {}, errors: 0, warns: 0, top: [], quick: job.quick }),
          checked: Date.now(),
          changed,
          failed: (err as Error).message.split('\n')[0],
        });
      }
      this.current = null;
    }
  }
}
