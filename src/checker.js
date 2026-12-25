// Compares the pages of a PDF before and after, away from the main work and with a time limit.
// A few PDFs send any renderer into an endless crawl. That must never stop someone from getting their file.
export function makeChecker(spawn, { idle = 40000 } = {}) {
  let w = null, now = null, timer = 0, awake = false;
  const stop = () => { clearTimeout(timer); w?.stop(); w = null; };
  const settle = (fn) => { const n = now; now = null; clearTimeout(timer); if (n) fn(n); };
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => { settle((n) => n.fail(new Error('slow'))); stop(); }, idle); };
  const start = () => spawn((m) => { awake = true; if (!now) return; if (m.progress) { arm(); now.onProgress?.(m.progress); } else settle((n) => (m.err !== undefined ? n.fail(new Error(m.err)) : n.ok(m.ok))); }, (e) => { settle((n) => n.fail(Object.assign(e instanceof Error ? e : new Error('The page check stopped'), { asleep: !awake }))); stop(); });
  return { run: (before, after, { onProgress, ...opts } = {}) => new Promise((ok, fail) => { now = { ok, fail, onProgress }; try { w ??= start(); arm(); w.post({ check: { before, after, opts } }); } catch (e) { settle((n) => n.fail(Object.assign(e, { asleep: !awake }))); } }), stop };
}

/** The other side of the conversation. */
export async function check(compare, { before, after, opts }, post) {
  try { post({ ok: await compare(before, after, { ...opts, onProgress: (progress) => post({ progress }) }) }); } catch (e) { post({ err: String(e?.message ?? e) }); }
}
