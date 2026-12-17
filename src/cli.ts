#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import cac from 'cac';
import pc from 'picocolors';
import { CONFIG_FILE } from './config.js';
import { createContext } from './context.js';
import { diagnose } from './doctor.js';
import { machineCommand } from './machine/command.js';
import { renderTerminal } from './reporters/terminal.js';
import * as layout from './structure/checks.js';
import { inferStructure } from './structure/infer.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const cli = cac('repodoctor');

cli
  .command('[dir]', 'Check project health')
  .option('--json', 'Print the report as JSON')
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

    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ version, ...report }, null, 2)}\n`);
    } else {
      console.log(renderTerminal(report, { verbose: opts.verbose, top: opts.all ? Infinity : 5 }));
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
  .command('machine [dir]', 'Find abandoned node processes and forgotten node_modules (in dir, or next to this project)')
  .option('--clean', 'Pick what to stop or delete')
  .option('--yes', 'With --clean, stop abandoned processes without asking (needs --older-than)')
  .option('--older-than <age>', 'Only count processes older than this: 30m, 2h, 1d')
  .option('--no-modules', 'Skip the node_modules search')
  .option('--json', 'Print the result as JSON')
  .action((dir: string | undefined, opts) => machineCommand({ dir, ...opts }));

cli.help();
cli.version(version);
cli.parse();
