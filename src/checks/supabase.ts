import { posix } from 'node:path';
import { readText, sourceFiles, TEST_RE, type Context } from '../context.js';
import type { Check, Issue } from '../types.js';
import { list, plural } from '../util.js';

// --- reading migrations ------------------------------------------------------------

export interface Table {
  name: string;
  rls: boolean;
  // where it was created, for the report
  file: string;
  // foreign keys, each by its columns; indexes by their leading column
  fks: { columns: string[]; to: string }[];
  indexed: Set<string>;
}

// comments and function bodies: a ; or "create table" inside $$ ... $$ isn't a statement of the migration
export function stripSql(sql: string): string {
  return sql
    .replace(/\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g, "''")
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
}

const ident = (s: string) => s.replace(/"/g, '').toLowerCase();
// public.users, "public"."users" and users are the same table
function qualify(name: string): string {
  const parts = ident(name).split('.');
  return parts.length === 1 ? `public.${parts[0]}` : parts.slice(-2).join('.');
}

// the text between the parenthesis at `open` and its match
function inParens(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

function splitTop(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '(') depth++;
    else if (body[i] === ')') depth--;
    else if (body[i] === ',' && depth === 0) {
      out.push(body.slice(start, i));
      start = i + 1;
    }
  }
  out.push(body.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

const cols = (s: string) => s.split(',').map((c) => ident(c.trim().split(/\s+/)[0]));
const NAME = String.raw`((?:"[^"]+"|\w+)(?:\s*\.\s*(?:"[^"]+"|\w+))?)`;

const STATEMENT = new RegExp(
  [
    String.raw`create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?${NAME}\s*(\(|partition\s+of|as\b)`,
    String.raw`create\s+(?:temp|temporary)\s+table`,
    String.raw`alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+(enable|disable|force|no\s+force)\s+row\s+level\s+security`,
    String.raw`alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+rename\s+to\s+${NAME}`,
    String.raw`alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+set\s+schema\s+(\w+)`,
    String.raw`alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+add\s+(?:constraint\s+\S+\s+)?foreign\s+key\s*\(([^)]*)\)\s*references\s+${NAME}`,
    String.raw`drop\s+table\s+(?:if\s+exists\s+)?([^;]+)`,
    String.raw`create\s+(?:unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?(?:\S+\s+)?on\s+(?:only\s+)?${NAME}\s*(?:using\s+"?\w+"?\s*)?\(`,
    String.raw`alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+add\s+(?:constraint\s+\S+\s+)?(?:primary\s+key|unique)\s*\(([^)]*)\)`,
  ].join('|'),
  'gi',
);

// replays the migrations in order: what exists at the end, and whether row level security is on for it
export function replay(migrations: { file: string; sql: string }[]): Map<string, Table> {
  const tables = new Map<string, Table>();
  for (const { file, sql } of migrations) {
    const text = stripSql(sql);
    // EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t) in a loop over table names
    const dynamicRls = /%I[^']*enable\s+row\s+level\s+security/i.test(sql);
    for (const m of text.matchAll(STATEMENT)) {
      const [, created, kind, rlsOn, rlsWhat, renFrom, renTo, moved, schema, fkTable, fkCols, fkTo, dropped, idxTable, keyTable, keyCols] =
        m;
      if (created) {
        const name = qualify(created);
        const table: Table = tables.get(name) ?? { name, rls: false, file, fks: [], indexed: new Set() };
        tables.set(name, table);
        // partitions and "create table as" have no column list to read
        if (kind !== '(') continue;
        for (const def of splitTop(inParens(text, m.index! + m[0].length - 1))) {
          const fk = def.match(new RegExp(String.raw`^(?:constraint\s+\S+\s+)?foreign\s+key\s*\(([^)]*)\)\s*references\s+${NAME}`, 'i'));
          if (fk) table.fks.push({ columns: cols(fk[1]), to: qualify(fk[2]) });
          const key = def.match(/^(?:constraint\s+\S+\s+)?(?:primary\s+key|unique)\s*\(([^)]*)\)/i);
          if (key) table.indexed.add(cols(key[1])[0]);
          if (/^(constraint|primary|unique|foreign|check|exclude|like)\b/i.test(def)) continue;
          const column = ident(def.split(/\s+/)[0]);
          const ref = def.match(new RegExp(String.raw`\sreferences\s+${NAME}`, 'i'));
          if (ref) table.fks.push({ columns: [column], to: qualify(ref[1]) });
          if (/\s(primary\s+key|unique)\b/i.test(def)) table.indexed.add(column);
        }
      } else if (rlsOn) {
        const t = tables.get(qualify(rlsOn));
        const what = rlsWhat.toLowerCase();
        if (t && (what === 'enable' || what === 'disable')) t.rls = what === 'enable';
      } else if (renFrom) {
        const t = tables.get(qualify(renFrom));
        if (!t) continue;
        tables.delete(t.name);
        // rename to keeps the schema
        t.name = `${t.name.split('.')[0]}.${ident(renTo).split('.').pop()}`;
        tables.set(t.name, t);
      } else if (moved) {
        const t = tables.get(qualify(moved));
        if (!t) continue;
        tables.delete(t.name);
        t.name = `${ident(schema)}.${t.name.split('.')[1]}`;
        tables.set(t.name, t);
      } else if (fkTable) {
        tables.get(qualify(fkTable))?.fks.push({ columns: cols(fkCols), to: qualify(fkTo) });
      } else if (dropped) {
        for (const name of dropped.replace(/\b(cascade|restrict)\b/gi, '').split(',')) tables.delete(qualify(name.trim()));
      } else if (keyTable) {
        tables.get(qualify(keyTable))?.indexed.add(cols(keyCols)[0]);
      } else if (idxTable) {
        const t = tables.get(qualify(idxTable));
        if (t) t.indexed.add(cols(inParens(text, m.index! + m[0].length - 1))[0]);
      }
    }
    if (dynamicRls) {
      for (const t of tables.values()) {
        if (t.file === file || sql.includes(`'${t.name.split('.')[1]}'`)) t.rls = true;
      }
    }
  }
  return tables;
}

function migrationsOf(ctx: Context): { file: string; sql: string }[] {
  // supabase/migrations/20240101_x.sql: the timestamp in front orders them
  return ctx.files
    .filter((f) => /(^|\/)supabase\/migrations\/[^/]+\.sql$/.test(f))
    .sort((a, b) => posix.basename(a).localeCompare(posix.basename(b)))
    .map((file) => ({ file, sql: readText(ctx, file) }));
}

const usesSupabase = (ctx: Context) => ctx.files.some((f) => /(^|\/)supabase\/(config\.toml|migrations\/)/.test(f));

// --- row level security ------------------------------------------------------------

// tables in these schemas are reachable through the API with the anon key
const EXPOSED = new Set(['public']);

export const supabaseRls: Check = {
  id: 'supabase-rls',
  level: 'project',
  category: 'security',
  async run(ctx) {
    const migrations = migrationsOf(ctx);
    if (!migrations.length) return { status: 'skip', summary: 'No Supabase migrations' };
    const tables = [...replay(migrations).values()].filter((t) => EXPOSED.has(t.name.split('.')[0]));
    const open = tables.filter((t) => !t.rls);
    if (!open.length) return { status: 'ok', summary: `Row level security on all ${plural(tables.length, 'public table')}` };
    const names = open.map((t) => t.name.replace(/^public\./, ''));
    return {
      status: 'error',
      summary: `${plural(open.length, 'public table')} without row level security`,
      issues: open.map((t) => ({ file: t.file, message: `${t.name}: anyone with the anon key can read and change it` })),
      advice: `Enable row level security on ${list(names, 4)} and add policies for who may read and write`,
      command: `alter table ${open[0].name} enable row level security;`,
      minutes: 15 * Math.min(open.length, 8),
      score: Math.max(0, 1 - open.length * 0.25),
    };
  },
};

// --- foreign keys without an index ---------------------------------------------------

export const supabaseFkIndexes: Check = {
  id: 'supabase-fk-indexes',
  level: 'project',
  category: 'performance',
  async run(ctx) {
    const migrations = migrationsOf(ctx);
    if (!migrations.length) return { status: 'skip', summary: 'No Supabase migrations' };
    const issues: Issue[] = [];
    // postgres indexes the referenced key, not the referencing column: joins and cascading deletes scan the table
    for (const t of replay(migrations).values()) {
      const seen = new Set<string>();
      for (const fk of t.fks) {
        const key = fk.columns.join(',');
        if (t.indexed.has(fk.columns[0]) || seen.has(key)) continue;
        seen.add(key);
        issues.push({ file: t.file, message: `${t.name}.${fk.columns.join(', ')} → ${fk.to}` });
      }
    }
    if (!issues.length) return { status: 'ok', summary: 'Every foreign key has an index' };
    const first = issues[0].message.split(' → ')[0];
    const [table, column] = [first.slice(0, first.lastIndexOf('.')), first.slice(first.lastIndexOf('.') + 1)];
    return {
      status: 'warn',
      summary: `${plural(issues.length, 'foreign key')} without an index`,
      issues,
      advice: `Index the foreign key columns, starting with ${first}: joins and deletes on the parent scan the whole table`,
      command: `create index on ${table} (${column.split(',')[0]});`,
      minutes: Math.min(60, 2 * issues.length),
      score: Math.max(0.4, 1 - issues.length * 0.02),
    };
  },
};

// --- service role key where the browser gets it -------------------------------------

// code that ends up in the browser bundle: the app's own folders, minus the server parts that can live there
const CLIENT_DIR = /(^|\/)(src|app|pages|components|hooks|lib|features|views)\//;
const SERVER_DIR =
  /(^|\/)(supabase|scripts|server|api|functions|edge|workers?|backend|e2e|deploy|tools|eval)\/|(^|\/)route\.[jt]s$|\.server\.[jt]sx?$/;
const SERVICE = /service_role|SERVICE_ROLE/;
const PUBLIC_ENV = /^(VITE|NEXT_PUBLIC|NUXT_PUBLIC|PUBLIC|EXPO_PUBLIC|REACT_APP)_\w*SERVICE_ROLE\w*\s*=/m;

function jwtRole(token: string): string | undefined {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).role;
  } catch {
    return undefined;
  }
}

export const supabaseKeys: Check = {
  id: 'supabase-service-key',
  level: 'project',
  category: 'security',
  async run(ctx) {
    if (!usesSupabase(ctx) && !('@supabase/supabase-js' in (ctx.pkg?.dependencies ?? {})))
      return { status: 'skip', summary: 'Not a Supabase project' };
    const issues: Issue[] = [];
    for (const f of ctx.files.filter((f) => /(^|\/)\.env(\.[\w-]+)?$/.test(f) && !/example|sample|template/.test(f))) {
      const m = readText(ctx, f).match(PUBLIC_ENV);
      if (m)
        issues.push({ file: f, message: `${m[0].replace(/\s*=$/, '')}: a public prefix puts the service role key in the browser bundle` });
    }
    for (const f of sourceFiles(ctx)) {
      if (TEST_RE.test(f)) continue;
      const text = readText(ctx, f);
      for (const token of text.match(/eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/g) ?? []) {
        if (jwtRole(token) === 'service_role') issues.push({ file: f, message: 'service role key written in the code' });
      }
      if (CLIENT_DIR.test(f) && !SERVER_DIR.test(f) && !/['"]use server['"]|server-only/.test(text) && SERVICE.test(text)) {
        const line = text.split('\n').findIndex((l) => SERVICE.test(l)) + 1;
        issues.push({ file: `${f}:${line}`, message: 'browser code refers to the service role key' });
      }
    }
    if (!issues.length) return { status: 'ok', summary: 'Service role key stays on the server' };
    return {
      status: 'error',
      summary: `Service role key exposed in ${plural(issues.length, 'place')}`,
      issues,
      advice: 'Keep the service role key in edge functions and server code only, and rotate it if it ever shipped to the browser',
      minutes: 30,
      score: 0,
    };
  },
};

// --- edge functions anyone can call --------------------------------------------------

// how a function proves the caller may call it, when the gateway doesn't check a JWT
const OWN_AUTH =
  /authorization|getUser|getClaims|verify|jwt|signature|hmac|secret|api[-_]?key|x-[\w-]*(key|token)|webhook|token|password|cron/i;

// the function's files and the local modules they import, a few levels deep
function withImports(ctx: Context, start: string[]): string[] {
  const known = new Set(ctx.files);
  const seen = new Set(start);
  let frontier = start;
  for (let depth = 0; depth < 3 && frontier.length; depth++) {
    const next: string[] = [];
    for (const f of frontier) {
      for (const m of readText(ctx, f).matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
        const target = posix.normalize(posix.join(posix.dirname(f), m[1]));
        const found = [target, `${target}.ts`, `${target}/index.ts`].find((t) => known.has(t));
        if (found && !seen.has(found)) {
          seen.add(found);
          next.push(found);
        }
      }
    }
    frontier = next;
  }
  return [...seen];
}

export function publicFunctions(configToml: string): string[] {
  const out: string[] = [];
  for (const m of configToml.matchAll(/^\[functions\.([\w-]+)\]([\s\S]*?)(?=^\[|(?![\s\S]))/gm)) {
    if (/^\s*verify_jwt\s*=\s*false/m.test(m[2])) out.push(m[1]);
  }
  return out;
}

export const supabaseFunctions: Check = {
  id: 'supabase-functions',
  heuristic: true,
  level: 'project',
  category: 'security',
  async run(ctx) {
    const configs = ctx.files.filter((f) => /(^|\/)supabase\/config\.toml$/.test(f));
    if (!configs.length) return { status: 'skip', summary: 'No Supabase config' };
    const issues: Issue[] = [];
    let open = 0;
    for (const config of configs) {
      const dir = posix.dirname(config);
      for (const name of publicFunctions(readText(ctx, config))) {
        const code = ctx.files.filter((f) => f.startsWith(`${dir}/functions/${name}/`) && /\.[cm]?[jt]sx?$/.test(f) && !TEST_RE.test(f));
        if (!code.length) continue;
        open++;
        // the check usually sits in _shared/auth.ts or the like
        if (withImports(ctx, code).some((f) => OWN_AUTH.test(readText(ctx, f)))) continue;
        issues.push({
          file: code.find((f) => /\/index\.[jt]sx?$/.test(f)) ?? code[0],
          message: `${name}: verify_jwt = false and no check of its own`,
        });
      }
    }
    if (!issues.length)
      return {
        status: 'ok',
        summary: open ? `${plural(open, 'public function')}, each checks the caller itself` : 'Edge functions require a JWT',
      };
    return {
      status: 'warn',
      summary: `${plural(issues.length, 'edge function')} anyone can call`,
      issues,
      advice: `Check the caller in ${list(
        issues.map((i) => i.message.split(':')[0]),
        3,
      )} (a secret header, a signature or auth.getUser), or turn verify_jwt back on`,
      minutes: 15 * issues.length,
      score: Math.max(0.3, 1 - issues.length * 0.2),
    };
  },
};
