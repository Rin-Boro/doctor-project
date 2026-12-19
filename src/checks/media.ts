import { closeSync, openSync, readSync } from 'node:fs';
import { join, posix } from 'node:path';
import ts from 'typescript';
import { projectDeps, readText, type Context } from '../context.js';
import type { Check, Issue } from '../types.js';
import { plural } from '../util.js';
import { appFiles, at, parse, walk } from './code.js';

export interface Size {
  width: number;
  height: number;
}

// width and height from the file header; the first 64 KB are enough for every format here
export function imageSize(buf: Buffer): Size | null {
  if (buf.length < 24) return null;
  // PNG: IHDR right after the signature
  if (buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  // GIF
  if (buf.toString('ascii', 0, 3) === 'GIF') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  // WebP: lossy VP8, lossless VP8L, extended VP8X
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const kind = buf.toString('ascii', 12, 16);
    if (kind === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    if (kind === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
    return null;
  }
  // JPEG: walk the markers to a start-of-frame
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

export function readSize(file: string): Size | null {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return imageSize(buf.subarray(0, n));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const RASTER = /\.(png|jpe?g|webp|gif)$/i;
const SHIPPED = /(^|\/)(public|static|assets|src|app|pages|components)\//;
const NOT_SHIPPED = /(^|\/)(docs?|\.github|test|tests|__tests__|fixtures|e2e|screenshots)\//;
export const MAX_WIDTH = 3840;
// a 2x screen needs twice the css size; past three times it's just bytes
const OVERSIZE = 3;

const shipped = (f: string) => SHIPPED.test(f) && !NOT_SHIPPED.test(f);

// "/hero.png" in code → public/hero.png
function publicFile(ctx: Context, src: string): string | undefined {
  if (!src.startsWith('/') || src.startsWith('//')) return undefined;
  const candidates = ctx.files.filter((f) => /(^|\/)public\//.test(f) && f.endsWith(src));
  return candidates.find((f) => f.slice(f.indexOf('public/') + 6) === src);
}

const numberAttr = (el: ts.JsxOpeningLikeElement, name: string, sf: ts.SourceFile): number | undefined => {
  const a = el.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === name);
  if (!a?.initializer) return undefined;
  const text = ts.isStringLiteral(a.initializer)
    ? a.initializer.text
    : ts.isJsxExpression(a.initializer)
      ? (a.initializer.expression?.getText(sf) ?? '')
      : '';
  return /^\d+$/.test(text) ? Number(text) : undefined;
};
const hasAttr = (el: ts.JsxOpeningLikeElement, name: string, sf: ts.SourceFile) =>
  el.attributes.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === name);
const stringAttr = (el: ts.JsxOpeningLikeElement, name: string, sf: ts.SourceFile): string | undefined => {
  const a = el.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === name);
  const init = a?.initializer;
  if (!init) return undefined;
  if (ts.isStringLiteral(init)) return init.text;
  if (
    ts.isJsxExpression(init) &&
    init.expression &&
    (ts.isStringLiteral(init.expression) || ts.isNoSubstitutionTemplateLiteral(init.expression))
  )
    return init.expression.text;
  return undefined;
};

const SVG_JUNK =
  /<metadata[\s>/]|\b(inkscape|sodipodi|sketch|illustrator|serif):|xmlns:(inkscape|sodipodi|sketch)=|<!--\s*Generator:|data:image\/(png|jpe?g);base64/i;

export const media: Check = {
  id: 'media',
  level: 'project',
  category: 'performance',
  async run(ctx) {
    const next = 'next' in projectDeps(ctx);
    const huge: Issue[] = [];
    const oversized: Issue[] = [];
    const fills: Issue[] = [];
    const svgs: Issue[] = [];
    const fonts: Issue[] = [];
    const sizes = new Map<string, Size | null>();
    const sizeOf = (f: string) => {
      if (!sizes.has(f)) sizes.set(f, readSize(join(ctx.root, f)));
      return sizes.get(f)!;
    };

    for (const f of ctx.files) {
      if (!shipped(f)) continue;
      if (RASTER.test(f)) {
        const s = sizeOf(f);
        if (s && s.width > MAX_WIDTH)
          huge.push({ file: f, message: `${s.width}×${s.height}: no screen needs more than ${MAX_WIDTH}px wide` });
      } else if (f.endsWith('.svg')) {
        const text = readText(ctx, f);
        if (SVG_JUNK.test(text))
          svgs.push({
            file: f,
            message: /base64/.test(text)
              ? 'SVG with a raster image inside: ship the image as WebP instead'
              : 'SVG with editor metadata: svgo strips it',
          });
      }
    }

    // how images are used in the code
    const optimized = (sf: ts.SourceFile, el: ts.JsxOpeningLikeElement) =>
      next && el.tagName.getText(sf) === 'Image' && !hasAttr(el, 'unoptimized', sf);
    for (const f of appFiles(ctx)) {
      if (!/\.[jt]sx$/.test(f)) continue;
      const text = readText(ctx, f);
      if (!/<(img|Image)\b/.test(text)) continue;
      const sf = parse(ctx, f);
      if (!sf) continue;
      walk(sf, (n) => {
        if (!ts.isJsxSelfClosingElement(n) && !ts.isJsxOpeningElement(n)) return;
        const tag = n.tagName.getText(sf);
        if (tag !== 'img' && tag !== 'Image') return;
        if (tag === 'Image' && next && hasAttr(n, 'fill', sf) && !hasAttr(n, 'sizes', sf))
          fills.push({ file: at(sf, n), message: '<Image fill> without sizes: every screen downloads the widest version' });
        // next/image serves a resized copy, the file's own size doesn't reach the browser
        if (optimized(sf, n)) return;
        const src = stringAttr(n, 'src', sf);
        const file = src && publicFile(ctx, src);
        const width = numberAttr(n, 'width', sf);
        const s = file && width ? sizeOf(file) : null;
        if (s && width && s.width > width * OVERSIZE)
          oversized.push({ file: at(sf, n), message: `${src} is ${s.width}px wide but shown at ${width}px: resize it to ${width * 2}px` });
      });
    }

    // fonts: one request to Google before any text shows, and invisible text while they load
    for (const f of ctx.files) {
      if (!/\.(css|scss|sass|less|html|[jt]sx)$/.test(f) || (!shipped(f) && !f.endsWith('.html'))) continue;
      const text = readText(ctx, f);
      if (next && /fonts\.googleapis\.com/.test(text))
        fonts.push({ file: f, message: 'Google Fonts loaded from their servers: next/font self-hosts them with no layout shift' });
      if (/\.(css|scss|sass|less)$/.test(f)) {
        for (const m of text.matchAll(/@font-face\s*\{[^}]*\}/g))
          if (!/font-display/.test(m[0])) {
            fonts.push({
              file: `${f}:${text.slice(0, m.index).split('\n').length}`,
              message: '@font-face without font-display: text stays invisible until the font loads, add font-display: swap',
            });
          }
      }
    }
    const fontFiles = ctx.files.filter((f) => shipped(f) && /\.(woff2?|ttf|otf)$/i.test(f));
    const families = new Map<string, number>();
    for (const f of fontFiles) {
      const family = posix
        .basename(f)
        .replace(
          /[-_ ]?(thin|extralight|ultralight|light|regular|book|medium|semibold|demibold|bold|extrabold|heavy|black)?(italic)?\.\w+$/i,
          '',
        );
      families.set(family, (families.get(family) ?? 0) + 1);
    }
    for (const [family, n] of families)
      if (n > 4) fonts.push({ message: `${n} files of ${family}: a variable font or fewer weights load faster` });

    const issues = [...huge, ...oversized, ...fills, ...svgs, ...fonts];
    if (!issues.length) return { status: 'ok', summary: 'Images sized for their use, fonts load without blocking' };
    const parts = [
      huge.length + oversized.length && `${plural(huge.length + oversized.length, 'image')} far bigger than shown`,
      fills.length && `${plural(fills.length, '<Image fill>')} without sizes`,
      svgs.length && `${plural(svgs.length, 'bloated SVG')}`,
      fonts.length && `${plural(fonts.length, 'font issue')}`,
    ].filter(Boolean);
    const fixable = huge.length + svgs.length;
    return {
      status: issues.length > 2 ? 'warn' : 'ok',
      summary: parts.join(', '),
      issues,
      advice: fixable
        ? `Resize and clean up images (${plural(fixable, 'file')}): doctor-project fix does it and keeps the originals`
        : oversized.length
          ? `Resize images to twice the size they're shown at, starting with ${oversized[0].file}`
          : fills.length
            ? 'Add sizes to <Image fill>, e.g. sizes="(max-width: 768px) 100vw, 50vw"'
            : 'Self-host fonts with font-display: swap (next/font does both)',
      command: fixable ? 'npx doctor-project fix' : undefined,
      minutes: 3 * Math.min(issues.length, 20),
      score: Math.max(
        0.4,
        1 - huge.length * 0.05 - oversized.length * 0.05 - fills.length * 0.03 - svgs.length * 0.02 - fonts.length * 0.03,
      ),
    };
  },
};
