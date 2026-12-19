import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from '../src/mcp.js';
import { cleanup, fixture } from './helpers.js';

const client = new Client({ name: 'test', version: '0' });

beforeAll(async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer('0.0.0').connect(a);
  await client.connect(b);
});

afterAll(async () => {
  await client.close();
  cleanup();
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { error: res.isError, text: res.content[0].text, data: res.isError ? null : JSON.parse(res.content[0].text) };
}

const app = () =>
  fixture(
    {
      'package.json': { name: 'app', dependencies: { react: '19', moment: '2' } },
      '.gitignore': 'node_modules\n',
      'src/main.tsx': "import { Card } from './components/Card';\nexport const main = Card;\n",
      'src/components/Card.tsx': 'export function Card() { return <div />; }\n',
      'src/pages/Home.tsx': "import { Card } from '../components/Card';\nexport default function Home() { return <Card />; }\n",
      'src/hooks/useCart.ts': 'export function useCart() { return 1; }\n',
    },
    { git: true, installed: true },
  );

describe('mcp', () => {
  it('lists its tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['check', 'diff', 'fix', 'machine', 'stop_processes', 'structure']);
    expect(tools.find((t) => t.name === 'stop_processes')?.annotations?.destructiveHint).toBe(true);
  });

  it('checks a project', async () => {
    const { data } = await call('check', { dir: app() });
    expect(data.score).toBeGreaterThan(0);
    expect(data.problems.find((p: { check: string }) => p.check === 'deps-unused').summary).toBe('2 unused dependencies');
  }, 60_000);

  it('tells where a new component goes', async () => {
    const { data } = await call('structure', { dir: app(), kind: 'component', name: 'UserCard' });
    expect(data.preset).toBe('vite-react');
    expect(data.path).toBe('src/components/UserCard.tsx');
    expect(data.imports).toContain('ui must not import pages');
  });

  it('plans fixes without applying them', async () => {
    const { data } = await call('fix', { dir: app() });
    expect(data.fixes.map((f: { title: string }) => f.title)).toContain('Remove 2 unused dependencies');
  }, 60_000);

  it('only stops node processes it found itself', async () => {
    const { data } = await call('stop_processes', { pids: [999_999_9] });
    expect(data).toEqual({ stopped: [], failed: [], ignored: [9_999_999] });
    // a process snapshot on a busy Windows machine takes seconds
  }, 30_000);

  it('turns failures into tool errors', async () => {
    const res = await call('check', { dir: '/definitely/not/here' });
    expect(res.error).toBe(true);
    expect(res.text).toMatch(/^No such directory/);
  });
});
