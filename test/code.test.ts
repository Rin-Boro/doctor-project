import { afterAll, describe, expect, it } from 'vitest';
import * as code from '../src/checks/code.js';
import { diagnose } from '../src/doctor.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const check = async (files: Record<string, string | object>, c: typeof code.pagination) =>
  (
    await diagnose(fixture({ 'package.json': { name: 'app', dependencies: { next: '15', react: '19' } }, ...files }), {
      checks: [c],
      machine: false,
    })
  ).checks[0];

describe('render loops', () => {
  it('finds setState during render, effects that feed themselves and unconditional self-rendering', async () => {
    const c = await check(
      {
        'src/Bad.tsx': `import { useEffect, useState } from 'react';
export function Counter() {
  const [n, setN] = useState(0);
  setN(n + 1);
  return <b>{n}</b>;
}
export function Clock() {
  const [t, setT] = useState(0);
  useEffect(() => { setT(Date.now()); });
  return <b>{t}</b>;
}
export const Mirror = ({ items }: { items: string[] }) => {
  const [list, setList] = useState(items);
  useEffect(() => { setList([...list]); }, [list]);
  return <b>{list.length}</b>;
};
export function Loop() {
  return <div><Loop /></div>;
}
`,
        'src/Good.tsx': `import { useEffect, useState } from 'react';
export function Tree({ node }: { node: { children: any[] } }) {
  return <ul>{node.children.map((c, i) => <Tree key={i} node={c} />)}</ul>;
}
export function Search({ q }: { q: string }) {
  const [r, setR] = useState('');
  useEffect(() => { if (q) setR(q); }, [q]);
  useEffect(() => { const id = setInterval(() => setR('x'), 1000); return () => clearInterval(id); }, []);
  return <button onClick={() => setR('')}>{r}</button>;
}
`,
      },
      code.renderLoopsCheck,
    );
    expect(c.status).toBe('error');
    expect(c.issues!.map((i) => i.file)).toEqual(['src/Bad.tsx:4', 'src/Bad.tsx:9', 'src/Bad.tsx:14', 'src/Bad.tsx:18']);
  });
});

describe('requests in loops', () => {
  it('flags one request per item, not retries', async () => {
    const c = await check(
      {
        'src/load.ts': `import { prisma } from './db';
export async function load(ids: string[]) {
  const out = [];
  for (const id of ids) out.push(await prisma.user.findUnique({ where: { id } }));
  await Promise.all(ids.map(async (id) => await fetch('/api/' + id)));
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await fetch('/api/x'); } catch {}
  }
  return out;
}
`,
      },
      code.requestsInLoops,
    );
    expect(c.status).toBe('warn');
    expect(c.issues!.map((i) => i.file)).toEqual(['src/load.ts:4', 'src/load.ts:5']);
    expect(c.summary).toBe('2 requests inside loops, 1 one after another');
  });
});

describe('pagination', () => {
  it('flags unbounded list queries and leaves limited or per-user ones', async () => {
    const c = await check(
      {
        'src/q.ts': `import mongoose from 'mongoose';
import { prisma, db, users } from './db';
const LESSONS = [{ id: 1 }];
export const a = () => prisma.post.findMany({ where: { published: true } });
export const b = () => prisma.post.findMany({ take: 20 });
export const c = (userId: string) => prisma.progress.findMany({ where: { userId } });
export const d = () => User.find();
export const e = () => User.find().limit(10);
export const f = () => db.select().from(users);
export const g = () => db.select().from(users).limit(5);
export const h = () => LESSONS.find((l) => l.id === 1);
export const i = () => supabase.from('spaces').select('*');
export const j = (id: string) => supabase.from('acl').delete().eq('id', id).select('id');
export const k = () => supabase.from('acl').insert({ a: 1 }).select();
declare const User: any;
declare const supabase: any;
`,
      },
      code.pagination,
    );
    expect(c.issues!.map((i) => i.file)).toEqual(['src/q.ts:4', 'src/q.ts:7', 'src/q.ts:9', 'src/q.ts:12']);
  });
});

describe('unlinked pages', () => {
  it('finds pages nothing links to', async () => {
    const c = await check(
      {
        'app/page.tsx': 'export default function P() { return <a href="/about">a</a>; }\n',
        'app/about/page.tsx': 'export default function P() { return null; }\n',
        'app/(shop)/items/[id]/page.tsx': 'export default function P() { return null; }\n',
        'app/old-promo/page.tsx': 'export default function P() { return null; }\n',
        'src/nav.tsx': 'export const link = (id: string) => `/items/${id}`;\n',
      },
      code.unlinkedPages,
    );
    expect(c.issues).toEqual([{ file: 'app/old-promo/page.tsx', message: '/old-promo: no link, redirect or router.push points here' }]);
  });
});

describe('render loops behind an early return', () => {
  it("doesn't flag an effect that returns before setting what it depends on", async () => {
    const c = await check(
      {
        'src/SignIn.tsx': `import { useEffect, useState } from 'react';
export function SignIn({ error }: { error?: string }) {
  const [last, setLast] = useState<string>();
  useEffect(() => {
    if (!error || last === error) return;
    setLast(error);
  }, [error, last]);
  return null;
}`,
      },
      code.renderLoopsCheck,
    );
    expect(c.status).toBe('ok');
  });
});
