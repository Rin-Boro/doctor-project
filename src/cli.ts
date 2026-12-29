#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import cac from 'cac';
import pc from 'picocolors';
import { BASELINE_FILE, compare, readBaseline, writeBaseline } from './baseline.js';
import { CONFIG_FILE } from './config.js';
import { detectLang, setLang } from './i18n.js';
import { createContext } from './context.js';
import { diff } from './diff.js';
import { diagnose } from './doctor.js';
import { readHistory, saveHistory, trendOf } from './history.js';
import { fixCommand } from './fix/command.js';
import { machineCommand } from './machine/command.js';
import { serve } from './mcp.js';
import { renderDiffHtml, renderHtml, renderWorkspaceHtml } from './reporters/html.js';
import { badge, renderDiffMarkdown, renderMarkdown } from './reporters/markdown.js';
import { renderDiff, renderTerminal, renderTimings, renderWorkspace } from './reporters/terminal.js';
import * as layout from './structure/checks.js';
import { inferStructure } from './structure/infer.js';
import { checkWorkspace, isWorkspace } from './workspace.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const cli = cac('doctor-project');
// before any command runs: every reporter reads it
const langAt = process.argv.findIndex((a) => a === '--lang' || a.startsWith('--lang='));
setLang(detectLang(langAt < 0 ? undefined : (process.argv[langAt].split('=')[1] ?? process.argv[langAt + 1])));
cli.option('--lang <lang>', 'Report language: en or ru (by default the system language)');

cli
  .command('[dir]', 'Check project health; a folder of projects gets a summary of all of them')
  .option('--json', 'Print the report as JSON')
  .option('--md', 'Print the report as markdown (for PR comments and job summaries)')
  .option('--save', 'Add the result to .doctor-project/history.json and show the trend')
  .option('--badge <file>', 'Write a shields.io endpoint JSON with the score')
  .option('--html <file>', 'Write the report as a single HTML page')
  .option('--quick', 'Skip slow checks: registry lookups, deprecated APIs, git history')
  .option('-v, --verbose', 'Show every issue found')
  .option('--timings', 'Show how long each check took')
  .option('--all', 'Show all recommendations')
  .option('--min-score <n>', 'Exit with code 1 if the score is lower')
  .option('--fail-on-new', `Exit with code 1 if there are problems not in ${BASELINE_FILE}`)
  .option('--measure', 'Run build, tests and the dev server: time, peak memory, and whether they work')
  .option('--no-machine', 'Leave out node processes running on this computer (off in CI anyway)')
  .action(async (dir: string | undefined, opts) => {
    const root = resolve(dir ?? '.');
    if (!existsSync(root)) {
      console.error(`No such directory: ${root}`);
      process.exit(2);
    }
    if (isWorkspace(root)) {
      await workspaceCommand(root, opts);
      return;
    }
    const report = await diagnose(root, { quick: opts.quick, measure: opts.measure, machine: opts.machine === false ? false : undefined });
    const base = readBaseline(root);
    if (base) report.baseline = compare(report, base);

    const history = readHistory(root);
    if (opts.save) await saveHistory(root, report);
    if (opts.badge) writeFileSync(resolve(opts.badge), `${JSON.stringify(badge(report.score), null, 2)}\n`);
    if (opts.html) writeFileSync(resolve(opts.html), renderHtml(report, { history: readHistory(root) }));

    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ version, ...report }, null, 2)}\n`);
    } else if (opts.md) {
      process.stdout.write(renderMarkdown(report));
    } else {
      console.log(renderTerminal(report, { verbose: opts.verbose, top: opts.all ? Infinity : 5, trend: trendOf(history, report.score) }));
      if (opts.timings) console.log(renderTimings(report));
    }

    const min = Number(opts.minScore);
    if (opts.minScore !== undefined && report.score < min) process.exitCode = 1;
    if (opts.failOnNew && report.baseline?.added.length) process.exitCode = 1;
  });

cli
  .command('baseline [dir]', `Accept what's found now: later runs and CI report only new problems (writes ${BASELINE_FILE})`)
  .option('--quick', 'Skip slow checks')
  .action(async (dir: string | undefined, opts) => {
    const root = resolve(dir ?? '.');
    const report = await diagnose(root, { quick: opts.quick, machine: false });
    const b = writeBaseline(root, report);
    const n = Object.values(b.known).reduce((s, x) => s + x, 0);
    console.log(`Saved ${n} known problems to ${join(root, BASELINE_FILE)} (health ${report.score}/100).`);
    console.log(pc.dim('Commit it, then `doctor-project --fail-on-new` fails only when something new shows up.'));
  });

async function workspaceCommand(root: string, opts: { json?: boolean; html?: string; quick?: boolean; minScore?: string }) {
  const tty = process.stderr.isTTY && !opts.json;
  const ws = await checkWorkspace(root, {
    quick: opts.quick,
    onProject: (p, i, total) => tty && process.stderr.write(`\r\x1b[K  checking ${i + 1}/${total} ${p.path}…`),
  });
  if (tty) process.stderr.write('\r\x1b[K');

  let reports: string | undefined;
  if (opts.html) {
    const out = resolve(opts.html);
    const stem = basename(out).replace(/\.html?$/i, '');
    const files = new Map<string, string>();
    for (const p of ws.projects) {
      const file = `${stem}-${p.path.replace(/[^\w.-]+/g, '-')}.html`;
      writeFileSync(join(dirname(out), file), renderHtml(p.report));
      files.set(p.path, file);
    }
    writeFileSync(out, renderWorkspaceHtml(ws, files));
    reports = `${out} (and ${files.size} pages next to it)`;
  }
  if (opts.json) process.stdout.write(`${JSON.stringify({ version, ...ws }, null, 2)}\n`);
  else console.log(renderWorkspace(ws, { reports }));

  const lowest = Math.min(...ws.projects.map((p) => p.report.score));
  if (opts.minScore !== undefined && lowest < Number(opts.minScore)) process.exitCode = 1;
}

cli
  .command('init [dir]', `Infer structure rules from the project and write ${CONFIG_FILE}`)
  .option('--force', 'Overwrite an existing config')
  .option('--print', 'Print the config instead of writing it')
  .action(async (dir: string | undefined, opts) => {
    const root = resolve(dir ?? '.');
    const file = join(root, CONFIG_FILE);
    if (existsSync(file) && !opts.force && !opts.print) {
      console.error(`${CONFIG_FILE} already exists, use --force to overwrite`);
      process.exit(1);
    }
    const { config, notes } = await inferStructure(await createContext(root));
    const json = `${JSON.stringify({ structure: config }, null, 2)}\n`;
    if (opts.print) {
      process.stdout.write(json);
      return;
    }
    writeFileSync(file, json);
    console.log(`\n  Wrote ${pc.bold(CONFIG_FILE)}`);
    for (const note of notes) console.log(pc.dim(`    ${note}`));

    const report = await diagnose(root, { checks: [layout.placement, layout.boundaries, layout.naming, layout.drift] });
    const found = report.checks.filter((c) => c.status === 'warn' || c.status === 'error');
    if (!found.length) console.log(`\n  ${pc.green('The project already follows these rules.')}\n`);
    else {
      console.log(`\n  Already off the rules:`);
      for (const c of found) console.log(`    ${pc.yellow('⚠')} ${c.summary}`);
      console.log(pc.dim(`\n  Edit ${CONFIG_FILE} to adjust, then run doctor-project -v for details.\n`));
    }
  });

cli
  .command('diff [base]', 'Compare health with another branch or commit (main by default)')
  .option('--dir <dir>', 'Project folder', { default: '.' })
  .option('--json', 'Print the comparison as JSON')
  .option('--md', 'Print it as markdown, for a PR comment')
  .option('--html <file>', 'Also write the comparison as an HTML page')
  .option('--quick', 'Skip slow checks')
  .option('--fail-on-drop <n>', 'Exit with code 1 if the score drops by more than n')
  .option('--min-score <n>', 'Exit with code 1 if the score is lower')
  .action(async (base: string | undefined, opts) => {
    const root = resolve(opts.dir);
    let result;
    try {
      result = await diff(root, { base, quick: opts.quick });
    } catch (err) {
      console.error((err as Error).message);
      process.exit(2);
    }
    if (opts.html) writeFileSync(resolve(opts.html), renderDiffHtml(result));
    if (opts.json) process.stdout.write(`${JSON.stringify({ version, ...result }, null, 2)}\n`);
    else if (opts.md) process.stdout.write(renderDiffMarkdown(result));
    else console.log(renderDiff(result));

    if (opts.failOnDrop !== undefined && -result.delta > Number(opts.failOnDrop)) process.exitCode = 1;
    if (opts.minScore !== undefined && result.after.score < Number(opts.minScore)) process.exitCode = 1;
  });

cli
  .command('fix [dir]', 'Apply the fixes that need no judgement: .gitignore, .nvmrc, .env.example, unused dependencies, file moves')
  .option('--yes', 'Apply the safe fixes without asking')
  .option('--dry-run', 'Only show what would change')
  .option('--allow-dirty', 'Run even with uncommitted changes')
  .option('--json', 'Print the planned fixes as JSON')
  .action((dir: string | undefined, opts) => fixCommand({ dir, ...opts }));

cli
  .command('machine [dir]', 'Find abandoned node processes and forgotten node_modules (in dir, or next to this project)')
  .option('--clean', 'Pick what to stop or delete')
  .option('--yes', 'With --clean, stop abandoned processes without asking (needs --older-than)')
  .option('--older-than <age>', 'Only count processes older than this: 30m, 2h, 1d')
  .option('--no-modules', 'Skip the node_modules search')
  .option('--no-caches', 'Skip caches, Docker, old Node versions and worktrees')
  .option('--all-servers', 'List every listening port, not just dev servers')
  .option('--watch', 'Live view: CPU, memory, heaviest programs, servers, and what to close')
  .option('--interval <seconds>', 'How often --watch refreshes', { default: '3' })
  .option('--json', 'Print the result as JSON')
  .action((dir: string | undefined, opts) => machineCommand({ dir, ...opts }));

cli
  .command('port <...ports>', 'Show what holds a port and offer to stop it')
  .option('--kill', 'Stop it without asking (node processes only)')
  .option('--json', 'Print the result as JSON')
  .action(async (ports: string[], opts) => {
    const { portCommand } = await import('./machine/port.js');
    await portCommand(ports.map(String), opts);
  });

cli
  .command(
    'notify [dir]',
    'Stay in the background: notifications about abandoned node processes, low memory, and new vulnerabilities or deprecations in the projects in dir',
  )
  .option('--no-deps', 'Only processes and memory, no daily project checks')
  .option('--interval <seconds>', 'How often to look', { default: '60' })
  .option('--test', 'Show one notification and exit')
  .action(async (dir: string | undefined, opts) => {
    const { notifyCommand } = await import('./machine/notify.js');
    await notifyCommand({ ...opts, dir });
  });

cli
  .command('dashboard [...dirs]', 'Open a live page with this computer and every project found in your code folders (or in dirs)')
  .option('--port <port>', 'Port to listen on', { default: '4777' })
  .option('--no-open', "Don't open the browser")
  .action(async (dirs: string[], opts) => {
    const { defaultRoots } = await import('./dashboard/projects.js');
    const { openBrowser, running, startDashboard } = await import('./dashboard/server.js');
    const already = await running();
    if (already) {
      console.log(`Already running: ${already}`);
      if (opts.open !== false) openBrowser(already);
      return;
    }
    const roots = dirs.length ? dirs.map((d) => resolve(String(d))) : defaultRoots();
    const missing = roots.filter((r) => !existsSync(r));
    if (missing.length) {
      console.error(`No such directory: ${missing.join(', ')}`);
      process.exit(2);
    }
    const dash = await startDashboard({ roots, version, port: Number(opts.port) });
    console.log(`\n  ${pc.bold('🩺 Doctor Project')}  ${dash.url}`);
    console.log(
      pc.dim(roots.length ? `  projects in ${roots.join(', ')}` : '  no code folders found, pass some: doctor-project dashboard ~/code'),
    );
    console.log(pc.dim('  Ctrl+C to stop\n'));
    if (opts.open !== false) openBrowser(dash.url);
    const quit = () => void dash.close().then(() => process.exit(0));
    process.on('SIGINT', quit);
    process.on('SIGTERM', quit);
  });

cli
  .command('app <action>', 'Windows tray app with the dashboard: app install | uninstall | status')
  .option('--silent', 'Install without the installer window')
  .action(async (action: string, opts) => {
    const { appStatus, installApp, uninstallApp } = await import('./app.js');
    if (action === 'install') await installApp(version, Boolean(opts.silent));
    else if (action === 'uninstall') uninstallApp();
    else if (action === 'status') appStatus(version);
    else {
      console.error(`Unknown action "${action}": use install, uninstall or status`);
      process.exitCode = 2;
    }
  });

cli.command('mcp', 'Run as an MCP server over stdio, for coding agents').action(() => serve(version));

cli
  .command('session-cleanup', 'Stop what the current agent session left running; meant for a SessionEnd hook')
  .option('--dry-run', 'Only list what would be stopped')
  .option('--keep <names>', 'Comma-separated labels or project names to leave running')
  .option('--json', 'Print the result as JSON')
  .action(async (opts) => {
    const { sessionCleanup } = await import('./machine/session.js');
    await sessionCleanup(opts);
  });

cli
  .command('hook <action>', 'Clean up after Claude Code sessions: hook install | uninstall | status')
  .option('--project [dir]', 'Use the project settings (.claude/settings.json) instead of your user settings')
  .action(async (action: string, opts) => {
    const { hookStatus, installHook, uninstallHook } = await import('./machine/hook.js');
    const project = opts.project === true ? '.' : opts.project;
    try {
      if (action === 'install') {
        const r = installHook(project);
        console.log(r.changed ? `Added a SessionEnd hook to ${r.file}:\n  ${r.command}` : `Already installed in ${r.file}`);
        if (r.changed)
          console.log(
            pc.dim(
              'When a session ends, dev servers, watchers and workers it started get stopped. MCP servers, editors and agents are left alone.',
            ),
          );
      } else if (action === 'uninstall') {
        const r = uninstallHook(project);
        console.log(r.changed ? `Removed the hook from ${r.file}` : `No doctor-project hook in ${r.file}`);
      } else if (action === 'status') {
        const r = hookStatus(project);
        console.log(r.installed ? `Installed in ${r.file}` : `Not installed in ${r.file}. Run: doctor-project hook install`);
      } else {
        console.error(`Unknown action "${action}": use install, uninstall or status`);
        process.exitCode = 2;
      }
    } catch (err) {
      console.error((err as Error).message);
      process.exitCode = 2;
    }
  });

// cac prints "(default: true)" for every --no-* flag, which reads as if the flag were on
cli.help((sections) => sections.map((s) => ({ ...s, body: s.body.replace(/ \(default: true\)/g, '') })));
cli.version(version, '-V, --version');
cli.parse();
