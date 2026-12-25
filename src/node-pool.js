// Worker threads for Node: a few for pictures, one for checking PDF pages.
import { Worker } from 'node:worker_threads';
import os from 'node:os';
import { makePool } from './pool.js';
import { makeChecker } from './checker.js';
import { host } from './host.js';

const spawn = (reply, died) => {
  const w = new Worker(new URL('./node-worker.js', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 4096 } });
  w.on('message', reply); w.on('error', died);
  return { post: (m) => w.postMessage(m), stop: () => w.terminate() };
};

export function usePool(size = Math.max(1, Math.min(8, os.availableParallelism?.() ?? os.cpus().length))) {
  const pool = makePool(size, spawn), checker = makeChecker(spawn);
  host.compare = checker.run;
  return { close: () => { pool.close(); checker.stop(); host.compare = null; } };
}
