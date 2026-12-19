import { spawn } from 'node:child_process';
import { makeSnapshot, parseNetstat, parseWindowsProcs, snapshot, WIN_PROCS, type Snapshot } from './snapshot.js';

const END = '<<doctor-project-end>>';
const NET = '<<doctor-project-net>>';

// one PowerShell for the whole session: starting a new one every few seconds costs more than the query itself
function pollWindows(intervalMs: number, onSnap: (s: Snapshot) => void, onError: (e: Error) => void): () => void {
  const body = WIN_PROCS.replace('[Console]::OutputEncoding = [Text.Encoding]::UTF8', '').trim();
  const script = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
while ($true) {
  ${body}
  '${NET}'
  (netstat -ano -p TCP) + (netstat -ano -p TCPv6) -join "\`n"
  '${END}'
  Start-Sleep -Milliseconds ${intervalMs}
}`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buf += chunk;
    let end: number;
    while ((end = buf.indexOf(END)) >= 0) {
      const block = buf.slice(0, end);
      buf = buf.slice(end + END.length);
      const [procs, net = ''] = block.split(NET);
      try {
        onSnap(makeSnapshot(parseWindowsProcs(procs.trim()), parseNetstat(net)));
      } catch (err) {
        onError(err as Error);
      }
    }
  });
  child.on('error', onError);
  child.on('exit', (code) => {
    if (code !== null && code !== 0) onError(new Error(`process list exited with ${code}`));
  });
  return () => child.kill();
}

function pollUnix(intervalMs: number, onSnap: (s: Snapshot) => void, onError: (e: Error) => void): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      const s = await snapshot();
      if (!stopped) onSnap(s);
    } catch (err) {
      if (!stopped) onError(err as Error);
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export function poll(intervalMs: number, onSnap: (s: Snapshot) => void, onError: (e: Error) => void): () => void {
  return process.platform === 'win32' ? pollWindows(intervalMs, onSnap, onError) : pollUnix(intervalMs, onSnap, onError);
}
