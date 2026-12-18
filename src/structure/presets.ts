import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { allDeps, type Context } from '../context.js';
import type { Rule, StructureConfig } from '../config.js';

const EXT = '{tsx,jsx,ts,js}';

function prefix(ctx: Context, dir: string): string | null {
  if (existsSync(join(ctx.root, 'src', dir))) return 'src/';
  if (existsSync(join(ctx.root, dir))) return '';
  return null;
}

function nextApp(p: string): StructureConfig {
  const special = 'page,layout,template,loading,error,global-error,not-found,default,route';
  const meta = 'opengraph-image,twitter-image,icon,apple-icon,sitemap,robots,manifest';
  return {
    preset: 'nextjs-app',
    layers: {
      pages: [`${p}app/**/{${special}}.${EXT}`, `${p}app/**/{${meta}}.${EXT}`],
      // everything else colocated under app/
      app: `${p}app/**`,
      ui: `${p}components/**`,
      hooks: `${p}hooks/**`,
      lib: [`${p}lib/**`, `${p}utils/**`],
      server: `${p}server/**`,
    },
    routes: [`${p}app/**/{${special}}.${EXT}`, `${p}app/**/{${meta}}.${EXT}`],
    rules: [
      // colocating a page's client components next to it is the app router way
      { kind: 'component', in: ['ui', 'app'] },
      { kind: 'hook', in: ['hooks', 'ui'] },
      { from: 'ui', deny: ['pages'] },
      { from: 'hooks', deny: ['pages', 'ui'] },
      { from: 'lib', deny: ['pages', 'ui', 'hooks'] },
    ],
  };
}

function nextPages(p: string): StructureConfig {
  return {
    preset: 'nextjs-pages',
    layers: {
      api: `${p}pages/api/**`,
      pages: `${p}pages/**`,
      ui: `${p}components/**`,
      hooks: `${p}hooks/**`,
      lib: [`${p}lib/**`, `${p}utils/**`],
    },
    routes: [`${p}pages/**/*.${EXT}`],
    rules: [
      { kind: 'component', in: ['ui'] },
      { kind: 'hook', in: ['hooks', 'ui'] },
      { from: 'ui', deny: ['pages', 'api'] },
      { from: 'hooks', deny: ['pages', 'api', 'ui'] },
      { from: 'lib', deny: ['pages', 'ui', 'hooks'] },
    ],
  };
}

function viteReact(): StructureConfig {
  return {
    preset: 'vite-react',
    layers: {
      pages: 'src/{pages,routes,views,screens}/**',
      layouts: 'src/layouts/**',
      ui: 'src/components/**',
      hooks: 'src/hooks/**',
      api: 'src/{api,services}/**',
      store: 'src/{store,stores}/**',
      lib: 'src/{lib,utils,helpers}/**',
    },
    // no file routing here: a page is a file right in pages/, an index, or named *Page
    routes: ['src/{pages,routes,views,screens}/*.{tsx,jsx}', 'src/{pages,routes,views,screens}/**/{index,*Page,*.page}.{tsx,jsx}'],
    rules: [
      { kind: 'component', in: ['ui', 'layouts'] },
      { kind: 'hook', in: ['hooks', 'ui'] },
      { from: 'ui', deny: ['pages', 'layouts'] },
      { from: 'hooks', deny: ['pages', 'ui'] },
      { from: 'api', deny: ['pages', 'ui', 'hooks'] },
      { from: 'lib', deny: ['pages', 'ui', 'hooks', 'api', 'store'] },
    ],
  };
}

function nest(): StructureConfig {
  return {
    preset: 'nest',
    layers: {
      common: 'src/{common,shared}/**',
      controllers: 'src/**/*.controller.ts',
      dto: ['src/**/dto/**', 'src/**/*.dto.ts'],
      entities: ['src/**/{entities,schemas}/**', 'src/**/*.{entity,schema}.ts'],
      services: ['src/**/*.{service,repository}.ts'],
      modules: 'src/**/*.module.ts',
    },
    rules: [
      { from: 'services', deny: ['controllers', 'modules'] },
      { from: 'entities', deny: ['controllers', 'services', 'modules', 'dto'] },
      { from: 'dto', deny: ['controllers', 'services', 'modules'] },
      { from: 'common', deny: ['controllers', 'services', 'modules'] },
      // users.service.ts, create-user.dto.ts: the part before the first dot
      { files: 'src/**/*.ts', naming: 'kebab-case' },
    ],
  };
}

const FSD = ['app', 'pages', 'widgets', 'features', 'entities', 'shared'];

function fsd(): StructureConfig {
  const rules: Rule[] = [];
  // a layer may only import from the layers below it
  FSD.forEach((layer, i) => {
    if (i > 0) rules.push({ from: layer, deny: FSD.slice(0, i) });
  });
  for (const layer of ['pages', 'widgets', 'features', 'entities']) rules.push({ slices: layer });
  return {
    preset: 'fsd',
    layers: Object.fromEntries(FSD.map((l) => [l, `src/${l}/**`])),
    rules,
  };
}

export const PRESETS = ['nextjs-app', 'nextjs-pages', 'vite-react', 'fsd', 'nest'];

export function preset(ctx: Context, name: string): StructureConfig | null {
  switch (name) {
    case 'nextjs-app':
      return nextApp(prefix(ctx, 'app') ?? '');
    case 'nextjs-pages':
      return nextPages(prefix(ctx, 'pages') ?? '');
    case 'vite-react':
      return viteReact();
    case 'fsd':
      return fsd();
    case 'nest':
      return nest();
    default:
      return null;
  }
}

export function detectPreset(ctx: Context): string | null {
  const fsdDirs = FSD.filter((d) => existsSync(join(ctx.root, 'src', d)));
  if (fsdDirs.length >= 4 && fsdDirs.includes('shared')) return 'fsd';
  if (ctx.frameworks.includes('nest') && existsSync(join(ctx.root, 'src'))) return 'nest';
  if (ctx.frameworks.includes('next')) {
    if (prefix(ctx, 'app') !== null) return 'nextjs-app';
    if (prefix(ctx, 'pages') !== null) return 'nextjs-pages';
  }
  // React Native apps lay out screens and navigation differently
  const native = ['react-native', 'expo'].some((d) => d in allDeps(ctx.pkg));
  if (ctx.frameworks.includes('react') && !native && existsSync(join(ctx.root, 'src'))) return 'vite-react';
  return null;
}
