import { afterAll, describe, expect, it } from 'vitest';
import { deprecatedApis, legacyApis } from '../src/checks/apis.js';
import { diagnose } from '../src/doctor.js';
import type { Check } from '../src/types.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const run = async (files: Record<string, string | object>, c: Check) =>
  (await diagnose(fixture(files), { checks: [c], machine: false })).checks[0];

const LIB = `
/** @deprecated use fetchItems */
export declare function loadItems(): string[];
export declare function fetchItems(): string[];
export declare function parse(s: string): number;
/** @deprecated pass a string */
export declare function parse(n: number): number;
export interface ButtonProps {
  /** @deprecated use onPress */
  onClick?: () => void;
  onPress?: () => void;
}
export declare function Button(props: ButtonProps): null;
export interface Options {
  /** @deprecated retries are automatic now */
  retry?: number;
  timeout?: number;
}
export declare function connect(o: Options): void;
`;

describe('deprecated APIs', () => {
  it('finds uses of anything marked @deprecated, with the reason', async () => {
    const c = await run(
      {
        'package.json': { name: 'app', dependencies: { lib: '1.0.0' } },
        'tsconfig.json': {
          compilerOptions: { strict: true, jsx: 'react-jsx', module: 'esnext', moduleResolution: 'bundler', noEmit: true },
        },
        'node_modules/lib/package.json': { name: 'lib', version: '1.0.0', types: 'index.d.ts' },
        'node_modules/lib/index.d.ts': LIB,
        'node_modules/react/package.json': { name: 'react', version: '19.0.0' },
        'node_modules/react/jsx-runtime.d.ts':
          'export declare const jsx: any; export declare namespace JSX { interface IntrinsicElements { [k: string]: any } }',
        'src/app.tsx': `import { loadItems, fetchItems, parse, Button, connect } from 'lib';
export const a = loadItems();
export const b = loadItems();
export const c = fetchItems();
export const d = parse('1');
export const e = parse(2);
connect({ retry: 3, timeout: 10 });
export const f = <Button onClick={() => {}} />;
export const g = <Button onPress={() => {}} />;`,
      },
      deprecatedApis,
    );
    expect(c.status).toBe('warn');
    expect(c.issues!.map((i) => `${i.file} ${i.message}`)).toEqual([
      'src/app.tsx:2 lib.loadItems is deprecated: use fetchItems (2 places)',
      'src/app.tsx:6 lib.parse is deprecated: pass a string',
      'src/app.tsx:7 lib.Options.retry is deprecated: retries are automatic now',
      'src/app.tsx:8 <Button onClick> is deprecated: use onPress',
    ]);
  }, 60_000);
});

describe('legacy framework APIs', () => {
  it('finds what React 19 and the app router ignore or removed', async () => {
    const c = await run(
      {
        'package.json': { name: 'app', dependencies: { next: '15.0.0', react: '19.0.0', 'react-dom': '19.0.0' } },
        'app/page.tsx': `import { useRouter } from 'next/router';
export async function getServerSideProps() { return { props: {} } }
export default function Page() { return null }`,
        'src/Card.tsx': `export function Card({ title }) { return <b>{title}</b> }
Card.defaultProps = { title: 'x' };`,
        'src/old.ts': `import { render } from 'react-dom';
export const b = new Buffer('x');`,
        'src/link.tsx': `import Link from 'next/link';
export const L = () => <Link href="/" legacyBehavior><a>home</a></Link>;`,
      },
      legacyApis,
    );
    expect(c.status).toBe('error');
    expect(c.issues!.map((i) => i.file)).toEqual([
      'app/page.tsx:1',
      'app/page.tsx:2',
      'src/Card.tsx:2',
      'src/link.tsx:2',
      'src/old.ts:1',
      'src/old.ts:2',
    ]);
  });
});
