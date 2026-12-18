import { cpus, freemem, totalmem } from 'node:os';
import { run } from '../exec.js';
import { bytes } from '../util.js';

export interface Load {
  free: number;
  total: number;
  // percent over the sampled second
  cpu: number;
}

const MIN_FREE = 2e9;
const MAX_CPU = 85;
export const LOW_MEMORY = 1e9;

// os.freemem() on mac leaves out cached and inactive pages, so an idle mac looks full
export async function freeMemory(): Promise<number> {
  if (process.platform !== 'darwin') return freemem();
  const res = await run('vm_stat', [], { cwd: process.cwd(), timeout: 5000 });
  const page = Number(res.stdout.match(/page size of (\d+)/)?.[1] ?? 4096);
  const pages = (name: string) => Number(res.stdout.match(new RegExp(`Pages ${name}:\\s+(\\d+)`))?.[1] ?? 0);
  const free = (pages('free') + pages('inactive') + pages('speculative') + pages('purgeable')) * page;
  return free || freemem();
}

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

export async function systemLoad(ms = 1000): Promise<Load> {
  const a = cpuTimes();
  await new Promise((r) => setTimeout(r, ms));
  const b = cpuTimes();
  const busy = 1 - (b.idle - a.idle) / (b.total - a.total || 1);
  return { free: await freeMemory(), total: totalmem(), cpu: Math.round(busy * 100) };
}

// why it's a bad moment to start something heavy, or null
export function tooBusy(load: Load): string | null {
  if (load.free < MIN_FREE || load.cpu > MAX_CPU) return `machine is busy (${bytes(load.free)} free, CPU ${load.cpu}%), try again later`;
  return null;
}
