import { afterAll, describe, expect, it } from 'vitest';
import * as supabase from '../src/checks/supabase.js';
import { diagnose } from '../src/doctor.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const run = async (root: string, ...checks: (typeof supabase.supabaseRls)[]) => (await diagnose(root, { checks, machine: false })).checks;

describe('migrations', () => {
  it('follows tables through renames, drops and dynamic row level security', () => {
    const tables = supabase.replay([
      {
        file: '1.sql',
        sql: `CREATE TABLE IF NOT EXISTS "public"."users" ("id" uuid PRIMARY KEY);
create table public.posts (id uuid primary key, author_id uuid references public.users(id), body text);
create table notes (id int, user_id uuid, constraint notes_user foreign key (user_id) references users (id));
alter table public.users enable row level security;
create table private.secrets (id int);
create or replace function f() returns void language plpgsql as $$ begin create table public.inside (id int); end $$;
-- create table public.commented (id int);`,
      },
      {
        file: '2.sql',
        sql: `alter table posts enable row level security;
alter table notes rename to memos;
create index on public.memos using "btree" ("user_id");
create table public.gone (id int); drop table if exists public.gone cascade;
ALTER TABLE ONLY "public"."posts" ADD CONSTRAINT "posts_author_key" UNIQUE ("author_id");`,
      },
      {
        file: '3.sql',
        sql: `create table public.bank_tx (id int, doc_id int references public.memos(id));
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['bank_tx'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
END LOOP; END $$;`,
      },
    ]);
    expect([...tables.keys()].sort()).toEqual(['private.secrets', 'public.bank_tx', 'public.memos', 'public.posts', 'public.users']);
    expect(tables.get('public.users')?.rls).toBe(true);
    expect(tables.get('public.memos')?.rls).toBe(false);
    expect(tables.get('public.bank_tx')?.rls).toBe(true);
    expect(tables.get('public.memos')?.fks).toEqual([{ columns: ['user_id'], to: 'public.users' }]);
    expect(tables.get('public.memos')?.indexed.has('user_id')).toBe(true);
    expect(tables.get('public.posts')?.indexed.has('author_id')).toBe(true);
    expect(tables.get('public.bank_tx')?.indexed.has('doc_id')).toBe(false);
  });

  it('reports open tables and foreign keys without an index', async () => {
    const root = fixture({
      'package.json': { name: 'app', dependencies: { '@supabase/supabase-js': '2' } },
      'supabase/migrations/20240101_init.sql':
        'create table public.orgs (id uuid primary key);\ncreate table public.members (id uuid primary key, org_id uuid references public.orgs(id));\nalter table public.orgs enable row level security;\n',
    });
    const [rls, fk] = await run(root, supabase.supabaseRls, supabase.supabaseFkIndexes);
    expect(rls.summary).toBe('1 public table without row level security');
    expect(rls.command).toBe('alter table public.members enable row level security;');
    expect(fk.issues?.map((i) => i.message)).toEqual(['public.members.org_id → public.orgs']);
    expect(fk.command).toBe('create index on public.members (org_id);');
  });
});

describe('service role key', () => {
  const jwt = (role: string) =>
    `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role, iss: 'supabase' })).toString('base64url')}.c2lnbmF0dXJlLXNpZ25hdHVyZQ`;

  it('finds it in browser code and public env vars, not on the server', async () => {
    const root = fixture({
      'package.json': { name: 'app', dependencies: { '@supabase/supabase-js': '2' } },
      '.env.local': 'VITE_SUPABASE_SERVICE_ROLE_KEY=x\nSUPABASE_SERVICE_ROLE_KEY=y\n',
      'src/lib/admin.ts': 'export const key = import.meta.env.VITE_SUPABASE_SERVICE_ROLE_KEY;\n',
      'src/lib/anon.ts': `export const anon = '${jwt('anon')}';\n`,
      'supabase/functions/admin/index.ts': "const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');\n",
      'scripts/seed.ts': `const key = '${jwt('service_role')}';\n`,
      'eval/shim.ts': 'const k = process.env.SUPABASE_SERVICE_ROLE_KEY;\n',
    });
    const [c] = await run(root, supabase.supabaseKeys);
    expect(c.status).toBe('error');
    expect(c.issues?.map((i) => i.file).sort()).toEqual(['.env.local', 'scripts/seed.ts', 'src/lib/admin.ts:1']);
  });
});

describe('edge functions', () => {
  it('flags public functions that never check the caller, following shared imports', async () => {
    const root = fixture({
      'package.json': { name: 'app' },
      'supabase/config.toml':
        '[functions.open]\nverify_jwt = false\n\n[functions.hook]\nverify_jwt = false\n\n[functions.private]\nverify_jwt = true\n',
      'supabase/functions/open/index.ts': "Deno.serve(() => new Response('hi'));\n",
      'supabase/functions/hook/index.ts': "import { guard } from '../_shared/guard.ts';\nDeno.serve((req) => guard(req));\n",
      'supabase/functions/_shared/guard.ts':
        "export const guard = (req: Request) => req.headers.get('Authorization') ? new Response() : new Response(null, { status: 401 });\n",
      'supabase/functions/private/index.ts': "Deno.serve(() => new Response('hi'));\n",
    });
    const [c] = await run(root, supabase.supabaseFunctions);
    expect(c.summary).toBe('1 edge function anyone can call');
    expect(c.issues).toEqual([{ file: 'supabase/functions/open/index.ts', message: 'open: verify_jwt = false and no check of its own' }]);
  });
});
