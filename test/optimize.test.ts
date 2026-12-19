import { afterAll, describe, expect, it } from 'vitest';
import * as optimize from '../src/checks/optimize.js';
import { diagnose } from '../src/doctor.js';
import type { Check } from '../src/types.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const run = async (files: Record<string, string | object>, c: Check, deps: Record<string, string> = { next: '15.2.0', react: '19.0.0' }) =>
  (await diagnose(fixture({ 'package.json': { name: 'app', dependencies: deps }, ...files }), { checks: [c], machine: false })).checks[0];

describe('optimization', () => {
  it('flags heavy libraries loaded up front, but not ones already behind dynamic()', async () => {
    const c = await run(
      {
        'src/components/Chart.tsx': `'use client';\nimport { LineChart } from 'recharts';\nimport { Line } from 'recharts';\nexport const Chart = () => <LineChart />;`,
        'src/components/Editor.tsx': `'use client';\nimport Monaco from '@monaco-editor/react';\nexport default () => <Monaco />;`,
        'src/components/Page.tsx': `import dynamic from 'next/dynamic';\nimport * as Icons from 'lucide-react';\nconst Editor = dynamic(() => import('./Editor'));\nexport const P = () => <Icons.Home />;`,
      },
      optimize.heavyClientImports,
    );
    expect(c.issues!.map((i) => i.message.split(':')[0])).toEqual([
      'recharts (charts) is in the bundle of 1 file',
      'import * from lucide-react pulls in every icon',
    ]);
  });

  it('flags big barrel files many modules import through', async () => {
    const reexports = Array.from({ length: 22 }, (_, i) => `export * from './C${i}';`).join('\n');
    const users = Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`src/pages/P${i}.tsx`, `import { C1 } from '../components';`]));
    const c = await run({ 'src/components/index.ts': reexports, ...users }, optimize.barrels);
    expect(c.status).toBe('warn');
    expect(c.issues![0].message).toBe(
      're-exports 22 modules, imported in 3 files: each import loads all of them in dev and can defeat tree-shaking',
    );
  });

  it('flags uncached server fetches on Next 15', async () => {
    const c = await run(
      {
        'app/page.tsx': `export default async function P() {
  const a = await fetch('https://api.example.com/a');
  const b = await fetch('https://api.example.com/b', { next: { revalidate: 60 } });
  const c = await fetch('https://api.example.com/c', { method: 'POST', body: '1' });
  return null;
}`,
      },
      optimize.nextFetchCache,
    );
    expect(c.issues!.map((i) => i.file)).toEqual(['app/page.tsx:2']);
    expect((await run({ 'app/page.tsx': "fetch('x')" }, optimize.nextFetchCache, { next: '14.2.0' })).status).toBe('skip');
  });

  it('flags inline context values and new props for memo components', async () => {
    const c = await run(
      {
        'src/Row.tsx': `import { memo } from 'react';\nexport const Row = memo(function Row(p: any) { return null });`,
        'src/List.tsx': `import { Row } from './Row';
export function List({ user, items }: any) {
  return <Ctx.Provider value={{ user }}>
    {items.map((i: any) => <Row key={i.id} item={i} onPick={() => pick(i)} />)}
    <Row item={items[0]} />
  </Ctx.Provider>;
}`,
      },
      optimize.memoBreakers,
    );
    expect(c.issues!.map((i) => i.file)).toEqual(['src/List.tsx:3', 'src/List.tsx:4']);
  });

  it('flags field resolvers that query per parent unless DataLoader is there', async () => {
    const files = {
      'src/resolvers.ts': `export const resolvers = {
  Query: { players: () => db.player.findMany() },
  Player: { guild: (p: any) => db.guild.findUnique({ where: { id: p.guildId } }), name: (p: any) => p.name },
};`,
      'src/PlayerResolver.ts': `@Resolver(() => Player)
export class PlayerResolver {
  @FieldResolver() async items(@Root() p: Player) { return ItemModel.find({ owner: p.id }); }
}`,
    };
    const c = await run(files, optimize.graphqlNPlusOne, { '@apollo/server': '4.0.0' });
    expect(c.issues!.map((i) => i.message.split(' runs')[0]).sort()).toEqual(['Player.guild', 'items']);
    expect((await run(files, optimize.graphqlNPlusOne, { '@apollo/server': '4.0.0', dataloader: '2.0.0' })).status).toBe('ok');
  });
});
