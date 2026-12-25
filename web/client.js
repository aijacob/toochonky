// The page's side of the engine. Starts the worker, hands it codecs when it asks, and turns answers into promises.

/** script(): the worker's code as a Blob. codec(name): Promise<Uint8Array>. media(): the video part, as an address or a Blob. */
export function makeEngine({ script, codec, media }) {
  let w = null, next = 1, code = null, url = '', awake = false, reads = null, heard = null;
  // Opened from disk, Safari's worker cannot read files, only bytes. The worker finds out by itself and says so
  const disk = globalThis.location?.protocol === 'file:';
  const lend = async (x) => { if (Array.isArray(x)) return Promise.all(x.map(lend)); return x instanceof Blob ? { held: await x.arrayBuffer(), name: x.name, type: x.type } : x; };
  const lent = async (x) => Object.fromEntries(await Promise.all(Object.entries(x).map(async ([k, v]) => [k, await lend(v)])));
  const jobs = new Map();
  const start = () => {
    code ??= script(); url ||= URL.createObjectURL(code);
    w = new Worker(url, { name: 'toochonky' });
    const me = w;
    awake = false; reads = new Promise((r) => { heard = r; });
    w.postMessage({ code }); // so it can start helpers of its own
    w.onmessage = async ({ data: m }) => {
      awake = true;
      if ('reads' in m) { heard(m.reads); return; }
      if (m.need) { try { const it = m.need === 'media' ? await media() : await codec(m.need); me.postMessage({ have: m.need, it }, it.buffer ? [it.buffer] : []); } catch { me.postMessage({ have: m.need, err: 'Part of the tool could not be loaded. Check your connection and try again.' }); } return; }
      const j = jobs.get(m.id);
      if (!j) return;
      if (m.progress) { j.onProgress?.(m.progress); return; }
      jobs.delete(m.id);
      if (m.err) j.fail(Object.assign(new Error(m.err.message), { code: m.err.code })); else j.ok(m.ok);
    };
    w.onerror = (e) => { e.preventDefault?.(); if (!awake) stop('offline', 'The tool could not be loaded. Check your connection and try again.'); else stop('crashed', 'This file was too much for the browser. Close other tabs and try again, or use the command line version.'); };
  };
  const stop = (code = 'stopped', text = 'Stopped.') => { w?.terminate(); w = null; for (const j of jobs.values()) j.fail(Object.assign(new Error(text), { code })); jobs.clear(); };
  const call = (what, x, onProgress) => new Promise((ok, fail) => { if (!w) start(); const id = next++, to = w, send = (y) => { if (to === w) w.postMessage({ id, do: what, ...y }); }; jobs.set(id, { ok, fail, onProgress }); if (disk) reads.then((fine) => (fine ? x : lent(x))).then(send).catch((e) => { jobs.delete(id); fail(e); }); else send(x); });
  const TYPE = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', zip: 'application/zip', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  const wrap = (r, file) => { if (r.error) return r; const { bytes, ...rest } = r; return { ...rest, file: bytes ? new File([bytes], r.name || 'file', { type: TYPE[r.type] ?? '' }) : file }; };
  return {
    explain: (file, opts = {}) => call('explain', { file, opts }),
    shrink: async (file, opts = {}, onProgress) => wrap(await call('shrink', { file, opts }, onProgress), file),
    all: async (files, opts, onProgress) => { const r = await call('all', { files, opts }, onProgress); return { ...r, files: r.files.map((x, i) => wrap(x, files[i])) }; },
    page: (x) => call('page', x),
    photo: (file) => call('photo', { file }),
    bundle: async (files) => new Blob([await call('bundle', { files })], { type: 'application/zip' }),
    stop,
  };
}
