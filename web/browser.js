// Make files fit from your own code. The engine loads itself the first time it is needed.
//   import { fit } from 'toochonky/browser';
//   const { file } = await fit(input.files[0], '2mb');
import { makeEngine } from './client.js';
import { parseSize } from '../src/size.js';

/* global __BASE__ */
let base = typeof __BASE__ === 'string' ? __BASE__ : '', engine = null;

/** Where worker.js, media.js and codecs/ are. By default they come from the jsDelivr copy of this exact version. */
export const configure = (options) => { if (options.base) { base = new URL(options.base, document.baseURI).href.replace(/\/?$/, '/'); engine?.stop(); engine = null; } };
const start = () => (engine ??= makeEngine({
  // A worker must come from the page's own address, so a tiny local one pulls in the real thing
  script: () => new Blob([`importScripts(${JSON.stringify(`${base}worker.js`)})`], { type: 'text/javascript' }),
  codec: async (name) => { const r = await fetch(`${base}codecs/${name}.gz`); if (!r.ok) throw new Error(`Could not load ${name}`); return new Uint8Array(await r.arrayBuffer()); },
  media: async () => `${base}media.js`,
}));

/**
 * Make one file fit. `limit` is a size such as '2mb', '20-50kb' or a number of bytes.
 * Returns { file, fits, before, after, looks, notes }. The file keeps its name unless its type has to change.
 */
export async function fit(file, limit, { onProgress, ...options } = {}) {
  const size = typeof limit === 'number' ? { max: limit } : parseSize(limit);
  if (!size) throw new TypeError(`"${limit}" is not a size. Try '2mb', '500kb' or '20-50kb'.`);
  const r = await start().shrink(file, { ...options, ...size }, onProgress);
  return { file: r.file, fits: r.status !== 'closest', before: r.before, after: r.after, looks: r.looks, notes: r.notes };
}
/** What makes a file big. Returns { label, size, headline, parts, big, facts }. */
export const explain = (file) => start().explain(file);
export const stop = () => { engine?.stop(); };
