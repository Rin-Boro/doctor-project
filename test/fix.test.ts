import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { planFixes } from '../src/fix/fixers.js';
import { Mover } from '../src/fix/move.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8');

describe('moving files', () => {
  it('moves a file and rewrites every import that points at it', async () => {
    const root = fixture(
      {
        'package.json': { name: 'app' },
        'tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } } }',
        'src/pages/Card.tsx':
          "import { fmt } from './helpers';\nimport { api } from '@/lib/api';\nexport function Card() { return <div>{fmt(api)}</div>; }\n",
        'src/pages/helpers.ts': 'export const fmt = (x: unknown) => String(x);\n',
        'src/lib/api.ts': "export const api = 'x';\n",
        'src/pages/Home.tsx': "import { Card } from './Card';\nexport default function Home() { return <Card />; }\n",
        'src/app.tsx': "import { Card } from '@/pages/Card';\nexport const App = () => <Card />;\n",
        'src/node.ts': "export { Card } from './pages/Card.js';\n",
        'test/card.test.tsx':
          "import { vi } from 'vitest';\nvi.mock('../src/pages/Card');\nconst lazy = () => import('../src/pages/Card');\n",
      },
      { git: true },
    );
    const ctx = await createContext(root);
    const mover = new Mover(ctx);
    expect(mover.affected('src/pages/Card.tsx').sort()).toEqual(['src/app.tsx', 'src/node.ts', 'src/pages/Home.tsx', 'test/card.test.tsx']);

    await mover.move('src/pages/Card.tsx', 'src/components/Card.tsx');
    expect(existsSync(join(root, 'src/pages/Card.tsx'))).toBe(false);
    expect(read(root, 'src/components/Card.tsx')).toContain("from '../pages/helpers'");
    expect(read(root, 'src/components/Card.tsx')).toContain("from '@/lib/api'");
    expect(read(root, 'src/pages/Home.tsx')).toContain("from '../components/Card'");
    expect(read(root, 'src/app.tsx')).toContain("from '@/components/Card'");
    expect(read(root, 'src/node.ts')).toContain("from './components/Card.js'");
    expect(read(root, 'test/card.test.tsx')).toContain("vi.mock('../src/components/Card')");
    expect(read(root, 'test/card.test.tsx')).toContain("import('../src/components/Card')");
    // git sees a rename, not a delete and a new file
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })).toMatch(
      /^R. src\/pages\/Card\.tsx -> src\/components\/Card\.tsx/m,
    );
  });
});

describe('fixes', () => {
  it('plans the safe fixes and applies them', async () => {
    const root = fixture(
      {
        'package.json': { name: 'app', dependencies: { moment: '^2.30.0' } },
        '.gitignore': 'node_modules\n',
        '.env': 'DATABASE_URL=postgres://localhost/db\n',
        'src/index.ts': 'console.log(process.env.DATABASE_URL, process.env.API_KEY);\n',
      },
      { git: true, installed: true, force: ['.env'] },
    );
    const fixes = await planFixes(await createContext(root));
    const titles = fixes.map((f) => f.title);
    expect(titles).toEqual([
      'Add .env to .gitignore',
      'Stop tracking .env',
      expect.stringMatching(/^Pin Node \d+ in \.nvmrc$/),
      'Create .env.example with 2 variables',
      'Remove 1 unused dependency',
    ]);
    expect(fixes.find((f) => f.id === 'deps-unused')?.preview).toEqual(['$ npm uninstall moment']);

    for (const f of fixes.filter((f) => f.id !== 'deps-unused')) await f.apply();
    expect(read(root, '.gitignore')).toBe('node_modules\n.env\n.env.*\n!.env.example\n');
    expect(read(root, '.env.example')).toBe('API_KEY=\nDATABASE_URL=\n');
    expect(read(root, '.nvmrc')).toBe(`${process.versions.node.split('.')[0]}\n`);
    expect(existsSync(join(root, '.env'))).toBe(true);
    expect(execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })).not.toContain('.env\n');

    const again = await planFixes(await createContext(root));
    expect(again.map((f) => f.id)).toEqual(['deps-unused']);
  }, 60_000);
});
