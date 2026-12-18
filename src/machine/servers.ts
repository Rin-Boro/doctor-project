import { basename } from 'node:path';
import type { NodeApp } from './scan.js';
import type { Snapshot } from './snapshot.js';

export interface Server {
  port: number;
  pid: number;
  // what it is: "next dev · study-code", "PostgreSQL", "Docker"
  label: string;
  // process name as the OS reports it
  process: string;
  // reachable from other machines on the network, not just this one
  exposed: boolean;
  addresses: string[];
  node?: NodeApp;
  // dev: node, databases, containers, language runtimes, usual dev ports
  // app: a desktop program's own socket (Steam, VS Code, vendor utilities); system: the OS
  kind: 'dev' | 'app' | 'system';
}

const DEV_NAMES = new Set([
  'PostgreSQL',
  'MySQL',
  'Redis',
  'MongoDB',
  'Docker',
  'nginx',
  'Apache',
  'Java',
  'Python',
  'Ruby',
  'PHP',
  '.NET',
  'Ollama',
]);
const devPort = (p: number) => (p >= 3000 && p < 5000) || (p >= 5000 && p < 6000) || (p >= 8000 && p < 9000) || p === 6006 || p in BY_PORT;

const BY_NAME: [RegExp, string][] = [
  [/^postgres/i, 'PostgreSQL'],
  [/^mysqld|^mariadbd/i, 'MySQL'],
  [/^redis-server|^redis/i, 'Redis'],
  [/^mongod/i, 'MongoDB'],
  [/^com\.docker|^docker|^vpnkit|^wslrelay/i, 'Docker'],
  [/^nginx/i, 'nginx'],
  [/^httpd|^apache/i, 'Apache'],
  [/^java/i, 'Java'],
  [/^python/i, 'Python'],
  [/^ruby/i, 'Ruby'],
  [/^php/i, 'PHP'],
  [/^dotnet/i, '.NET'],
  [/^ollama/i, 'Ollama'],
  [/^code(\s|\.exe|$)|^code helper/i, 'VS Code'],
  [/^cursor/i, 'Cursor'],
  [/^chrome|^google chrome/i, 'Chrome'],
  [/^msedge/i, 'Edge'],
  [/^firefox/i, 'Firefox'],
  [/^slack/i, 'Slack'],
  [/^spotify/i, 'Spotify'],
  [/^steam/i, 'Steam'],
  [/^postman/i, 'Postman'],
];

// well-known ports, for processes with a generic name
const BY_PORT: Record<number, string> = {
  5432: 'PostgreSQL',
  3306: 'MySQL',
  6379: 'Redis',
  27017: 'MongoDB',
  9200: 'Elasticsearch',
  5672: 'RabbitMQ',
  11434: 'Ollama',
  9229: 'Node inspector',
  9222: 'Chrome DevTools',
};

const SYSTEM =
  /^(system|svchost|lsass|wininit|services|spoolsv|jhi_service|mdnsresponder|launchd|rapportd|controlcenter|sharingd|systemd.*|sshd|cupsd|avahi-daemon|dnsmasq|rpcbind|chronyd|smbd|nmbd|identityservicesd|remoted|nvcontainer|nvdisplay\.container|wudfhost|ipf_uf|searchindexer|msmpeng)(\.exe)?$/i;

const isLocal = (a: string) => /^(127\.|::1$|localhost$|::ffff:127\.)/.test(a);

export function servers(snap: Snapshot, apps: NodeApp[]): Server[] {
  const owner = new Map<number, NodeApp>();
  for (const app of apps) for (const pid of app.pids) owner.set(pid, app);

  const byKey = new Map<string, Server>();
  for (const l of snap.listeners) {
    const proc = snap.procs.get(l.pid);
    const name = proc?.name ?? `pid ${l.pid}`;
    const key = `${l.port}\n${l.pid}`;
    let s = byKey.get(key);
    if (!s) {
      const node = owner.get(l.pid);
      const short = name.replace(/\.exe$/i, '');
      const label = node
        ? `${node.label}${node.project ? ` · ${basename(node.project)}` : ''}`
        : (BY_NAME.find(([re]) => re.test(name))?.[1] ?? BY_PORT[l.port] ?? short);
      const named = BY_NAME.find(([re]) => re.test(name))?.[1];
      const kind =
        node || (named && DEV_NAMES.has(named)) ? 'dev' : SYSTEM.test(name) ? 'system' : !named && devPort(l.port) ? 'dev' : 'app';
      s = { port: l.port, pid: l.pid, label, process: short, exposed: false, addresses: [], node, kind };
      byKey.set(key, s);
    }
    if (!s.addresses.includes(l.address)) s.addresses.push(l.address);
    if (!isLocal(l.address)) s.exposed = true;
  }
  const order = { dev: 0, app: 1, system: 2 };
  return [...byKey.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.port - b.port);
}
