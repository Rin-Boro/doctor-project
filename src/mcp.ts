import { existsSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createContext } from './context.js';
import { diff } from './diff.js';
import { diagnose, type Report } from './doctor.js';
import { notUndoable } from './fix/command.js';
import { planFixes } from './fix/fixers.js';
import { ago, bunch, scanMachine } from './machine/scan.js';
import { servers } from './machine/servers.js';
import { stopApps } from './machine/stop.js';
import { structure } from './structure/model.js';
import { bytes } from './util.js';

// everything here goes back to a model: short, plain JSON, no colors
function reply(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

function refuse(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

const MAX_ISSUES = 30;

function compact(report: Report) {
  return {
    score: report.score,
    levels: report.levels,
    stack: report.stack,
    notes: report.notes,
    problems: report.checks
      .filter((c) => c.status === 'warn' || c.status === 'error')
      .map((c) => ({
        check: c.id,
        status: c.status,
        summary: c.summary,
        // found by code patterns: read the code before changing it
        ...(c.heuristic && { confidence: 'heuristic' }),
        issues: c.issues?.slice(0, MAX_ISSUES),
        more: c.issues && c.issues.length > MAX_ISSUES ? c.issues.length - MAX_ISSUES : undefined,
      })),
    recommendations: report.recommendations.map(({ text, command, gain, heuristic }) => ({
      text,
      command,
      gain,
      ...(heuristic && { confidence: 'heuristic' }),
    })),
  };
}

const dirArg = z.string().optional().describe('Project folder, absolute path. Defaults to the folder the server was started in');

function rootOf(dir?: string): string {
  const root = resolve(dir ?? process.cwd());
  if (!existsSync(root)) throw new Error(`No such directory: ${root}`);
  return root;
}

// errors become tool errors the model can read, not a crashed server
function safe<A>(fn: (args: A) => Promise<ReturnType<typeof reply>>) {
  return async (args: A) => {
    try {
      return await fn(args);
    } catch (err) {
      return refuse((err as Error).message);
    }
  };
}

export function createServer(version: string): McpServer {
  const server = new McpServer({ name: 'doctor-project', version });

  server.registerTool(
    'check',
    {
      title: 'Project health check',
      description:
        'Health score of a JS/TS project with every problem found (unused and circular dependencies, types, tests, secrets, structure rules, bundle size) and fix commands. Run it after finishing a task.',
      inputSchema: {
        dir: dirArg,
        full: z.boolean().optional().describe('Also run slow checks (outdated dependencies hit the npm registry). Default false'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    safe(async ({ dir, full }) => reply(compact(await diagnose(rootOf(dir), { quick: !full, machine: false })))),
  );

  server.registerTool(
    'diff',
    {
      title: 'Compare health with a branch',
      description:
        'What the current changes made better or worse compared with a branch or commit: score change, new issues, fixed issues.',
      inputSchema: { dir: dirArg, base: z.string().optional().describe('Branch or commit, default origin/main or main') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    safe(async ({ dir, base }) => {
      const d = await diff(rootOf(dir), { base, quick: true });
      return reply({
        base: d.base,
        score: { before: d.before.score, after: d.after.score, change: d.delta },
        worse: d.worse.map((c) => ({ check: c.id, now: c.after.summary, was: c.before.summary })),
        better: d.better.map((c) => ({ check: c.id, now: c.after.summary, was: c.before.summary })),
        newIssues: d.added.slice(0, MAX_ISSUES),
        fixedIssues: d.fixed.length,
      });
    }),
  );

  server.registerTool(
    'structure',
    {
      title: 'Project structure rules',
      description:
        "The project's folder rules: which layer is where, where components and hooks belong, which layers may not import which. Pass kind and name to get the path for a new file. Call it before creating a component or hook.",
      inputSchema: {
        dir: dirArg,
        kind: z.enum(['component', 'hook']).optional().describe('What you are about to create'),
        name: z.string().optional().describe('Its name, like UserCard or useCart'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    safe(async ({ dir, kind, name }) => {
      const ctx = await createContext(rootOf(dir), { quick: true });
      const s = structure(ctx);
      if (!s)
        return reply({
          rules: null,
          note: 'No structure rules for this project. `npx doctor-project init` infers them from the current layout.',
        });
      const layers = Object.fromEntries(s.layers.map((l) => [l, s.baseOf(l)]));
      const placement = s.rules.flatMap((r) => ('kind' in r ? [{ kind: r.kind, in: r.in.map((l) => s.baseOf(l)) }] : []));
      const imports = s.rules.flatMap((r) =>
        'from' in r
          ? [`${r.from} must not import ${r.deny.join(', ')}`]
          : 'slices' in r
            ? [`${r.slices}/* slices must not import each other`]
            : [],
      );
      const naming = s.rules.flatMap((r) => ('naming' in r ? [`${r.files}: ${r.naming}`] : []));
      let path: string | undefined;
      if (kind && name) {
        const rule = placement.find((p) => p.kind === kind);
        const ext = ctx.typescript ? (kind === 'component' ? '.tsx' : '.ts') : kind === 'component' ? '.jsx' : '.js';
        if (rule) path = `${rule.in[0]}/${basename(name, extname(name))}${ext}`;
      }
      return reply({ preset: s.preset, fromConfig: s.explicit, layers, placement, imports, naming, path });
    }),
  );

  server.registerTool(
    'machine',
    {
      title: 'Node processes and servers',
      description:
        'Node processes on this computer that look abandoned (parent gone, started twice, running for days): dev servers, watchers, test runners left behind, with pid, memory and ports. Also every dev server and database listening on a port and what holds it. Check it when a port is taken or after starting servers.',
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    safe(async () => {
      const { apps, snapshot } = await scanMachine();
      return reply({
        running: apps.length,
        memory: bytes(apps.reduce((s, a) => s + a.rss, 0)),
        processes: bunch(apps).map((b) => ({
          pids: b.apps.map((a) => a.pid),
          what: b.first.label,
          project: b.first.project,
          age: ago(snapshot.taken - b.started),
          memory: bytes(b.rss),
          ports: b.first.ports,
          abandoned: b.first.reasons.length ? b.first.reasons : undefined,
          protected: b.first.protected || undefined,
        })),
        servers: servers(snapshot, apps)
          .filter((x) => x.kind === 'dev')
          .map((x) => ({ port: x.port, what: x.label, pid: x.pid, process: x.process, network: x.exposed || undefined })),
      });
    }),
  );

  server.registerTool(
    'stop_processes',
    {
      title: 'Stop node processes',
      description:
        'Stops node processes found by the machine tool, with everything they started. Only takes pids the machine tool listed and never agents or process managers. Ask the user before stopping anything they did not start through you.',
      inputSchema: { pids: z.array(z.number().int()).min(1).describe('pids from the machine tool') },
      annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: false },
    },
    safe(async ({ pids }) => {
      const { apps } = await scanMachine();
      const byPid = new Map(apps.map((a) => [a.pid, a]));
      const unknown = pids.filter((pid) => !byPid.has(pid));
      const results = await stopApps(pids.flatMap((pid) => byPid.get(pid) ?? []));
      return reply({
        stopped: results.filter((r) => r.ok).map((r) => r.app.pid),
        failed: results.filter((r) => !r.ok).map((r) => ({ pid: r.app.pid, why: r.error })),
        // a pid that isn't a node process (or isn't one anymore) is never touched
        ignored: unknown.length ? unknown : undefined,
      });
    }),
  );

  server.registerTool(
    'fix',
    {
      title: 'Plan or apply safe fixes',
      description:
        'Lists fixes doctor-project can make on its own (.gitignore, untracked .env, .nvmrc, .env.example, unused dependencies, moving misplaced files with their imports). With apply: true it applies the safe ones, or the ones picked by index. Applying needs a clean git tree.',
      inputSchema: {
        dir: dirArg,
        apply: z.boolean().optional().describe('Apply instead of only listing. Default false'),
        only: z.array(z.number().int()).optional().describe('Indexes from the list to apply, instead of all safe ones'),
      },
      annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: true },
    },
    safe(async ({ dir, apply, only }) => {
      const root = rootOf(dir);
      const fixes = await planFixes(await createContext(root, { quick: true }));
      const list = fixes.map((f, index) => ({ index, title: f.title, preview: f.preview, safe: f.safe }));
      if (!apply) return reply({ fixes: list });
      const blocker = await notUndoable(root);
      if (blocker) return refuse(blocker);
      const chosen = only ? fixes.filter((_, i) => only.includes(i)) : fixes.filter((f) => f.safe);
      const done: string[] = [];
      const failed: { title: string; why: string }[] = [];
      for (const f of chosen) {
        try {
          await f.apply();
          done.push(f.title);
        } catch (err) {
          failed.push({ title: f.title, why: (err as Error).message });
        }
      }
      const after = await diagnose(root, { quick: true, machine: false });
      return reply({
        applied: done,
        failed: failed.length ? failed : undefined,
        score: after.score,
        review: 'git status and git diff show every change',
      });
    }),
  );

  return server;
}

export async function serve(version: string) {
  await createServer(version).connect(new StdioServerTransport());
}
