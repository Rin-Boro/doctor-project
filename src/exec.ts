import { spawn, type ChildProcess } from 'node:child_process';

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

// npm/pnpm/yarn are .cmd shims on Windows and need a shell
const SHIMS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun']);

// cmd expands %VAR% even inside quotes, and a quote can't be escaped there at all
export const shellSafe = (arg: string) => !/["%\r\n]/.test(arg);
// inside quotes cmd takes & | < > ^ ( ) and spaces literally
const quote = (arg: string) => (/^[\w@./\\:=+,-]+$/.test(arg) ? arg : `"${arg}"`);

function killTree(child: ChildProcess) {
  // killing the shell leaves the real program running, and it keeps our pipes open
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
  } else child.kill();
}

export function run(cmd: string, args: string[], opts: { cwd: string; timeout?: number }): Promise<ExecResult> {
  return new Promise((resolve) => {
    const shell = process.platform === 'win32' && SHIMS.has(cmd);
    if (shell && !args.every(shellSafe)) {
      resolve({ code: -1, stdout: '', stderr: `can't pass ${args.find((a) => !shellSafe(a))} through cmd safely` });
      return;
    }
    let child: ChildProcess;
    try {
      const env = { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' };
      child = shell
        ? spawn([cmd, ...args.map(quote)].join(' '), { cwd: opts.cwd, shell: true, windowsHide: true, env })
        : spawn(cmd, args, { cwd: opts.cwd, windowsHide: true, env });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (res: ExecResult) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(res);
    };
    const timer = opts.timeout
      ? setTimeout(() => {
          killTree(child);
          finish({ code: -1, stdout, stderr: `${stderr}\ntimed out after ${opts.timeout}ms` });
        }, opts.timeout)
      : null;
    child.stdout?.on('data', (d) => (stdout += d));
    child.stderr?.on('data', (d) => (stderr += d));
    child.on('error', (err) => finish({ code: -1, stdout, stderr: stderr + String(err) }));
    child.on('close', (code) => finish({ code: code ?? -1, stdout, stderr }));
  });
}
