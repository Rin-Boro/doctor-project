import ts from 'typescript';
import { readText, type Context } from '../context.js';
import type { Check, Issue } from '../types.js';
import { plural } from '../util.js';
import { appFiles, at, parse, walk } from './code.js';

export interface PrismaModel {
  name: string;
  scalars: Set<string>;
  relations: Set<string>;
  // every index, unique and primary key, columns in order
  indexes: string[][];
}

const columns = (text: string) =>
  text
    .split(',')
    .map((c) => c.trim().replace(/\(.*$/, ''))
    .filter(Boolean);

export function parseSchema(text: string): PrismaModel[] {
  const clean = text.replace(/\/\/.*$/gm, '');
  const provider = clean.match(/datasource\s+\w+\s*\{[^}]*provider\s*=\s*"(\w+)"/)?.[1];
  const relationMode = clean.match(/relationMode\s*=\s*"(\w+)"/)?.[1];
  // mysql creates an index for every foreign key, unless prisma emulates relations
  const fkIndexed = provider === 'mysql' && relationMode !== 'prisma';

  const blocks = [...clean.matchAll(/^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm)];
  const names = new Set(blocks.map((b) => b[1]));
  return blocks.map(([, name, body]) => {
    const model: PrismaModel = { name, scalars: new Set(), relations: new Set(), indexes: [] };
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const block = line.match(/^@@(index|unique|id)\(.*?\[([^\]]*)\]/);
      if (block) {
        model.indexes.push(columns(block[2]));
        continue;
      }
      const field = line.match(/^(\w+)\s+(\w+)(\[\])?\??\s*(.*)$/);
      if (!field) continue;
      const [, fname, type, , rest] = field;
      if (names.has(type)) {
        model.relations.add(fname);
        const fk = rest.match(/@relation\([^)]*fields:\s*\[([^\]]*)\]/);
        if (fk && fkIndexed) model.indexes.push(columns(fk[1]));
        continue;
      }
      model.scalars.add(fname);
      if (/@id\b|@unique\b/.test(rest)) model.indexes.push([fname]);
    }
    return model;
  });
}

const LIST = /^(findMany|findFirst|findFirstOrThrow|count|aggregate|groupBy|updateMany|deleteMany)$/;
const accessor = (name: string) => name[0].toLowerCase() + name.slice(1);

function keys(obj: ts.Expression | undefined): string[] {
  if (!obj) return [];
  if (ts.isArrayLiteralExpression(obj)) return obj.elements.flatMap((e) => keys(e));
  if (!ts.isObjectLiteralExpression(obj)) return [];
  return obj.properties.flatMap((p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? [p.name.text] : []));
}

const prop = (obj: ts.ObjectLiteralExpression, name: string) =>
  obj.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === name)?.initializer;

export const prismaIndexes: Check = {
  id: 'prisma-indexes',
  heuristic: true,
  level: 'project',
  category: 'performance',
  async run(ctx: Context) {
    const schemas = ctx.files.filter((f) => f.endsWith('.prisma'));
    if (!schemas.length) return { status: 'skip', summary: 'No Prisma schema' };
    const models = new Map<string, PrismaModel>();
    for (const m of parseSchema(schemas.map((f) => readText(ctx, f)).join('\n'))) models.set(accessor(m.name), m);
    if (!models.size) return { status: 'skip', summary: 'No Prisma models' };

    const missing = new Map<string, { model: string; field: string; how: string; places: string[] }>();
    let queries = 0;
    for (const f of appFiles(ctx)) {
      const text = readText(ctx, f);
      if (!/\.(findMany|findFirst|count|aggregate|groupBy|updateMany|deleteMany)\(/.test(text)) continue;
      const sf = parse(ctx, f);
      if (!sf) continue;
      walk(sf, (n) => {
        if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return;
        const method = n.expression.name.text;
        const target = n.expression.expression;
        if (!LIST.test(method) || !ts.isPropertyAccessExpression(target)) return;
        const model = models.get(target.name.text);
        const arg = n.arguments[0];
        if (!model) return;
        queries++;
        if (!arg || !ts.isObjectLiteralExpression(arg)) return;
        const where = keys(prop(arg, 'where')).filter((k) => model.scalars.has(k));
        const order = keys(prop(arg, 'orderBy')).filter((k) => model.scalars.has(k));
        // one where field leading an index is enough for the database to narrow it down
        const leads = (k: string) => model.indexes.some((ix) => ix[0] === k);
        let field: string | undefined;
        let how = '';
        if (where.length) {
          if (!where.some(leads)) [field, how] = [where[0], 'filtered by'];
        } else if (order.length && !leads(order[0]) && method === 'findMany') [field, how] = [order[0], 'sorted by'];
        if (!field) return;
        const key = `${model.name}.${field}`;
        const entry = missing.get(key) ?? { model: model.name, field, how, places: [] };
        entry.places.push(at(sf, n));
        missing.set(key, entry);
      });
    }
    if (!queries) return { status: 'skip', summary: 'No Prisma list queries' };
    if (!missing.size) return { status: 'ok', summary: 'Filtered and sorted fields have indexes' };
    const entries = [...missing.values()].sort((a, b) => b.places.length - a.places.length);
    const issues: Issue[] = entries.map((e) => ({
      file: e.places[0],
      message: `${e.model} ${e.how} ${e.field}${e.places.length > 1 ? ` in ${e.places.length} places` : ''} with no index on it: add @@index([${e.field}]) to model ${e.model}`,
    }));
    return {
      status: 'warn',
      summary: `${plural(entries.length, 'field')} queried without an index`,
      issues,
      advice: `Add @@index([${entries[0].field}]) to model ${entries[0].model} and run a migration; each query on it reads the whole table now`,
      command: 'npx prisma migrate dev --name add-indexes',
      minutes: 5 + 3 * Math.min(entries.length, 8),
      score: Math.max(0.4, 1 - entries.length * 0.1),
    };
  },
};
