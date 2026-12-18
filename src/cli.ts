#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import cac from 'cac';
import pc from 'picocolors';
import { CONFIG_FILE } from './config.js';
import { createContext } from './context.js';
import { diff } from './diff.js';
import { diagnose } from './doctor.js';
import { readHistory, saveHistory, trendOf } from './history.js';
import { fixCommand } from './fix/command.js';
import { machineCommand } from './machine/command.js';
import { serve } from './mcp.js';
import { renderDiffHtml, renderHtml } from './reporters/html.js';
import { badge, renderDiffMarkdown, renderMarkdown } from './reporters/markdown.js';
import { renderDiff, renderTerminal } from './reporters/terminal.js';
import * as layout from './structure/checks.js';
import { inferStructure } from './structure/infer.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const cli = cac('repodoctor');

cli
  .command('[dir]', 'Check project health')
  .option('--json', 'Print the report as JSON')
  .option('--md', 'Print the report as markdown (for PR comments and job summaries)')
  .option('--save', 'Add the result to .repodoctor/history.json and show the trend')
  .option('--badge <file>', 'Write a shields.io endpoint JSON with the score')
  .option('--html <file>', 'Write the report as a single HTML page')
  .option('--quick', 'Skip slow checks (outdated dependencies)')
  .option('-v, --verbose', 'Show every issue found')
  .option('--all', 'Show all recommendations')
  .option('--min-score <n>', 'Exit with code 1 if the score is lower')
  .option('--measure', 'Run the build and test scripts to time them and record peak memory')
  .option('--no-machine', 'Leave out node processes running on this computer (off in CI anyway)')
  .action(async (dir: string | undefined, opts) => {
    const root = resolve(dir ?? '.');
    if (!existsSync(root)) {
      console.error(`No such directory: ${root}`);
      process.exit(2);
    }
    const report = await diagnose(root, { quick: opts.quick, measure: opts.measure, machine: opts.machine === false ? false : undefined });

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
    }

    const min = Number(opts.minScore);
    if (opts.minScore !== undefined && report.score < min) process.exitCode = 1;
  });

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
      console.log(pc.dim(`\n  Edit ${CONFIG_FILE} to adjust, then run repodoctor -v for details.\n`));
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
  .option('--no-caches', 'Skip measuring npm, pnpm, yarn and browser caches')
  .option('--all-servers', 'List every listening port, not just dev servers')
  .option('--watch', 'Live view: CPU, memory, heaviest programs, servers, and what to close')
  .option('--interval <seconds>', 'How often --watch refreshes', { default: '3' })
  .option('--json', 'Print the result as JSON')
  .action((dir: string | undefined, opts) => machineCommand({ dir, ...opts }));

cli.command('mcp', 'Run as an MCP server over stdio, for coding agents').action(() => serve(version));

cli.help();
cli.version(version);
cli.parse();
