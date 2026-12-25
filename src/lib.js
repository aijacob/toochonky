// import { fit, explain } from 'toochonky'   (Node)
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import './node.js';
import { explain as look, formatSize, parseSize, shrink, sniff, verdict } from './index.js';
import { usePool } from './node-pool.js';

export { formatSize, parseSize };

/** Takes a path or the bytes. Clips stay on disk, because they can be larger than memory. */
function open(input, name) {
  if (typeof input !== 'string' && !(input instanceof URL)) return { bytes: input instanceof Uint8Array ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input), name: name ?? '' };
  const size = statSync(input).size, head = new Uint8Array(Math.min(size, 65536)), fd = openSync(input, 'r'), path = String(input);
  try { readSync(fd, head, 0, head.length, 0); } finally { closeSync(fd); }
  const clip = /^(video|audio)$/.test(sniff(head, path).kind);
  return { bytes: clip || size === head.length ? head : new Uint8Array(readFileSync(input)), name: name ?? basename(path), size, path: clip ? path : undefined };
}

let pool = null, users = 0;
/**
 * Make a file fit. `input` is a path or the bytes, `limit` a size such as '10mb', '20-50kb' or a number of bytes.
 * options: name, to ('jpg' | 'png' | 'webp'), keep, anyway, password, onProgress
 * Returns { bytes, name, type, fits, before, after, looks, notes }.
 */
export async function fit(input, limit, { name, ...options } = {}) {
  const size = limit === undefined || limit === 'slim' ? {} : typeof limit === 'number' ? { max: limit } : parseSize(limit);
  if (!size) throw new TypeError(`"${limit}" is not a size. Try '10mb', '500kb' or '20-50kb'.`);
  pool ??= usePool(); users++;
  try {
    const f = open(input, name), r = await shrink(f.bytes, { ...options, ...f, ...size }), whole = (r.status === 'already' || r.untouched) && f.path ? new Uint8Array(readFileSync(f.path)) : r.bytes;
    return { bytes: whole, name: r.name, type: r.type, fits: r.status !== 'closest', before: r.before, after: r.after, looks: verdict(r), notes: r.notes };
  } finally { if (--users === 0) { pool.close(); pool = null; } }
}

/** What makes a file big. Returns { label, size, headline, parts, big, facts }. */
export async function explain(input, { name, password } = {}) { const f = open(input, name); return look(f.bytes, { ...f, password }); }
