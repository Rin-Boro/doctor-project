import { afterAll, describe, expect, it } from 'vitest';
import { imageSize, media } from '../src/checks/media.js';
import { createContext } from '../src/context.js';
import { diagnose } from '../src/doctor.js';
import { imageFixes } from '../src/fix/images.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

export function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

function jpeg(width: number, height: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  const sof = Buffer.alloc(19);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
}

function webpLossless(width: number, height: number): Buffer {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'ascii');
  b.write('WEBP', 8, 'ascii');
  b.write('VP8L', 12, 'ascii');
  b.writeUInt32LE((width - 1) | ((height - 1) << 14), 21);
  return b;
}

describe('image headers', () => {
  it('reads width and height of png, jpeg, webp and gif', () => {
    expect(imageSize(png(4000, 3000))).toEqual({ width: 4000, height: 3000 });
    expect(imageSize(jpeg(1920, 1080))).toEqual({ width: 1920, height: 1080 });
    expect(imageSize(webpLossless(800, 600))).toEqual({ width: 800, height: 600 });
    const gif = Buffer.alloc(24);
    gif.write('GIF89a', 0, 'ascii');
    gif.writeUInt16LE(320, 6);
    gif.writeUInt16LE(240, 8);
    expect(imageSize(gif)).toEqual({ width: 320, height: 240 });
    expect(imageSize(Buffer.from('not an image at all, really'))).toBeNull();
  });
});

describe('media', () => {
  const files = {
    'package.json': { name: 'site', dependencies: { next: '15', react: '19' } },
    'public/hero.png': png(5000, 2000),
    'public/avatar.jpg': jpeg(1600, 1600),
    'public/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="x"><metadata/></svg>',
    'src/app/page.tsx': `import Image from 'next/image';
export default function P() {
  return <>
    <img src="/avatar.jpg" width={64} />
    <Image src="/hero.png" fill />
    <Image src="/hero.png" fill sizes="100vw" />
    <Image src="/avatar.jpg" width={64} height={64} />
  </>;
}`,
    'src/app/globals.css': `@import url('https://fonts.googleapis.com/css2?family=Inter');
@font-face { font-family: X; src: url(x.woff2); }`,
  };

  it('finds oversized images, <Image fill> without sizes, bloated svgs and blocking fonts', async () => {
    const c = (await diagnose(fixture(files), { checks: [media], machine: false })).checks[0];
    expect(c.status).toBe('warn');
    expect(c.issues!.map((i) => i.file)).toEqual([
      'public/hero.png',
      'src/app/page.tsx:4',
      'src/app/page.tsx:5',
      'public/logo.svg',
      'src/app/globals.css',
      'src/app/globals.css:2',
    ]);
  });

  it('plans compression and svg cleanup, keeping originals', async () => {
    const ctx = await createContext(fixture(files));
    const fixes = imageFixes(ctx);
    expect(fixes.map((f) => f.id)).toEqual(['images', 'svg']);
    expect(fixes[0].preview[0]).toBe('public/hero.png  0 KB, 5000px → 3840px');
    expect(fixes.every((f) => !f.safe)).toBe(true);
  });
});
