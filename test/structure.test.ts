import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CONFIG_FILE } from '../src/config.js';
import { createContext } from '../src/context.js';
import { diagnose } from '../src/doctor.js';
import * as layout from '../src/structure/checks.js';
import { inferStructure } from '../src/structure/infer.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

const STRUCTURE = [layout.placement, layout.boundaries, layout.naming, layout.drift];
const check = async (root: string, id: string) => (await diagnose(root, { checks: STRUCTURE })).checks.find((c) => c.id === id)!;

const react = { name: 'app', dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^6.0.0', typescript: '^5.0.0' } };

describe('vite-react preset, no config', () => {
  const root = fixture(
    {
      'package.json': react,
      'src/main.tsx': "import { App } from './App';\nexport const root = <App />;\n",
      'src/App.tsx': "import Profile from './pages/Profile';\nexport function App() { return <Profile />; }\n",
      'src/pages/Profile.tsx':
        "import { Card } from './Profile/components/Card';\nexport function Avatar() { return <img />; }\nexport default function Profile() { return <div><Avatar /><Card /></div>; }\n",
      'src/pages/Profile/components/Card.tsx': 'export const Card = () => <div />;\n',
      'src/components/Button.tsx':
        "import Profile from '../pages/Profile';\nexport const Button = () => <button>{String(Profile)}</button>;\n",
      'src/hooks/useToggle.ts': 'export function useToggle() { return true; }\n',
      'src/utils/format.ts': 'export const format = (s: string) => s.trim();\n',
      'src/utils2/format.ts': 'export const format = (s: string) => s;\n',
    },
    { git: true },
  );

  it('flags a component exported from a page and one living in pages/', async () => {
    const c = await check(root, 'structure-placement');
    expect(c.status).toBe('warn');
    const messages = c.issues!.map((i) => `${i.file}: ${i.message}`);
    expect(messages).toContain('src/pages/Profile.tsx: exports Avatar besides the page → src/components/Avatar.tsx');
    expect(messages.some((m) => m.startsWith('src/pages/Profile/components/Card.tsx: component in pages/'))).toBe(true);
    expect(c.advice).toBe('Move Avatar (from src/pages/Profile.tsx) to src/components/Avatar.tsx');
  }, 60_000);

  it('flags ui importing pages', async () => {
    const c = await check(root, 'structure-boundaries');
    expect(c.issues).toEqual([{ file: 'src/components/Button.tsx', message: 'imports src/pages/Profile.tsx (ui → pages)' }]);
  }, 60_000);

  it('flags a copied folder', async () => {
    const c = await check(root, 'structure-drift');
    expect(c.issues).toEqual([{ file: 'src/utils2', message: 'looks like a copy of src/utils' }]);
  }, 60_000);
});

describe('explicit config', () => {
  it('checks naming, unknown folders and FSD slices', async () => {
    const root = fixture(
      {
        'package.json': react,
        [CONFIG_FILE]: {
          structure: {
            preset: 'fsd',
            rules: [{ files: 'src/shared/ui/**/*.tsx', naming: 'PascalCase' }],
          },
        },
        'src/app/index.tsx': "import { Login } from '../features/auth';\nexport const app = <Login />;\n",
        'src/features/auth/index.tsx': "import { cart } from '../cart';\nexport const Login = () => <form>{cart}</form>;\n",
        'src/features/cart/index.ts': "export const cart = 'cart';\n",
        'src/entities/user/index.ts': "import { cart } from '../../features/cart';\nexport const user = cart;\n",
        'src/shared/ui/button.tsx': 'export const Button = () => <button />;\n',
        'src/shared/lib/index.ts': 'export const noop = () => {};\n',
        'src/pages/home/index.tsx': 'export const Home = () => <main />;\n',
        'src/widgets/header/index.tsx': 'export const Header = () => <header />;\n',
        'src/legacy/old.ts': 'export const old = 1;\n',
      },
      { git: true },
    );
    const report = await diagnose(root, { checks: STRUCTURE });
    const byId = (id: string) => report.checks.find((c) => c.id === id)!;

    const imports = byId('structure-boundaries').issues!.map((i) => i.message);
    expect(imports).toContain('imports src/features/cart/index.ts (features/auth → features/cart)');
    expect(imports).toContain('imports src/features/cart/index.ts (entities → features)');
    expect(imports).toHaveLength(2);

    expect(byId('structure-naming').issues).toEqual([{ file: 'src/shared/ui/button.tsx', message: 'expected PascalCase' }]);
    expect(byId('structure-drift').issues).toEqual([{ file: 'src/legacy', message: 'is not part of any layer' }]);
  }, 60_000);
});

describe('init', () => {
  it('infers rules a consistent project already follows', async () => {
    const files: Record<string, string | object> = {
      'package.json': react,
      'src/main.tsx': "import { App } from './App';\nexport const root = <App />;\n",
      'src/App.tsx': "import Home from './pages/Home';\nexport function App() { return <Home />; }\n",
      'src/pages/Home.tsx':
        "import { Button } from '../components/Button';\nimport { useToggle } from '../hooks/useToggle';\nexport default function Home() { return <Button on={useToggle()} />; }\n",
      'src/hooks/useToggle.ts': "import { clamp } from '../utils/clamp';\nexport function useToggle() { return clamp(1) > 0; }\n",
      'src/utils/clamp.ts': 'export const clamp = (n: number) => Math.max(0, n);\n',
    };
    for (const name of ['Button', 'Card', 'Modal', 'Input', 'Badge', 'Avatar']) {
      files[`src/components/${name}.tsx`] = `export const ${name} = (_: { on?: boolean }) => <div />;\n`;
    }
    const root = fixture(files, { git: true });

    const { config, notes } = await inferStructure(await createContext(root));
    expect(config.rules).toContainEqual({ kind: 'component', in: ['ui'] });
    expect(config.rules).toContainEqual({ files: 'src/components/**/*.{tsx,jsx}', naming: 'PascalCase' });
    expect(config.rules?.some((r) => 'from' in r && r.from === 'ui' && r.deny.includes('pages'))).toBe(true);
    expect(notes[0]).toBe('stack looks like vite-react');

    writeFileSync(join(root, CONFIG_FILE), JSON.stringify({ structure: config }));
    const report = await diagnose(root, { checks: STRUCTURE });
    expect(report.checks.filter((c) => c.status === 'warn' || c.status === 'error')).toEqual([]);
  }, 60_000);
});

const nestPkg = { name: 'api', dependencies: { '@nestjs/core': '^11.0.0', '@nestjs/common': '^11.0.0' } };

describe('nest preset', () => {
  it('flags a service importing a controller and PascalCase file names', async () => {
    const root = fixture(
      {
        'package.json': nestPkg,
        'src/main.ts': "import { AppModule } from './app.module';\nexport const app = AppModule;\n",
        'src/app.module.ts':
          "import { UsersController } from './users/users.controller';\nexport class AppModule { c = UsersController; }\n",
        'src/users/users.controller.ts':
          "import { UsersService } from './UsersService';\nexport class UsersController { s = UsersService; }\n",
        'src/users/UsersService.ts':
          "import { UsersController } from './users.controller';\nexport class UsersService { c = UsersController; }\n",
        'src/users/dto/create-user.dto.ts': 'export class CreateUserDto { name = ""; }\n',
      },
      { git: true },
    );
    const naming = await check(root, 'structure-naming');
    expect(naming.issues?.map((i) => i.file)).toEqual(['src/users/UsersService.ts']);

    writeFileSync(
      join(root, 'src/users/users.service.ts'),
      "import { UsersController } from './users.controller';\nexport class UsersService { c = UsersController; }\n",
    );
    const bounds = await check(root, 'structure-boundaries');
    expect(bounds.issues).toEqual([
      { file: 'src/users/users.service.ts', message: 'imports src/users/users.controller.ts (services → controllers)' },
    ]);
  }, 60_000);
});

describe('monorepo', () => {
  it('uses a preset per workspace', async () => {
    const root = fixture(
      {
        'package.json': { name: 'mono', private: true, workspaces: ['apps/*'] },
        'apps/web/package.json': { name: 'web', dependencies: { next: '^15.0.0', react: '^19.0.0' } },
        'apps/web/app/page.tsx':
          "import { Hero } from '../components/Hero';\nexport function Banner() { return <b />; }\nexport default function Page() { return <Hero />; }\n",
        'apps/web/components/Hero.tsx': 'export const Hero = () => <h1 />;\n',
        'apps/api/package.json': nestPkg,
        'apps/api/src/main.ts': 'export const port = 3000;\n',
        'apps/api/src/users/users.service.ts':
          "import { UsersController } from './users.controller';\nexport class UsersService { c = UsersController; }\n",
        'apps/api/src/users/users.controller.ts': 'export class UsersController {}\n',
      },
      { git: true },
    );
    const ctx = await createContext(root);
    const { structure } = await import('../src/structure/model.js');
    expect(structure(ctx)?.preset).toBe('api: nest, web: nextjs-app');

    const placement = await check(root, 'structure-placement');
    expect(placement.issues?.map((i) => i.file)).toEqual(['apps/web/app/page.tsx']);
    const bounds = await check(root, 'structure-boundaries');
    expect(bounds.issues?.[0].message).toBe('imports apps/api/src/users/users.controller.ts (api/services → api/controllers)');
  }, 60_000);
});
