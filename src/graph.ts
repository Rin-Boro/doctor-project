import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { readText, sourceFiles, type Context } from './context.js';

export interface ImportGraph {
  // file → local files it imports, paths from the project root
  edges: Record<string, string[]>;
  cycles: string[][];
}

const EXCLUDE = /(^|\/)(node_modules|dist|build|out|coverage|\.next|\.nuxt)\/|\.d\.[cm]?ts$/;

// compiler options of the nearest tsconfig.json, for aliases and baseUrl. A solution-style config
// (Vite's tsconfig.json with references) keeps its paths in the referenced ones
function optionsFor(root: string) {
  const byDir = new Map<string, ts.CompilerOptions>();
  const read = (file: string): ts.CompilerOptions => {
    const { config } = ts.readConfigFile(file, ts.sys.readFile);
    if (!config) return {};
    const parsed = ts.parseJsonConfigFileContent({ ...config, files: [], include: [] }, ts.sys, dirname(file), undefined, file);
    let options = parsed.options;
    if (!options.paths) {
      for (const ref of parsed.projectReferences ?? []) {
        const path = existsSync(ref.path) && !ref.path.endsWith('.json') ? join(ref.path, 'tsconfig.json') : ref.path;
        const sub = existsSync(path) ? read(path) : {};
        if (sub.paths) {
          options = { ...options, paths: sub.paths, baseUrl: sub.baseUrl, pathsBasePath: sub.pathsBasePath };
          break;
        }
      }
    }
    return options;
  };
  return (file: string): ts.CompilerOptions => {
    const dir = dirname(file);
    const cached = byDir.get(dir);
    if (cached) return cached;
    let options: ts.CompilerOptions = {};
    for (let d = dir; ; d = dirname(d)) {
      const config = join(d, 'tsconfig.json');
      if (existsSync(config) || existsSync(join(d, 'jsconfig.json'))) {
        options = read(existsSync(config) ? config : join(d, 'jsconfig.json'));
        break;
      }
      if (d === root || dirname(d) === d) break;
    }
    // classic resolution, the old default, doesn't look for index files; bundlers and node do
    const mr = options.moduleResolution;
    if (!mr || mr === ts.ModuleResolutionKind.Classic) options = { ...options, moduleResolution: ts.ModuleResolutionKind.Bundler };
    options = { ...options, allowJs: true };
    byDir.set(dir, options);
    return options;
  };
}

// readText skips files over its limit; a 2 MB script still has its imports at the top
function readLarge(file: string): string {
  try {
    return statSync(file).size <= 16 * 1024 * 1024 ? readFileSync(file, 'utf8') : '';
  } catch {
    return '';
  }
}

// type-only imports are erased when compiled, so they can't make a runtime cycle
function typeOnly(text: string, pos: number): boolean {
  const before = text.slice(Math.max(0, pos - 4000), pos);
  let last: RegExpExecArray | null = null;
  for (const m of before.matchAll(/\b(import|export)\b/g)) last = m as RegExpExecArray;
  return Boolean(last && /^(import|export)\s+type\b/.test(before.slice(last.index)));
}

// madge's way of listing cycles, so the counts stay what people are used to
export function findCycles(edges: Record<string, string[]>): string[][] {
  const cycles: string[][] = [];
  const resolved = new Set<string>();
  const path: string[] = [];
  const onPath = new Set<string>();
  const visit = (id: string) => {
    path.push(id);
    onPath.add(id);
    for (const dep of edges[id] ?? []) {
      if (onPath.has(dep)) cycles.push(path.slice(path.indexOf(dep)));
      else if (!resolved.has(dep)) visit(dep);
    }
    resolved.add(id);
    onPath.delete(id);
    path.pop();
  };
  for (const id of Object.keys(edges)) if (!resolved.has(id)) visit(id);
  return cycles;
}

export function buildGraph(ctx: Context): ImportGraph {
  const files = sourceFiles(ctx).filter((f) => !EXCLUDE.test(f));
  const known = new Set(files);
  const optionsOf = optionsFor(ctx.root);
  const cache = ts.createModuleResolutionCache(ctx.root, (s) => s.toLowerCase());
  const edges: Record<string, string[]> = {};
  // resolution answers with real paths: /private/var for /var on a mac, a long name for C:\Users\RUNNER~1
  let real = ctx.root;
  try {
    real = realpathSync.native(ctx.root);
  } catch {}
  const fromRoot = (file: string) => {
    const rel = relative(ctx.root, file);
    return (rel.startsWith('..') && real !== ctx.root ? relative(real, file) : rel).replace(/\\/g, '/');
  };
  for (const file of files) {
    const abs = join(ctx.root, file);
    const text = readText(ctx, file) || readLarge(abs);
    const deps = new Set<string>();
    for (const ref of ts.preProcessFile(text, true, true).importedFiles) {
      if (typeOnly(text, ref.pos)) continue;
      const hit = ts.resolveModuleName(ref.fileName, abs, optionsOf(abs), ts.sys, cache).resolvedModule;
      if (!hit || hit.isExternalLibraryImport) continue;
      let rel = fromRoot(hit.resolvedFileName);
      // x.mjs with x.d.mts next to it resolves to the declarations; the code that runs is x.mjs
      if (!known.has(rel)) rel = rel.replace(/\.d\.(m|c)?ts$/, (_, k: string | undefined) => `.${k ?? ''}js`);
      if (known.has(rel) && rel !== file) deps.add(rel);
    }
    edges[file] = [...deps];
  }
  return { edges, cycles: findCycles(edges) };
}
