// Hands picture jobs to workers. A picture sticks to one worker, which keeps it decoded, and its pixels
// are sent only once. Works with Node worker threads and with browser workers alike.
import { jobs } from './jobs.js';

/** `spawn()` returns { post(message), stop() } and calls `reply(message)` for every answer. */
export function makePool(size, spawn) {
  const local = jobs.run, workers = [], waiting = new Map(), home = new Map();
  let next = 1;
  const start = () => {
    const w = { load: 0, has: new Set(), awake: false };
    w.link = spawn(({ id, ok, err, missing }) => {
      w.awake = true;
      const j = waiting.get(id);
      if (!j) return;
      if (missing) { w.has.delete(j.src.id); send(w, id, j); return; }
      waiting.delete(id); w.load -= j.cost;
      if (err !== undefined) j.fail(new Error(err)); else j.done(ok);
    }, (e) => { // a worker died: its jobs fail, the next job starts a new one
      const i = workers.indexOf(w);
      if (i >= 0) workers.splice(i, 1);
      if (!w.awake) { jobs.run = local; jobs.size = 1; } // workers cannot start in this place at all, so do the work right here
      for (const [id, j] of waiting) if (j.w === w) { waiting.delete(id); if (w.awake) j.fail(e instanceof Error ? e : new Error('A worker stopped')); else local(j.name, j.src, j.p).then(j.done, j.fail); }
    });
    workers.push(w);
    return w;
  };
  const send = (w, id, { name, src, p }) => {
    const light = w.has.has(src.id);
    w.has.add(src.id);
    w.link.post({ id, name, p, src: light ? { ...src, samples: null, jpeg: src.jpeg ? true : null, png: src.png ? true : null, light: true } : src });
  };
  jobs.size = size;
  jobs.run = (name, src, p) => {
    const cost = src.w * src.h;
    if (cost < 40000) return local(name, src, p);
    let w = home.get(src.id);
    if (!w || !workers.includes(w)) { w = workers.length < size ? start() : workers.reduce((a, b) => (b.load < a.load ? b : a)); home.set(src.id, w); }
    return new Promise((done, fail) => { const id = next++, j = { name, src, p, done, fail, cost, w }; waiting.set(id, j); w.load += cost; send(w, id, j); });
  };
  return { close: () => { for (const w of workers) w.link.stop(); workers.length = 0; jobs.run = local; jobs.size = 1; } };
}

/** The worker's side of the conversation. */
export async function answer(table, { id, name, src, p }, post) {
  try { post({ id, ok: await table[name](src, p) }); } catch (e) { post(e?.message === 'missing' ? { id, missing: true } : { id, err: String(e?.message ?? e) }); }
}
