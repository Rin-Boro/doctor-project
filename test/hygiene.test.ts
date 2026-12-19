import { afterAll, describe, expect, it } from 'vitest';
import * as hygiene from '../src/checks/hygiene.js';
import * as next from '../src/checks/next.js';
import { parseSchema, prismaIndexes } from '../src/checks/prisma.js';
import { diagnose } from '../src/doctor.js';
import type { Check } from '../src/types.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const check = async (files: Record<string, string | object>, c: Check, deps: Record<string, string> = { next: '15', react: '19' }) =>
  (await diagnose(fixture({ 'package.json': { name: 'app', dependencies: deps }, ...files }), { checks: [c], machine: false })).checks[0];

const SCHEMA = `
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}
model User {
  id    String @id
  email String @unique
  posts Post[]
}
model Post {
  id        String   @id
  authorId  String
  slug      String
  status    String
  createdAt DateTime
  author    User     @relation(fields: [authorId], references: [id])
  @@unique([authorId, slug])
}
`;

describe('prisma indexes', () => {
  it('reads models, relations and indexes', () => {
    const [user, post] = parseSchema(SCHEMA);
    expect(user.indexes).toEqual([['id'], ['email']]);
    expect(post.relations).toEqual(new Set(['author']));
    expect(post.indexes).toContainEqual(['authorId', 'slug']);
  });

  it('flags filters and sorts on fields no index starts with', async () => {
    const c = await check(
      {
        'prisma/schema.prisma': SCHEMA,
        'src/posts.ts': `import { prisma } from './db';
export const byAuthor = (id: string) => prisma.post.findMany({ where: { authorId: id }, take: 20 });
export const drafts = () => prisma.post.findMany({ where: { status: 'draft' }, take: 20 });
export const draftCount = () => prisma.post.count({ where: { status: 'draft' } });
export const latest = () => prisma.post.findMany({ orderBy: { createdAt: 'desc' }, take: 10 });
export const mine = (id: string) => prisma.post.findMany({ where: { authorId: id, status: 'draft' } });`,
      },
      prismaIndexes,
    );
    expect(c.status).toBe('warn');
    expect(c.issues?.map((i) => i.message)).toEqual([
      'Post filtered by status in 2 places with no index on it: add @@index([status]) to model Post',
      'Post sorted by createdAt with no index on it: add @@index([createdAt]) to model Post',
    ]);
  });
});

describe('leftovers', () => {
  it('finds debugger, console.log in components and localhost used as an address', async () => {
    const c = await check(
      {
        'src/components/Card.tsx': `export function Card() { console.log('render'); console.log('x'); return <div /> }`,
        'src/server/log.ts': `export const log = (m: string) => console.log(m);`,
        'src/api.ts': `export const API_URL = 'http://localhost:4000';
export const fallback = process.env.API ?? 'http://localhost:4000';
export const lesson = 'Open http://localhost:3000 in the browser';
export function go() { debugger; return fetch(\`http://localhost:4000/items\`); }`,
      },
      hygiene.leftovers,
    );
    const messages = c.issues!.map((i) => `${i.file} ${i.message}`);
    expect(messages).toEqual([
      'src/api.ts:4 debugger statement',
      'src/api.ts:1 hardcoded http://localhost:4000: breaks once deployed, read it from env',
      'src/api.ts:4 hardcoded http://localhost:4000: breaks once deployed, read it from env',
      'src/components/Card.tsx:1 2 console.logs in code that runs in the browser',
    ]);
  });
});

describe('async errors', () => {
  it('finds unawaited prisma calls, express 4 handlers without try and .then without .catch', async () => {
    const c = await check(
      {
        'src/server.ts': `import express from 'express';
const app = express();
app.get('/a', async (req, res) => { const x = await load(); res.json(x); });
app.get('/b', async (req, res) => { try { res.json(await load()); } catch (e) { res.status(500).end(); } });
app.post('/c', async (req, res) => { prisma.user.create({ data: req.body }); res.end(); });
load().then((x) => console.log(x));
load().then(ok, fail);
load().then(ok).catch(fail);`,
      },
      hygiene.asyncErrors,
      { express: '^4.19.0' },
    );
    expect(c.status).toBe('error');
    expect(c.issues!.map((i) => i.file)).toEqual(['src/server.ts:5', 'src/server.ts:3', 'src/server.ts:6']);
  });

  it('trusts express 5 with async handlers', async () => {
    const c = await check({ 'src/server.ts': `app.get('/a', async (req, res) => { res.json(await load()); });` }, hygiene.asyncErrors, {
      express: '^5.1.0',
    });
    expect(c.status).toBe('ok');
  });
});

describe('env example', () => {
  it('compares .env.example with what the code reads', async () => {
    const c = await check(
      {
        '.env.example': 'DATABASE_URL=\nSTRIPE_KEY=\nOLD_FLAG=1\n',
        'src/pay.ts': 'export const key = process.env.STRIPE_KEY; export const hook = process.env.STRIPE_WEBHOOK_SECRET;',
      },
      hygiene.envExample,
    );
    expect(c.issues!.map((i) => i.message)).toEqual([
      'STRIPE_WEBHOOK_SECRET is read in code but missing from .env.example',
      'OLD_FLAG is in .env.example but nothing reads it',
    ]);
  });
});

describe('env example in a monorepo', () => {
  it('holds each app to its own example', async () => {
    const c = await check(
      {
        'apps/api/.env.example': 'DB_URL=\n',
        'apps/api/src/db.ts': 'export const db = process.env.DB_URL; export const k = process.env.API_KEY;',
        'apps/web/.env.example': 'NEXT_PUBLIC_SITE=\n',
        'apps/web/src/site.ts': 'export const site = process.env.NEXT_PUBLIC_SITE;',
      },
      hygiene.envExample,
    );
    expect(c.issues!.map((i) => i.message)).toEqual(['API_KEY is read in code but missing from apps/api/.env.example']);
  });
});

describe('next.js', () => {
  it('flags client pages, <img>, missing metadata and dynamic pages without titles', async () => {
    const c = await check(
      {
        'app/layout.tsx': 'export default function L({ children }) { return children }',
        'app/login/page.tsx': `'use client';\nexport default function P() { return <img src="/hero.png" /> }`,
        'app/blog/[slug]/page.tsx': 'export default function P() { return <img src="/logo.svg" /> }',
        'app/docs/[id]/page.tsx': 'export async function generateMetadata() { return {} }\nexport default function P() { return null }',
        'app/(dashboard)/items/[id]/page.tsx': 'export default function P() { return null }',
      },
      next.nextPractices,
    );
    expect(c.status).toBe('warn');
    expect(c.issues!.map((i) => i.file)).toEqual([
      'app/login/page.tsx',
      'app/layout.tsx',
      'app/blog/[slug]/page.tsx',
      'app/login/page.tsx:2',
    ]);
  });
});
