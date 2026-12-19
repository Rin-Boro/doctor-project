import { basename, dirname, extname } from 'node:path';
import picomatch from 'picomatch';
import type { NamingCase } from '../config.js';
import { TEST_RE, type Context } from '../context.js';
import { importGraph } from '../engines.js';
import type { Check, Issue, Result } from '../types.js';
import { list, plural } from '../util.js';
import { fileInfo, kindOf, structure, structureFiles, type Structure } from './model.js';

const NO_RULES: Result = { status: 'skip', summary: 'No structure rules (run doctor-project init to set them up)' };

// entry points like src/main.tsx or src/App.tsx sit at the top on purpose, in every package of a monorepo too
function isEntry(ctx: Context, file: string): boolean {
  const dir = dirname(file);
  const pkgRoot = (d: string) => d === '.' || ctx.files.includes(`${d}/package.json`);
  return pkgRoot(dir) || (basename(dir) === 'src' && pkgRoot(dirname(dir)));
}

function moveTarget(s: Structure, layer: string, name: string): string {
  return `${s.baseOf(layer)}/${name}`;
}

export interface Misplaced extends Issue {
  file: string;
  target: string;
  // what moves: the file itself, or a component exported from a page
  moving: string;
}

export function misplaced(ctx: Context): Misplaced[] | 'no-config' | 'no-rules' {
  const s = structure(ctx);
  if (!s) return 'no-config';
  const rules = s.rules.filter((r) => 'kind' in r);
  if (!rules.length) return 'no-rules';
  const componentRule = rules.find((r) => r.kind === 'component');

  const issues: Misplaced[] = [];
  for (const file of structureFiles(ctx)) {
    if (isEntry(ctx, file)) continue;
    const kind = kindOf(ctx, s, file);
    if (!kind) continue;
    const ext = extname(file);

    if (kind === 'page') {
      if (!componentRule) continue;
      const info = fileInfo(ctx, file);
      const extra = info.components.filter((c) => c !== info.defaultExport);
      if (extra.length) {
        issues.push({
          file,
          message: `exports ${list(extra)} besides the page`,
          target: moveTarget(s, componentRule.in[0], `${extra[0]}${ext}`),
          moving: `${extra[0]} (from ${file})`,
        });
      }
      continue;
    }

    const rule = rules.find((r) => r.kind === kind);
    if (!rule) continue;
    const layer = s.layerOf(file);
    // with a guessed preset, files outside every known folder are none of our business
    if (!layer && !s.explicit) continue;
    if (layer && rule.in.includes(layer)) continue;
    issues.push({
      file,
      message: `${kind} in ${layer ? `${layer}/` : 'an unknown folder'}, belongs in ${rule.in.join(' or ')}`,
      target: moveTarget(s, rule.in[0], basename(file)),
      moving: file,
    });
  }

  return issues;
}

export const placement: Check = {
  id: 'structure-placement',
  heuristic: true,
  level: 'project',
  category: 'structure',
  async run(ctx) {
    const issues = misplaced(ctx);
    if (issues === 'no-config') return NO_RULES;
    if (issues === 'no-rules') return { status: 'skip', summary: 'No placement rules' };
    if (!issues.length) return { status: 'ok', summary: 'Components and hooks are where they belong' };
    const first = issues[0];
    return {
      status: 'warn',
      summary: `${plural(issues.length, 'file')} out of place`,
      issues: issues.map(({ file, message, target }) => ({ file, message: `${message} → ${target}` })),
      advice: `Move ${first.moving} to ${first.target}`,
      minutes: Math.min(60, issues.length * 3),
      score: Math.max(0.2, 1 - issues.length * 0.05),
    };
  },
};

export const boundaries: Check = {
  id: 'structure-boundaries',
  level: 'project',
  category: 'structure',
  async run(ctx) {
    const s = structure(ctx);
    if (!s) return NO_RULES;
    const deny = new Map<string, Set<string>>();
    const sliced = new Set<string>();
    for (const r of s.rules) {
      if ('from' in r) deny.set(r.from, new Set([...(deny.get(r.from) ?? []), ...r.deny]));
      if ('slices' in r) sliced.add(r.slices);
    }
    if (!deny.size && !sliced.size) return { status: 'skip', summary: 'No import rules' };

    const graph = await importGraph(ctx);
    if (!graph) return { status: 'skip', summary: 'Could not build the import graph' };

    const sliceOf = (layer: string, file: string) => file.slice(s.baseOf(layer).length + 1).split('/')[0];
    const issues: Issue[] = [];
    for (const [from, deps] of Object.entries(graph.edges)) {
      if (TEST_RE.test(from)) continue;
      const lf = s.layerOf(from);
      if (!lf) continue;
      for (const dep of deps) {
        const lt = s.layerOf(dep);
        if (!lt) continue;
        if (lt !== lf && deny.get(lf)?.has(lt)) {
          issues.push({ file: from, message: `imports ${dep} (${lf} → ${lt})` });
        } else if (lt === lf && sliced.has(lf)) {
          const a = sliceOf(lf, from);
          const b = sliceOf(lf, dep);
          if (a !== b && !a.includes('.') && !b.includes('.')) {
            issues.push({ file: from, message: `imports ${dep} (${lf}/${a} → ${lf}/${b})` });
          }
        }
      }
    }

    if (!issues.length) return { status: 'ok', summary: 'Layers import in the right direction' };
    return {
      status: 'warn',
      summary: `${plural(issues.length, 'forbidden import')} between layers`,
      issues,
      advice: `Remove the dependency: ${issues[0].file} ${issues[0].message}`,
      minutes: Math.min(90, issues.length * 10),
      score: Math.max(0.1, 1 - issues.length * 0.1),
    };
  },
};

const CASES: Record<NamingCase, RegExp> = {
  PascalCase: /^[A-Z][A-Za-z0-9]*$/,
  camelCase: /^[a-z][A-Za-z0-9]*$/,
  'kebab-case': /^[a-z0-9]+(-[a-z0-9]+)*$/,
};

export const naming: Check = {
  id: 'structure-naming',
  level: 'project',
  category: 'structure',
  async run(ctx) {
    const s = structure(ctx);
    if (!s) return NO_RULES;
    const rules = s.rules.filter((r) => 'naming' in r);
    if (!rules.length) return { status: 'skip', summary: 'No naming rules' };

    const issues: Issue[] = [];
    const files = structureFiles(ctx);
    for (const rule of rules) {
      const match = picomatch(rule.files, { dot: true });
      for (const file of files) {
        if (!match(file) || s.isRoute(file) || TEST_RE.test(file)) continue;
        const name = basename(file).split('.')[0];
        if (name === 'index' || CASES[rule.naming].test(name)) continue;
        issues.push({ file, message: `expected ${rule.naming}` });
      }
    }
    if (!issues.length) return { status: 'ok', summary: 'File names follow the conventions' };
    return {
      status: 'warn',
      summary: `${plural(issues.length, 'file')} named against the convention`,
      issues,
      advice: `Rename ${list(issues.map((i) => i.file!))} (${issues[0].message})`,
      minutes: Math.min(30, issues.length * 2),
      score: Math.max(0.3, 1 - issues.length * 0.05),
    };
  },
};

// utils2, helpers-new, components_old, api-copy, services.bak
const COPY = /^(.+?)[-_.]?(\d+|new|old|copy|bak|backup|tmp|temp|v\d+)$/i;
const ALWAYS_FINE = new Set([
  '__tests__',
  '__mocks__',
  'test',
  'tests',
  'types',
  'styles',
  'assets',
  'public',
  'mocks',
  'scripts',
  'docs',
  'e2e',
  'prisma',
  'generated',
  'i18n',
  'locales',
]);

export const drift: Check = {
  id: 'structure-drift',
  level: 'project',
  category: 'structure',
  async run(ctx) {
    const files = structureFiles(ctx);
    if (!files.length) return { status: 'skip', summary: 'No source files' };

    const dirs = new Set<string>();
    for (const f of files) {
      for (let d = dirname(f); d !== '.'; d = dirname(d)) dirs.add(d);
    }

    const issues: Issue[] = [];
    for (const dir of dirs) {
      const m = basename(dir).match(COPY);
      if (!m) continue;
      const original = dirname(dir) === '.' ? m[1] : `${dirname(dir)}/${m[1]}`;
      if (dirs.has(original)) issues.push({ file: dir, message: `looks like a copy of ${original}` });
    }

    const s = structure(ctx);
    if (s?.explicit && s.config.unknownDirs !== false && s.layers.length) {
      const ignore = new Set([...ALWAYS_FINE, ...(s.config.ignoreDirs ?? [])]);
      const parents = new Set(s.layers.map((l) => dirname(s.baseOf(l))));
      for (const dir of dirs) {
        if (!parents.has(dirname(dir)) || ignore.has(basename(dir)) || basename(dir).startsWith('.')) continue;
        const inside = files.filter((f) => f.startsWith(`${dir}/`));
        if (inside.length && inside.every((f) => !s.layerOf(f))) {
          issues.push({ file: dir, message: 'is not part of any layer' });
        }
      }
    }

    if (!issues.length) return { status: 'ok', summary: 'No stray folders' };
    const copies = issues.filter((i) => i.message.startsWith('looks'));
    return {
      status: 'warn',
      summary: `${plural(issues.length, 'stray folder')}: ${list(issues.map((i) => i.file!))}`,
      issues,
      advice: copies.length
        ? `Merge ${copies[0].file} into ${copies[0].message.replace('looks like a copy of ', '')}`
        : `Move ${issues[0].file} into one of the layers or add it to the config`,
      minutes: Math.min(60, issues.length * 10),
      score: Math.max(0.3, 1 - issues.length * 0.15),
    };
  },
};
