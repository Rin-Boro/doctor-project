import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { gzipSync } from 'node:zlib';
import { readJson, readText, sourceFiles, TEST_RE, type Context } from '../context.js';
import { knip } from '../engines.js';
import type { Check } from '../types.js';
import { bytes, list, plural } from '../util.js';
import { addDevCmd } from './dependencies.js';

const IMPORT_RE = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"./][^'"]*)['"]/g;

function pkgName(spec: string): string {
  const parts = spec.replace(/^node:/, '').split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

// packages imported by app code (tests and configs don't ship), plus the exact specifiers
function imports(ctx: Context): { packages: Set<string>; specs: Set<string> } {
  const key = 'perf:imports';
  let hit = ctx.cache.get(key) as ReturnType<typeof imports> | undefined;
  if (!hit) {
    hit = { packages: new Set(), specs: new Set() };
    for (const file of sourceFiles(ctx)) {
      if (TEST_RE.test(file) || /(^|\/)[^/]*\.config\.[cm]?[jt]s$/.test(file)) continue;
      for (const m of readText(ctx, file).matchAll(IMPORT_RE)) {
        hit.specs.add(m[1]);
        hit.packages.add(pkgName(m[1]));
      }
    }
    ctx.cache.set(key, hit);
  }
  return hit;
}

const HEAVY: Record<string, string> = {
  moment: 'dayjs or date-fns',
  'moment-timezone': 'Intl.DateTimeFormat or date-fns-tz',
  underscore: 'native array and object methods',
  request: 'fetch',
  'aws-sdk': 'the modular @aws-sdk/client-* packages',
  bluebird: 'native promises',
  'node-sass': 'sass',
};
const FRONTEND = ['react', 'vue', 'svelte', 'next', 'nuxt', 'astro', 'remix', 'sveltekit'];

export const heavyDeps: Check = {
  id: 'heavy-deps',
  level: 'project',
  category: 'performance',
  async run(ctx) {
    if (!ctx.pkg) return { status: 'skip', summary: 'No package.json' };
    const { packages, specs } = imports(ctx);
    const found: { name: string; fix: string }[] = [];
    for (const [name, instead] of Object.entries(HEAVY)) {
      if (packages.has(name)) found.push({ name, fix: `Replace ${name} with ${instead}` });
    }
    // lodash is fine per method; the root import pulls all of it into the bundle
    if (specs.has('lodash')) found.push({ name: 'lodash', fix: 'Import lodash per method (lodash/debounce) or switch to lodash-es' });
    if (packages.has('jquery') && ctx.frameworks.some((f) => FRONTEND.includes(f))) {
      found.push({ name: 'jquery', fix: `Drop jquery, ${ctx.frameworks[0]} already does its job` });
    }
    if (!found.length) return { status: 'ok', summary: 'No heavy dependencies with lighter alternatives' };
    const names = found.map((f) => f.name);
    return {
      status: 'warn',
      summary: `${plural(found.length, 'heavy dependency')}: ${list(names)}`,
      issues: found.map((f) => ({ message: f.fix })),
      advice: found.length === 1 ? found[0].fix : `Replace heavy dependencies: ${list(names)}`,
      minutes: 30 * found.length,
      score: found.length > 2 ? 0.25 : 0.5,
    };
  },
};

const DEV_TOOLS =
  /^(typescript|eslint|eslint-.*|@eslint\/.*|prettier|vitest|jest|mocha|nodemon|ts-node|husky|lint-staged|@playwright\/test|cypress|@testing-library\/.*|@faker-js\/faker|faker|storybook|@storybook\/.*|@typescript-eslint\/.*|typescript-eslint)$/;

// scripts that also run where devDependencies are left out
const RUNTIME_SCRIPT = /^(start|serve|preinstall|install|postinstall)(:|$)/;

function binsOf(ctx: Context, name: string): string[] {
  const bin = readJson<{ bin?: string | Record<string, string> }>(join(ctx.root, 'node_modules', name, 'package.json'))?.bin;
  const names = typeof bin === 'object' && bin ? Object.keys(bin) : [];
  return names.length ? names : [name.split('/').pop()!];
}

// `"start": "ts-node src/index.ts"` needs ts-node in production
function runAtRuntime(ctx: Context, name: string): boolean {
  const scripts = Object.entries(ctx.pkg?.scripts ?? {})
    .filter(([key]) => RUNTIME_SCRIPT.test(key))
    .map(([, line]) => line);
  if (!scripts.length) return false;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return binsOf(ctx, name).some((bin) => {
    const re = new RegExp(`(^|[\\s;&|(/])${esc(bin)}($|[\\s;&|)])`);
    return scripts.some((line) => re.test(line));
  });
}

export async function misplacedDevTools(ctx: Context): Promise<string[]> {
  if (!ctx.pkg?.dependencies) return [];
  const { packages } = imports(ctx);
  // unused ones are reported for removal, moving them would be the wrong advice
  const unused = new Set((await knip(ctx))?.dependencies.map((d) => d.name));
  return Object.keys(ctx.pkg.dependencies).filter((name) => {
    if (packages.has(name) || unused.has(name) || runAtRuntime(ctx, name)) return false;
    // published libraries may need @types at install time for their own types
    if (name.startsWith('@types/')) return ctx.pkg?.private === true;
    return DEV_TOOLS.test(name);
  });
}

export const devInDeps: Check = {
  id: 'dev-in-deps',
  level: 'project',
  category: 'performance',
  async run(ctx) {
    if (!ctx.pkg?.dependencies) return { status: 'skip', summary: 'No dependencies' };
    const misplaced = await misplacedDevTools(ctx);
    if (!misplaced.length) return { status: 'ok', summary: 'Dev tools kept in devDependencies' };
    return {
      status: 'warn',
      summary: `${plural(misplaced.length, 'dev tool')} in dependencies: ${list(misplaced)}`,
      issues: misplaced.map((name) => ({ message: `${name} is only needed for development`, file: 'package.json' })),
      advice: `Move ${list(misplaced)} to devDependencies so production installs stay small`,
      command: addDevCmd(ctx, misplaced.join(' ')),
      minutes: 2,
      score: 0.7,
    };
  },
};

const gz = (file: string) => {
  try {
    return gzipSync(readFileSync(file)).length;
  } catch {
    return 0;
  }
};

interface Build {
  dir: string;
  // rel path of the build output, for messages
  out: string;
  initial: number;
  heaviest?: string;
  chunks: { file: string; size: number }[];
  built: number;
}

function nextBuild(ctx: Context, dir: string): Build | null {
  const out = posix.join(dir, '.next');
  const abs = join(ctx.root, out);
  if (!existsSync(join(abs, 'BUILD_ID'))) return null;
  const manifest = readJson<{ rootMainFiles?: string[]; polyfillFiles?: string[]; pages?: Record<string, string[]> }>(
    join(abs, 'build-manifest.json'),
  );
  const app = readJson<{ pages?: Record<string, string[]> }>(join(abs, 'app-build-manifest.json'));
  const sizes = new Map<string, number>();
  const size = (f: string) => {
    if (!sizes.has(f)) sizes.set(f, f.endsWith('.js') ? gz(join(abs, f)) : 0);
    return sizes.get(f)!;
  };
  const base = manifest?.rootMainFiles ?? [];
  const routes: [string, string[]][] = [
    ...Object.entries(app?.pages ?? {}).map(([r, files]): [string, string[]] => [
      r.replace(/\/(page|route)$/, '') || '/',
      [...base, ...files],
    ]),
    ...Object.entries(manifest?.pages ?? {})
      .filter(([r]) => !r.startsWith('/_'))
      .map(([r, files]): [string, string[]] => [r, [...base, ...(manifest?.pages?.['/_app'] ?? []), ...files]]),
  ];
  let initial = 0;
  let heaviest: string | undefined;
  for (const [route, files] of routes) {
    const total = [...new Set(files)].reduce((s, f) => s + size(f), 0);
    if (total > initial) [initial, heaviest] = [total, route];
  }
  const chunkDir = join(abs, 'static', 'chunks');
  const chunks = existsSync(chunkDir)
    ? walkJs(chunkDir).map((f) => ({ file: posix.join(out, 'static/chunks', f), size: gz(join(chunkDir, f)) }))
    : [];
  // without manifests (newer bundlers write others) the biggest chunk is the best guess
  if (!initial && chunks.length) initial = Math.max(...chunks.map((c) => c.size));
  return { dir, out, initial, heaviest, chunks, built: statSync(join(abs, 'BUILD_ID')).mtimeMs };
}

function walkJs(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walkJs(dir, rel));
    else if (e.name.endsWith('.js')) out.push(rel);
  }
  return out;
}

// vite, CRA and other static builds: what index.html loads up front
function staticBuild(ctx: Context, dir: string): Build | null {
  for (const name of ['dist', 'build', 'out']) {
    const out = posix.join(dir, name);
    const html = join(ctx.root, out, 'index.html');
    if (!existsSync(html)) continue;
    const text = readFileSync(html, 'utf8');
    const refs = [...text.matchAll(/<(?:script[^>]+src|link[^>]+rel=["']modulepreload["'][^>]*href)=["']([^"']+\.js)["']/g)].map(
      (m) => m[1],
    );
    let initial = 0;
    for (const ref of new Set(refs)) {
      if (/^(https?:)?\/\//.test(ref)) continue;
      // a non-root base ("/app/assets/x.js") doesn't exist inside dist as is
      const parts = ref.replace(/^\.?\//, '').split('/');
      const file = [0, 1].map((skip) => join(ctx.root, out, ...parts.slice(skip))).find(existsSync);
      if (file) initial += gz(file);
    }
    const abs = join(ctx.root, out);
    const chunks = walkJs(abs).map((f) => ({ file: posix.join(out, f), size: gz(join(abs, f)) }));
    return { dir, out, initial, chunks, built: statSync(html).mtimeMs };
  }
  return null;
}

const KB = 1000;
const WARN_JS = 250 * KB;
const ERROR_JS = 600 * KB;

export const bundle: Check = {
  id: 'bundle',
  level: 'project',
  category: 'performance',
  async run(ctx) {
    const apps = new Set(['.']);
    for (const f of ctx.files) {
      const m = f.match(/^(?:(.*)\/)?(?:next|vite)\.config\.[cm]?[jt]s$/);
      if (m) apps.add(m[1] ?? '.');
    }
    const builds = [...apps]
      .map((dir) => nextBuild(ctx, dir) ?? staticBuild(ctx, dir))
      .filter((b): b is Build => b !== null && b.initial > 0);
    if (!builds.length) return { status: 'skip', summary: 'No production build to measure (build the app first)' };

    const worst = builds.reduce((a, b) => (b.initial > a.initial ? b : a));
    const where = builds.length > 1 ? ` in ${worst.dir}` : '';
    const route = worst.heaviest ? `, heaviest route ${worst.heaviest}` : '';
    const newest = Math.max(...sourceFiles(ctx).map((f) => statSync(join(ctx.root, f), { throwIfNoEntry: false })?.mtimeMs ?? 0));
    const stale = newest - worst.built > 86_400_000 ? ' (build is older than the code)' : '';
    const summary = `Initial JS ${bytes(worst.initial)} gzipped${where}${route}${stale}`;
    const issues = [...worst.chunks]
      .filter((c) => c.size >= KB)
      .sort((a, b) => b.size - a.size)
      .slice(0, 5)
      .map((c) => ({ file: c.file, message: `${bytes(c.size)} gzipped` }));
    if (worst.initial < WARN_JS) return { status: 'ok', summary, issues };
    const vite = ctx.frameworks.includes('vite') && !ctx.frameworks.includes('next');
    return {
      status: worst.initial >= ERROR_JS ? 'error' : 'warn',
      summary,
      issues,
      advice: `Cut initial JS (${bytes(worst.initial)} gzipped): lazy-load heavy routes and libraries`,
      command: vite ? 'npx vite-bundle-visualizer' : undefined,
      minutes: 120,
    };
  },
};

const GENERATED = /@generated|auto-?generated|do not edit/i;
// long by nature: content, translations, seeds, generated code
const DATA_DIRS =
  /\.min\.[cm]?js$|(^|\/)(generated|__generated__|migrations|vendor|content|data|locales?|i18n|translations|seeds?|mocks?|fixtures)\//;
const BIG = 500;
const HUGE = 1000;

export const bigFiles: Check = {
  id: 'big-files',
  level: 'project',
  category: 'performance',
  async run(ctx) {
    const files = sourceFiles(ctx).filter((f) => !TEST_RE.test(f) && !DATA_DIRS.test(f));
    if (!files.length) return { status: 'skip', summary: 'No source files' };
    const sized = files
      .map((file) => {
        const text = readText(ctx, file);
        return { file, lines: GENERATED.test(text.slice(0, 500)) ? 0 : text.split('\n').length };
      })
      .filter((f) => f.lines > BIG)
      .sort((a, b) => b.lines - a.lines);
    if (!sized.length) return { status: 'ok', summary: `No files over ${BIG} lines` };
    const huge = sized.filter((f) => f.lines > HUGE);
    const issues = sized.map((f) => ({ file: f.file, message: `${f.lines} lines` }));
    const top = `${sized[0].file} (${sized[0].lines})`;
    if (!huge.length) return { status: 'ok', summary: `${plural(sized.length, 'file')} over ${BIG} lines, largest ${top}`, issues };
    return {
      status: 'warn',
      summary: `${plural(huge.length, 'file')} over ${HUGE} lines, largest ${top}`,
      issues,
      advice:
        huge.length === 1 ? `Split ${top} into smaller modules` : `Split the ${huge.length} files over ${HUGE} lines, starting with ${top}`,
      minutes: Math.min(30 * huge.length, 180),
      score: huge.length > 3 ? 0.25 : 0.5,
    };
  },
};

const ASSET_LIMITS: [RegExp, number, string][] = [
  [/\.(png|jpe?g|webp|avif|bmp|tiff?)$/i, 300 * KB, 'image'],
  [/\.gif$/i, 1000 * KB, 'gif'],
  [/\.svg$/i, 100 * KB, 'svg'],
  [/\.(mp4|webm|mov)$/i, 5000 * KB, 'video'],
  [/\.(ttf|otf)$/i, 300 * KB, 'font'],
];
// only what ends up on a page; screenshots in docs don't count
const SHIPPED = /(^|\/)(public|static|assets|src|app|pages|components)\//;
const NOT_SHIPPED = /(^|\/)(docs?|\.github|test|tests|__tests__|fixtures|e2e|screenshots)\//;

export const assets: Check = {
  id: 'assets',
  level: 'project',
  category: 'performance',
  async run(ctx) {
    const heavy: { file: string; size: number; kind: string }[] = [];
    for (const file of ctx.files) {
      if (!SHIPPED.test(file) || NOT_SHIPPED.test(file)) continue;
      const rule = ASSET_LIMITS.find(([re]) => re.test(file));
      if (!rule) continue;
      const size = statSync(join(ctx.root, file), { throwIfNoEntry: false })?.size ?? 0;
      if (size > rule[1]) heavy.push({ file, size, kind: rule[2] });
    }
    if (!heavy.length) return { status: 'ok', summary: 'No oversized images, videos or fonts' };
    heavy.sort((a, b) => b.size - a.size);
    const total = heavy.reduce((s, h) => s + h.size, 0);
    const hints = new Set(
      heavy.map((h) => (h.kind === 'font' ? 'fonts to woff2' : h.kind === 'video' ? 'videos to a lower bitrate' : 'images to WebP/AVIF')),
    );
    return {
      status: 'warn',
      summary: `${plural(heavy.length, 'heavy asset')} (${bytes(total)}), largest ${heavy[0].file}`,
      issues: heavy.map((h) => ({ file: h.file, message: bytes(h.size) })),
      advice: `Compress ${plural(heavy.length, 'asset')} (${bytes(total)}): convert ${[...hints].join(', ')}`,
      minutes: 5 * Math.min(heavy.length, 12),
      score: total > 5000 * KB ? 0.25 : 0.5,
    };
  },
};
