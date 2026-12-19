import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { totalmem } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import pc from 'picocolors';
import { bytes, list, plural } from '../util.js';
import { freeMemory, LOW_MEMORY } from './load.js';
import { scanMachine, type NodeApp } from './scan.js';

const WIN_TOAST = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$x = $t.GetElementsByTagName('text')
$x.Item(0).AppendChild($t.CreateTextNode($env:RD_TITLE)) > $null
$x.Item(1).AppendChild($t.CreateTextNode($env:RD_BODY)) > $null
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($t))
`;

// text goes through env and argv, never into the script, so quotes in it can't break anything
export function sendNotification(title: string, body: string): Promise<void> {
  const [cmd, args, env] =
    process.platform === 'win32'
      ? ['powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_TOAST], { ...process.env, RD_TITLE: title, RD_BODY: body }]
      : process.platform === 'darwin'
        ? [
            'osascript',
            ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, body],
            process.env,
          ]
        : ['notify-send', ['--app-name=Doctor Project', title, body], process.env];
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { env, windowsHide: true, timeout: 15_000 }, (err) => (err ? reject(err) : resolve())),
  );
}

export interface Alert {
  key: string;
  title: string;
  body: string;
}

const MEMORY_COOLDOWN = 30 * 60_000;
const BIG_PROCESS = 4e9;

export interface AlertState {
  // key → when it was last sent
  sent: Map<string, number>;
}

const name = (a: NodeApp) => `${a.label}${a.project ? ` (${basename(a.project)})` : ''}`;

export function alertsFor(input: { apps: NodeApp[]; free: number; total: number; now: number }, state: AlertState): Alert[] {
  const { apps, free, total, now } = input;
  const out: Alert[] = [];
  const nodeRss = apps.reduce((s, a) => s + a.rss, 0);

  const low = free < Math.max(LOW_MEMORY, total * 0.08);
  const last = state.sent.get('memory');
  if (low && (!last || now - last > MEMORY_COOLDOWN)) {
    const top = [...apps].sort((a, b) => b.rss - a.rss)[0];
    out.push({
      key: 'memory',
      title: `Memory is running out: ${bytes(free)} free`,
      body: `Node takes ${bytes(nodeRss)}${top ? `, most of it ${name(top)} with ${bytes(top.rss)}` : ''}. npx doctor-project machine --clean`,
    });
  }
  // once memory is fine again, the next shortage is news
  if (!low && last && free > total * 0.15) state.sent.delete('memory');

  const fresh = apps.filter((a) => a.reasons.length && !a.protected && !state.sent.has(`abandoned:${a.pid}`));
  if (fresh.length) {
    const rss = fresh.reduce((s, a) => s + a.rss, 0);
    out.push({
      key: fresh.map((a) => `abandoned:${a.pid}`).join(','),
      title: `${plural(fresh.length, 'abandoned node process')}, ${bytes(rss)}`,
      body: `${list(fresh.map(name), 3)}: ${fresh[0].reasons[0]}. npx doctor-project machine --clean`,
    });
  }

  for (const a of apps) {
    if (a.rss < BIG_PROCESS || state.sent.has(`big:${a.pid}`)) continue;
    out.push({
      key: `big:${a.pid}`,
      title: `${name(a)} uses ${bytes(a.rss)}`,
      body: 'Restart it if it keeps growing. npx doctor-project machine --watch',
    });
  }
  for (const alert of out) for (const k of alert.key.split(',')) state.sent.set(k, now);
  return out;
}

export async function notifyCommand(opts: { interval?: string; test?: boolean; deps?: boolean; dir?: string }) {
  if (opts.test) {
    await sendNotification('Doctor Project', 'Notifications work. This is how an alert will look.').catch((err: Error) => {
      console.error(`Couldn't show a notification: ${err.message.split('\n')[0]}`);
      process.exit(1);
    });
    console.log('Sent a test notification.');
    return;
  }
  const seconds = Number(opts.interval ?? 60);
  if (!(seconds >= 10)) {
    console.error('--interval is in seconds, 10 or more');
    process.exit(2);
  }
  const state: AlertState = { sent: new Map() };
  // processes abandoned before we started aren't news; the first look only records them
  let first = true;
  console.log(`\n  Watching node processes and memory every ${seconds}s. Ctrl+C to stop.\n`);
  const tick = async () => {
    try {
      const [{ apps, snapshot }, free] = await Promise.all([scanMachine(), freeMemory()]);
      const alerts = alertsFor({ apps, free, total: totalmem(), now: snapshot.taken }, state);
      for (const a of alerts) {
        const time = new Date().toTimeString().slice(0, 5);
        console.log(`  ${pc.dim(time)}  ${a.title}  ${pc.dim(a.body)}`);
        if (first && a.key.startsWith('abandoned:')) continue;
        await sendNotification(a.title, a.body).catch(() => {});
      }
    } catch (err) {
      console.error(pc.red(`  ${(err as Error).message.split('\n')[0]}`));
    }
    first = false;
  };
  await tick();
  setInterval(() => void tick(), seconds * 1000);

  if (opts.deps === false) return;
  const root = opts.dir ? resolve(opts.dir) : existsSync(join(process.cwd(), 'package.json')) ? dirname(process.cwd()) : process.cwd();
  console.log(pc.dim(`  Projects in ${root} get checked for vulnerabilities and deprecated packages once a day.\n`));
  const { checkProjects } = await import('./projects-watch.js');
  let running = false;
  const daily = async () => {
    if (running) return;
    running = true;
    await checkProjects(root, sendNotification, (line) => console.log(`  ${pc.dim(new Date().toTimeString().slice(0, 5))}  ${line}`)).catch(
      () => {},
    );
    running = false;
  };
  // a minute in, so starting it at login doesn't compete with everything else starting
  setTimeout(() => void daily(), 60_000);
  setInterval(() => void daily(), 60 * 60_000);
}
