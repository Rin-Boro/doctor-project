import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { matcher, readText, sourceFiles } from '../context.js';
import type { Check, Issue } from '../types.js';

const DIRS = ['docs/decisions', 'docs/adr', 'doc/adr', 'docs/architecture/decisions', 'adr', 'decisions'];

interface DecisionRecord {
  file: string;
  number?: string;
  status?: string;
  supersedes: string[];
  affects: string[];
}

function list(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
}

// frontmatter (status: accepted) or the MADR / adr-tools body (## Status\n\nAccepted)
function parse(file: string, text: string): DecisionRecord {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const field = (name: string) => new RegExp(`^${name}:[ \\t]*(\\S.*)$`, 'mi').exec(front)?.[1]?.trim();
  const body = /^#+\s*Status\s*\r?\n+\s*(\w+)/im.exec(text)?.[1];
  const listed = (name: string) => {
    const inline = field(name);
    if (inline) return list(inline);
    const block = new RegExp(`^${name}:\\s*\\r?\\n((?:\\s+-\\s*.+\\r?\\n?)+)`, 'mi').exec(front)?.[1];
    return block
      ? block
          .split(/\r?\n/)
          .map((l) =>
            l
              .replace(/^\s*-\s*/, '')
              .trim()
              .replace(/^['"]|['"]$/g, ''),
          )
          .filter(Boolean)
      : [];
  };
  return {
    file,
    number: /(?:^|\/)(\d{1,5})[-_]/.exec(file)?.[1]?.replace(/^0+(?=\d)/, ''),
    status: (field('status') ?? body)?.toLowerCase(),
    supersedes: listed('supersedes'),
    affects: listed('affects'),
  };
}

// Decision records are where the reasons behind a project live. This checks they're still in
// step with the code: references that lead somewhere, areas that still exist, a status on each.
export const decisions: Check = {
  id: 'decisions',
  level: 'repo',
  category: 'docs',
  async run(ctx) {
    const dir = DIRS.find((d) => ctx.files.some((f) => f.startsWith(`${d}/`)));
    if (!dir)
      return {
        status: 'skip',
        summary: 'No decision records',
        advice: 'Write down big technical decisions in docs/decisions, one short file each, so the reasons outlive the people',
        command: 'npx memory-project',
      };
    const files = ctx.files.filter((f) => f.startsWith(`${dir}/`) && /\.md$/i.test(f) && !/(^|\/)(readme|index|template)\.md$/i.test(f));
    const records = files.map((f) => parse(f, readFileSync(join(ctx.root, f), 'utf8')));
    const numbers = new Set(records.map((r) => r.number).filter(Boolean));
    const issues: Issue[] = [];
    for (const r of records) {
      if (!r.status) issues.push({ message: 'no status (accepted, proposed, superseded, rejected…)', file: r.file });
      for (const s of r.supersedes) {
        const n = /^(?:adr[- ]?)?0*(\d+)/i.exec(s)?.[1];
        if (n && !numbers.has(n)) issues.push({ message: `supersedes ${s}, which doesn't exist`, file: r.file });
      }
      if (r.affects.length && !['superseded', 'rejected', 'deprecated'].includes(r.status ?? '')) {
        const m = matcher(r.affects);
        if (!ctx.files.some(m)) issues.push({ message: `about ${r.affects.join(', ')}, but no file matches any more`, file: r.file });
      }
    }
    // [[0004]] and @decision 0004 in the code: each should lead to a record
    for (const f of sourceFiles(ctx)) {
      const text = readText(ctx, f);
      for (const m of text.matchAll(/\[\[(?:adr[- ]?)?0*(\d{1,5})(?:[-\w]*)\]\]|@decision\s+(?:adr[- ]?)?0*(\d{1,5})\b/gi)) {
        const n = m[1] ?? m[2];
        if (!numbers.has(n)) issues.push({ message: `refers to ${m[0]}, which doesn't exist`, file: f });
      }
    }
    const count = `${records.length} decision record${records.length === 1 ? '' : 's'}`;
    if (!issues.length) return { status: 'ok', summary: `${count}, all in step with the code` };
    return {
      status: 'warn',
      summary: `${count}, ${issues.length} out of step with the code`,
      issues,
      advice: 'Fix the references, or mark decisions that no longer apply as superseded',
      command: 'npx memory-project check',
      minutes: Math.min(60, issues.length * 5),
      score: Math.max(0.3, 1 - issues.length / Math.max(records.length, 4)),
    };
  },
};
