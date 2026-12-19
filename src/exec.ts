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

// on unix a command with a timeout gets its own process group, so the group can be killed whole:
// npm exec, a shell or a script runner otherwise leave their child running, handed to init
const groups = new Set<number>();
let guarded = false;

function killGroup(pid: number, signal: NodeJS.Signals = 'SIGKILL') {
  try {
    process.kill(-pid, signal);
  } catch {}
}

// a group of its own no longer gets the terminal's Ctrl+C, so it goes down with us instead
function guard() {
  if (guarded) return;
  guarded = true;
  process.on('exit', () => groups.forEach((pid) => killGroup(pid)));
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(sig, () => {
      groups.forEach((pid) => killGroup(pid));
      // whoever else listens decides how to exit; alone, the default is to die by the signal
      if (!process.listenerCount(sig)) process.kill(process.pid, sig);
    });
  }
}

function killTree(child: ChildProcess) {
  if (!child.pid) return;
  // killing the shell leaves the real program running, and it keeps our pipes open
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
  } else if (groups.has(child.pid)) killGroup(child.pid);
  else child.kill('SIGKILL');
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
      const detached = process.platform !== 'win32' && Boolean(opts.timeout);
      child = shell
        ? spawn([cmd, ...args.map(quote)].join(' '), { cwd: opts.cwd, shell: true, windowsHide: true, env })
        : spawn(cmd, args, { cwd: opts.cwd, windowsHide: true, env, detached });
      if (detached && child.pid) {
        guard();
        groups.add(child.pid);
        const pid = child.pid;
        child.on('exit', () => groups.delete(pid));
      }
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
