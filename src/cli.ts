#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import cac from 'cac';
import { diagnose } from './doctor.js';
import { renderTerminal } from './reporters/terminal.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const cli = cac('repodoctor');

cli
  .command('[dir]', 'Check project health')
  .option('--json', 'Print the report as JSON')
  .option('--quick', 'Skip slow checks (outdated dependencies)')
  .option('-v, --verbose', 'Show every issue found')
  .option('--all', 'Show all recommendations')
  .option('--min-score <n>', 'Exit with code 1 if the score is lower')
  .action(async (dir: string | undefined, opts) => {
    const root = resolve(dir ?? '.');
    if (!existsSync(root)) {
      console.error(`No such directory: ${root}`);
      process.exit(2);
    }
    const report = await diagnose(root, { quick: opts.quick });

    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ version, ...report }, null, 2)}\n`);
    } else {
      console.log(renderTerminal(report, { verbose: opts.verbose, top: opts.all ? Infinity : 5 }));
    }

    const min = Number(opts.minScore);
    if (opts.minScore !== undefined && report.score < min) process.exitCode = 1;
  });

cli.help();
cli.version(version);
cli.parse();
