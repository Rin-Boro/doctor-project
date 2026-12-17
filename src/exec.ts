import { spawn } from 'node:child_process';

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

// npm/pnpm/yarn are .cmd shims on Windows and need a shell
const SHIMS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun']);

export function run(cmd: string, args: string[], opts: { cwd: string; timeout?: number }): Promise<ExecResult> {
  return new Promise((resolve) => {
    const shell = process.platform === 'win32' && SHIMS.has(cmd);
    let child;
    try {
      const env = { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' };
      // args here are always our own constants, never user input
      child = shell
        ? spawn([cmd, ...args].join(' '), { cwd: opts.cwd, shell: true, windowsHide: true, env })
        : spawn(cmd, args, { cwd: opts.cwd, windowsHide: true, env });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    const timer = opts.timeout
      ? setTimeout(() => {
          child.kill();
          stderr += `\ntimed out after ${opts.timeout}ms`;
        }, opts.timeout)
      : null;
    child.stdout?.on('data', (d) => (stdout += d));
    child.stderr?.on('data', (d) => (stderr += d));
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(err) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}
