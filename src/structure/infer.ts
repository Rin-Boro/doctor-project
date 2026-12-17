import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Kind, NamingCase, Rule, StructureConfig } from '../config.js';
import { TEST_RE, type Context } from '../context.js';
import { importGraph } from '../engines.js';
import { buildStructure, globBase, kindOf, structureFiles } from './model.js';
import { detectPreset, preset } from './presets.js';

// higher may import lower, not the other way around
const RANK: [RegExp, number][] = [
  [/^(app|pages|routes|views|screens|layouts)$/, 3],
  [/^(features|widgets|modules|containers|sections)$/, 2],
  [/^(ui|components|hooks)$/, 1],
  [/^(lib|utils|helpers|shared|types|constants|config|api|services|store|stores|server|entities|models)$/, 0],
];

function rank(layer: string): number | null {
  return RANK.find(([re]) => re.test(layer))?.[1] ?? null;
}

const CASES: [NamingCase, RegExp][] = [
  ['PascalCase', /^[A-Z][A-Za-z0-9]*$/],
  ['camelCase', /^[a-z][A-Za-z0-9]*$/],
  ['kebab-case', /^[a-z0-9]+(-[a-z0-9]+)+$/],
];

export interface Inferred {
  config: StructureConfig;
  notes: string[];
}

export async function inferStructure(ctx: Context): Promise<Inferred> {
  const notes: string[] = [];
  const presetName = detectPreset(ctx);
  const base = presetName ? preset(ctx, presetName) : null;
  notes.push(presetName ? `stack looks like ${presetName}` : 'no known stack, layers are taken from folders');
  if (ctx.monorepo) notes.push('monorepo: run init inside each app to get rules for its own folders');

  const srcRoot = existsSync(join(ctx.root, 'src')) ? 'src' : '';
  const files = structureFiles(ctx).filter((f) => !TEST_RE.test(f));

  // keep preset layers the project has, then add its other top-level folders as layers
  const layers: Record<string, string | string[]> = {};
  for (const [name, globs] of Object.entries(base?.layers ?? {})) {
    const list = Array.isArray(globs) ? globs : [globs];
    if (list.some((g) => existsSync(join(ctx.root, globBase(g))))) layers[name] = globs;
  }
  const covered = new Set(Object.values(layers).flatMap((g) => (Array.isArray(g) ? g : [g]).map(globBase)));
  const top = new Set(
    files
      .map((f) => (srcRoot ? f.slice(srcRoot.length + 1) : f))
      .filter((f) => f.includes('/'))
      .map((f) => f.split('/')[0]),
  );
  for (const dir of [...top].sort()) {
    const path = srcRoot ? `${srcRoot}/${dir}` : dir;
    if (covered.has(path) || dir.startsWith('.') || dir.startsWith('__') || /^(tests?|e2e|scripts|docs)$/.test(dir)) continue;
    if (!srcRoot && !files.some((f) => f.startsWith(`${dir}/`) && /\.(t|j)sx?$/.test(f))) continue;
    layers[dir in layers ? `${dir}-dir` : dir] = `${path}/**`;
  }

  const draft: StructureConfig = { layers, routes: base?.routes, rules: [] };
  const rules: Rule[] = [];

  const s = buildStructure(ctx, draft, true);

  // placement: a kind of file has a home if most of them already live there
  for (const kind of ['component', 'hook'] as Kind[]) {
    const counts = new Map<string, number>();
    let total = 0;
    for (const f of files) {
      if (/^[^/]+$|^src\/[^/]+$/.test(f) || kindOf(ctx, s, f) !== kind) continue;
      const layer = s.layerOf(f) ?? '(none)';
      counts.set(layer, (counts.get(layer) ?? 0) + 1);
      total++;
    }
    if (total < 3) continue;
    const sorted = [...counts].sort((a, b) => b[1] - a[1]);
    const homes = sorted.filter(([l, n]) => l !== '(none)' && n / total >= 0.15).map(([l]) => l);
    if (!homes.length || (counts.get(homes[0]) ?? 0) / total < 0.5) continue;
    // places the stack itself allows, like client components next to an app router page
    const presetRule = base?.rules?.find((r): r is Extract<Rule, { kind: Kind }> => 'kind' in r && r.kind === kind);
    for (const l of presetRule?.in ?? []) if (counts.has(l) && !homes.includes(l)) homes.push(l);
    rules.push({ kind, in: homes });
    const outside = total - homes.reduce((sum, l) => sum + (counts.get(l) ?? 0), 0);
    notes.push(`${kind}s live in ${homes.join(', ')}${outside ? ` (${outside} elsewhere will be reported)` : ''}`);
  }

  // boundaries: lower layers don't import upper ones, unless they already rely on it
  const graph = await importGraph(ctx);
  if (presetName === 'fsd') {
    rules.push(...(base?.rules ?? []).filter((r) => 'from' in r || 'slices' in r));
    notes.push('FSD import rules: each layer imports only the layers below');
  } else if (graph) {
    const names = Object.keys(layers);
    const count = new Map<string, number>();
    for (const [from, deps] of Object.entries(graph.edges)) {
      const lf = s.layerOf(from);
      if (!lf || TEST_RE.test(from)) continue;
      for (const dep of deps) {
        const lt = s.layerOf(dep);
        if (lt && lt !== lf) count.set(`${lf}>${lt}`, (count.get(`${lf}>${lt}`) ?? 0) + 1);
      }
    }
    for (const from of names) {
      const rf = rank(from);
      if (rf === null) continue;
      const deny = names.filter((to) => {
        const rt = rank(to);
        // a handful of imports is an accident worth reporting; dozens is the design
        return rt !== null && rt > rf && (count.get(`${from}>${to}`) ?? 0) <= 3;
      });
      if (deny.length) rules.push({ from, deny });
    }
    const denies = rules.filter((r) => 'from' in r).length;
    if (denies) notes.push(`${denies} import rules (lower layers don't import upper ones)`);
  }

  // naming: a convention exists if 80% of a layer's files already follow it
  const seen = new Set<string>();
  for (const globs of Object.values(layers)) {
    const dir = globBase(Array.isArray(globs) ? globs[0] : globs);
    if (seen.has(dir)) continue;
    seen.add(dir);
    for (const [ext, label] of [
      ['tsx,jsx', 'x'],
      ['ts,js', ''],
    ] as const) {
      const re = label ? /\.(t|j)sx$/ : /\.(t|j)s$/;
      const names = files
        .filter((f) => f.startsWith(`${dir}/`) && re.test(f) && !s.isRoute(f))
        .map((f) => basename(f).split('.')[0])
        .filter((n) => n !== 'index');
      if (names.length < 5) continue;
      const best = CASES.map(([name, test]) => ({ name, share: names.filter((n) => test.test(n)).length / names.length })).sort(
        (a, b) => b.share - a.share,
      )[0];
      if (best.share >= 0.8) {
        rules.push({ files: `${dir}/**/*.{${ext}}`, naming: best.name });
        notes.push(`${dir}: ${ext.split(',')[0]} files are ${best.name}`);
      }
    }
  }

  return { config: { layers, routes: base?.routes, rules, unknownDirs: true }, notes };
}
