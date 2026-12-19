import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { MAX_WIDTH, readSize } from '../checks/media.js';
import type { Context } from '../context.js';
import { run, shellSafe } from '../exec.js';
import { bytes, plural } from '../util.js';
import type { Fix } from './fixers.js';

const KB = 1024;
const RASTER = /\.(png|jpe?g|webp)$/i;
const SHIPPED = /(^|\/)(public|static|assets|src|app|pages|components)\//;
const NOT_SHIPPED = /(^|\/)(docs?|\.github|test|tests|__tests__|fixtures|e2e|screenshots)\//;
const HEAVY = 300 * KB;
const SVG_JUNK = /<metadata[\s>/]|\b(inkscape|sodipodi|sketch|illustrator|serif):|xmlns:(inkscape|sodipodi|sketch)=|<!--\s*Generator:/i;
export const ORIGINALS = '.doctor-project/originals';

// sharp comes with next and many image tools; doctor-project doesn't ship a native module of its own
function loadSharp(root: string): ((input: Buffer) => any) | null {
  for (const from of [join(root, 'package.json'), import.meta.url]) {
    try {
      return createRequire(from)('sharp');
    } catch {}
  }
  return null;
}

function keepOriginal(ctx: Context, file: string) {
  const dest = join(ctx.root, ORIGINALS, file);
  if (existsSync(dest)) return;
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(join(ctx.root, file), dest);
  const ignore = join(ctx.root, '.gitignore');
  if (ctx.git && !(existsSync(ignore) && readFileSync(ignore, 'utf8').includes(ORIGINALS))) appendFileSync(ignore, `\n${ORIGINALS}/\n`);
}

export async function compress(sharp: (input: Buffer) => any, input: Buffer, file: string): Promise<Buffer> {
  let img = sharp(input).rotate();
  const meta = await img.metadata();
  if ((meta.width ?? 0) > MAX_WIDTH) img = img.resize({ width: MAX_WIDTH });
  if (/\.png$/i.test(file)) img = img.png({ compressionLevel: 9, palette: true, quality: 85, effort: 10 });
  else if (/\.jpe?g$/i.test(file)) img = img.jpeg({ quality: 80, mozjpeg: true });
  else img = img.webp({ quality: 80 });
  return img.toBuffer();
}

export function imageFixes(ctx: Context): Fix[] {
  const fixes: Fix[] = [];
  const shipped = ctx.files.filter((f) => SHIPPED.test(f) && !NOT_SHIPPED.test(f) && !f.startsWith(ORIGINALS));
  const heavy = shipped
    .filter((f) => RASTER.test(f))
    .map((f) => ({ file: f, size: statSync(join(ctx.root, f)).size, dims: readSize(join(ctx.root, f)) }))
    .filter((i) => i.size > HEAVY || (i.dims?.width ?? 0) > MAX_WIDTH)
    .sort((a, b) => b.size - a.size);
  if (heavy.length) {
    const sharp = loadSharp(ctx.root);
    fixes.push({
      id: 'images',
      title: `Compress ${plural(heavy.length, 'image')} (${bytes(heavy.reduce((s, i) => s + i.size, 0))}), same names and formats`,
      preview: [
        ...heavy.map(
          (i) => `${i.file}  ${bytes(i.size)}${(i.dims?.width ?? 0) > MAX_WIDTH ? `, ${i.dims!.width}px → ${MAX_WIDTH}px` : ''}`,
        ),
        `Originals go to ${ORIGINALS}/`,
        ...(sharp ? [] : ['Needs sharp: npm i -D sharp (Next.js projects already have it)']),
      ],
      safe: false,
      async apply() {
        if (!sharp) throw new Error('sharp is not installed: npm i -D sharp, then run fix again');
        let saved = 0;
        for (const { file, size } of heavy) {
          const path = join(ctx.root, file);
          const out = await compress(sharp, readFileSync(path), file);
          // some files are already as small as they get
          if (out.length >= size * 0.95) continue;
          keepOriginal(ctx, file);
          writeFileSync(path, out);
          saved += size - out.length;
        }
        console.log(`  Saved ${bytes(saved)} on images`);
      },
    });
  }

  // a name with % or a quote can't go through cmd on Windows, svgo would get something else
  const svgs = shipped.filter((f) => f.endsWith('.svg') && shellSafe(f) && SVG_JUNK.test(readFileSync(join(ctx.root, f), 'utf8')));
  if (svgs.length) {
    fixes.push({
      id: 'svg',
      title: `Strip editor metadata from ${plural(svgs.length, 'SVG')} with svgo`,
      preview: [...svgs, `Originals go to ${ORIGINALS}/`],
      safe: false,
      async apply() {
        for (const f of svgs) keepOriginal(ctx, f);
        for (let i = 0; i < svgs.length; i += 20) {
          const res = await run('npx', ['-y', 'svgo', '--quiet', ...svgs.slice(i, i + 20)], { cwd: ctx.root, timeout: 300_000 });
          if (res.code !== 0) throw new Error(`svgo failed: ${(res.stderr || res.stdout).trim().split('\n').pop()}`);
        }
      },
    });
  }
  return fixes;
}
