import { readText, type Context } from '../context.js';
import type { Check, Issue } from '../types.js';
import { list } from '../util.js';

const CODENAMES: Record<string, number> = {
  argon: 4,
  boron: 6,
  carbon: 8,
  dubnium: 10,
  erbium: 12,
  fermium: 14,
  gallium: 16,
  hydrogen: 18,
  iron: 20,
  jod: 22,
  krypton: 24,
};

// Node's schedule is regular: an even major ships in April, turns LTS in October and is supported until April three years on;
// an odd one lives until June of the year after its release. 16 ended early, everything older is long gone
export function endOfLife(major: number): Date {
  if (major < 16) return new Date(Date.UTC(2023, 3, 30));
  if (major === 16) return new Date(Date.UTC(2023, 8, 11));
  if (major === 17) return new Date(Date.UTC(2022, 5, 1));
  return major % 2 === 0 ? new Date(Date.UTC(2013 + major / 2 + 3, 3, 30)) : new Date(Date.UTC(2013 + (major + 1) / 2, 5, 1));
}

export function currentLts(now: Date): number {
  for (let major = 40; major >= 18; major -= 2) if (new Date(Date.UTC(2013 + major / 2, 9, 1)) <= now) return major;
  return 18;
}

// "20", "v20.11.0", "lts/iron", "node:20-alpine", "nodejs 20.1.0" → 20
export function majorOf(text: string): number | undefined {
  const name = text.match(/lts\/(\w+)/i)?.[1]?.toLowerCase();
  if (name && CODENAMES[name]) return CODENAMES[name];
  const m = text.match(/(?:^|[^\d.])v?(\d{1,2})(?:\.(?:\d+|x|\*)){0,2}(?![\d.])/);
  return m ? Number(m[1]) : undefined;
}

interface Pin {
  where: string;
  majors: number[];
}

function pins(ctx: Context): Pin[] {
  const out: Pin[] = [];
  const add = (where: string, majors: (number | undefined)[]) => {
    const ok = majors.filter((m): m is number => m !== undefined && m >= 4 && m < 60);
    if (ok.length) out.push({ where, majors: [...new Set(ok)] });
  };
  for (const f of ctx.files) {
    const text = () => readText(ctx, f);
    if (/(^|\/)\.(nvmrc|node-version)$/.test(f)) add(f, [majorOf(text().trim())]);
    else if (/(^|\/)\.tool-versions$/.test(f)) add(f, [majorOf(text().match(/^nodejs\s+(\S+)/m)?.[1] ?? '')]);
    else if (/(^|\/)Dockerfile[^/]*$|\.dockerfile$/i.test(f))
      add(
        f,
        [...text().matchAll(/^\s*FROM\s+(?:--\S+\s+)?(?:\S+\/)?node:([\w.-]+)/gim)].map((m) => majorOf(m[1])),
      );
    else if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(f)) {
      const versions = [...text().matchAll(/node-version:\s*(\[[^\]]*\]|['"]?[\w./-]+['"]?)/g)].flatMap((m) =>
        m[1].startsWith('[')
          ? m[1]
              .slice(1, -1)
              .split(',')
              .map((v) => majorOf(v))
          : [majorOf(m[1])],
      );
      // a library may test on old versions on purpose; only the newest one it tests on matters
      if (versions.length) add(f, [Math.max(...versions.filter((v): v is number => v !== undefined))]);
    }
  }
  const volta = (ctx.pkg?.volta as { node?: string } | undefined)?.node;
  if (volta) add('package.json volta', [majorOf(volta)]);
  // engines: a lower bound like >=18 is a promise to support it, not a pin; "18.x" or "^18" is
  const engines = ctx.pkg?.engines?.node;
  if (engines && !/>|\|\|/.test(engines)) add('package.json engines', [majorOf(engines)]);
  return out;
}

const month = (d: Date) => d.toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export const nodeVersion: Check = {
  id: 'node-eol',
  level: 'project',
  category: 'dependencies',
  async run(ctx) {
    const found = pins(ctx);
    if (!found.length) return { status: 'skip', summary: 'Node version not pinned anywhere' };
    const now = new Date();
    const soon = new Date(now.getTime() + 183 * 86_400_000);
    const lts = currentLts(now);
    const issues: Issue[] = [];
    let dead = 0;
    for (const p of found) {
      for (const major of p.majors) {
        const eol = endOfLife(major);
        if (eol <= now) {
          dead++;
          issues.push({ file: p.where, message: `Node ${major}: no security fixes since ${month(eol)}` });
        } else if (eol <= soon) issues.push({ file: p.where, message: `Node ${major}: support ends in ${month(eol)}` });
      }
    }
    if (!issues.length)
      return { status: 'ok', summary: `Node ${list([...new Set(found.flatMap((p) => p.majors))].map(String))} is supported` };
    return {
      status: dead ? 'warn' : 'ok',
      summary: dead
        ? `Node past end of life in ${list(issues.filter((i) => i.message.includes('no security')).map((i) => i.file!))}`
        : 'Node support ends soon',
      issues,
      advice: `Move to Node ${lts} (the current LTS) in ${list([...new Set(issues.map((i) => i.file!))], 4)}`,
      minutes: 15 + issues.length * 5,
      score: dead ? Math.max(0.3, 0.7 - dead * 0.1) : 0.9,
    };
  },
};
