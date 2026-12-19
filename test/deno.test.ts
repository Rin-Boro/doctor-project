import { afterAll, describe, expect, it } from 'vitest';
import { envExample } from '../src/checks/hygiene.js';
import { createContext } from '../src/context.js';
import { ciRunsDenoTest, denoTests, importMapTargets } from '../src/deno.js';
import { ci } from '../src/repo/checks.js';
import { cleanup, fixture } from './helpers.js';

afterAll(cleanup);

describe('deno', () => {
  it('finds Deno tests by name and by Deno.test', async () => {
    const ctx = await createContext(
      fixture({
        'package.json': { name: 'a' },
        'supabase/functions/_shared/a_test.ts': 'Deno.test("a", () => {});\n',
        'tests/b.test.ts': 'import { x } from "../supabase/functions/_shared/b.ts";\nDeno.test("b", () => x());\n',
        'src/c.test.ts': 'import { it } from "vitest";\nit("c", () => fixture(\'Deno.test("x", f)\'));\n',
      }),
    );
    expect(denoTests(ctx).sort()).toEqual(['supabase/functions/_shared/a_test.ts', 'tests/b.test.ts']);
  });

  it('reads import maps, deno.json pointing at one included', async () => {
    const ctx = await createContext(
      fixture({
        'package.json': { name: 'a' },
        'eval/import_map.json': '{ "imports": { "https://deno.land/std/http/server.ts": "./serveShim.ts", "@lib/": "./lib/" } }',
        'eval/serveShim.ts': 'export const serve = () => {};\n',
        'fn/deno.jsonc': '{\n  // local overrides\n  "importMap": "./map.json"\n}\n',
        'fn/map.json': '{ "imports": { "db": "./db.ts" } }',
        'fn/db.ts': 'export const db = 1;\n',
      }),
    );
    expect(importMapTargets(ctx).sort()).toEqual(['eval/serveShim.ts', 'fn/db.ts']);
  });

  it('follows CI into scripts and the files they run', async () => {
    const files = {
      'package.json': { name: 'a', scripts: { 'check:edge': 'node scripts/check-edge.mjs' } },
      'supabase/functions/_shared/a_test.ts': 'Deno.test("a", () => {});\n',
      'scripts/check-edge.mjs': 'spawnSync("deno", ["test", "--quiet", "supabase/functions"]);\n',
    };
    const through = await createContext(
      fixture({ ...files, '.github/workflows/ci.yml': 'jobs:\n  t:\n    steps:\n      - run: yarn check:edge\n' }),
    );
    expect(ciRunsDenoTest(through)).toBe(true);

    const never = await createContext(
      fixture({ ...files, '.github/workflows/ci.yml': 'jobs:\n  t:\n    steps:\n      - run: yarn build\n' }, { git: true }),
    );
    expect(ciRunsDenoTest(never)).toBe(false);
    const outcome = await ci.run(never);
    expect(outcome).toMatchObject({ status: 'warn', summary: "CI doesn't run the 1 Deno test" });
  });

  it('checks the variables edge functions read against their own example', async () => {
    const root = fixture({
      'package.json': { name: 'a' },
      'supabase/.env.example': 'RESEND_API_KEY=\n',
      'supabase/functions/send/index.ts': [
        'const url = Deno.env.get("SUPABASE_URL")!;',
        'const key = Deno.env.get("RESEND_API_KEY");',
        'const hook = Deno.env.get("SLACK_HOOK");',
        'const name = Deno.env.get("FIRM_NAME")?.trim() || "Firm";',
        'const verify = Deno.env.get("VERIFY_JWT");',
      ].join('\n'),
      'supabase/docker-compose.yml': 'services:\n  functions:\n    environment:\n      VERIFY_JWT: "false"\n',
    });
    const r = await envExample.run(await createContext(root));
    expect(r.issues?.map((i) => i.message)).toEqual(['SLACK_HOOK is read in code but missing from supabase/.env.example']);
  });
});
