// What each worker thread runs: picture jobs, or comparing the pages of a PDF.
import { parentPort } from 'node:worker_threads';
import './node.js';
import { table } from './jobs.js';
import { answer } from './pool.js';
import { check } from './checker.js';
import { compare } from './pdf/shrink.js';

parentPort.on('message', (m) => { const post = (r) => parentPort.postMessage(r); return m.check ? check(compare, m.check, post) : answer(table, m, post); });
