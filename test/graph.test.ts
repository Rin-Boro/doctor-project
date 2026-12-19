import { rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { buildGraph } from '../src/graph.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

describe('import graph', () => {
  it('resolves per-app aliases, skips type-only imports, reads big files and finds cycles', async () => {
    const root = fixture({
      'package.json': { name: 'mono', private: true },
      'apps/web/tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
      'apps/web/tsconfig.app.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } } }',
      'apps/web/src/a.ts': "import { b } from '@/b';\nimport type { T } from './types';\nexport const a = () => b;\n",
      'apps/web/src/b.ts': "import { a } from './a';\nexport const b = 1;\nexport const c = a;\n",
      'apps/web/src/types.ts': "import { a } from './a';\nexport type T = typeof a;\n",
      'scripts/big.mjs': `import { x } from './lib/x.mjs';\n${'// filler line to push the file past the read limit\n'.repeat(40_000)}`,
      'scripts/lib/x.mjs': 'export const x = 1;\n',
      'scripts/lib/x.d.mts': 'export declare const x: number;\n',
    });
    const g = buildGraph(await createContext(root));
    expect(g.edges['apps/web/src/a.ts']).toEqual(['apps/web/src/b.ts']);
    expect(g.edges['scripts/big.mjs']).toEqual(['scripts/lib/x.mjs']);
    expect(g.cycles).toEqual([['apps/web/src/a.ts', 'apps/web/src/b.ts']]);
  });

  // a project opened through a link: /var is one on a mac, and resolution answers with /private/var
  it('finds cycles in a folder reached through a link', async () => {
    const root = fixture({
      'package.json': { name: 'a' },
      'src/a.ts': "import { b } from './b';\nexport const a = b;\n",
      'src/b.ts': "import { a } from './a';\nexport const b = 1;\nexport const c = () => a;\n",
    });
    const link = join(dirname(root), `link-${process.pid}-${Date.now()}`);
    symlinkSync(root, link, 'junction');
    try {
      const g = buildGraph(await createContext(link));
      expect(g.cycles).toEqual([['src/a.ts', 'src/b.ts']]);
    } finally {
      // only the link goes, never what it points to
      if (process.platform === 'win32') rmdirSync(link);
      else unlinkSync(link);
    }
  });
});
