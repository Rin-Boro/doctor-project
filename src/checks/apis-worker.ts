import { parentPort, workerData } from 'node:worker_threads';
import { scanDeprecated } from './apis.js';

const { root, configs, files, limitMs } = workerData as { root: string; configs: string[]; files: string[]; limitMs: number };
parentPort!.postMessage(await scanDeprecated(root, configs, files, limitMs));
