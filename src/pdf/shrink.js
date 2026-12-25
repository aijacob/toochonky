import { Doc, Locked, Ref, Stream } from './parse.js';
import { pictureUse } from './usage.js';
import { reach, writePdf } from './write.js';
import { dropLeftovers, mergeCopies, packStreams } from './tidy.js';
import { trimFonts } from './fonts.js';
import { describe, repack, samples, toStreams } from './pictures.js';
import { TOP } from '../raster/picture.js';
import { host } from '../host.js';
import { jobs } from '../jobs.js';
import { Budget } from '../budget.js';
import { View } from './render.js';
import { ssim } from '../raster/metrics.js';
import { resize } from '../raster/resample.js';

export class Refusal extends Error { constructor(code, message) { super(message); this.code = code; } }

const tick = () => new Promise((r) => setTimeout(r, 0));

/**
 * Open a PDF and work out what is in it. Nothing is changed yet.
 * password: opens a locked PDF. anyway: go ahead with one whose author has blocked changes.
 */
export async function openPdf(bytes, { password, anyway = false } = {}) {
  let doc, unlocked = false;
  try { doc = new Doc(bytes); } catch (e) {
    if (!(e instanceof Locked)) throw new Refusal('damaged', 'This PDF is too damaged to open.');
    let v = null, u;
    try { v = await View.open(bytes, password); u = v.unlocked(); } catch (x) { throw x.message === 'locked' ? new Refusal('locked', password ? 'That password does not open this PDF.' : 'This PDF needs a password to open.') : new Refusal('damaged', 'This PDF is locked in a way that cannot be opened here.'); } finally { v?.close(); }
    if (!u.free && !password && !anyway) throw new Refusal('restricted', 'The author of this PDF has blocked changes to it. A smaller copy would not have that block.');
    bytes = u.bytes; unlocked = true;
    try { doc = new Doc(bytes); } catch { throw new Refusal('damaged', 'This PDF is too damaged to open.'); }
  }
  const pages = doc.pages();
  if (!pages.length) throw new Refusal('damaged', 'This PDF has no readable pages.');
  const use = pictureUse(doc, pages), seen = reach(doc), pics = [];
  for (const num of seen) { const o = doc.get(num); if (o instanceof Stream && doc.resolve(o.dict.get('Subtype'))?.name === 'Image' && (o.dict.has('Width') || o.dict.has('W'))) pics.push(num); }
  for (const num of pics) for (const k of ['SMask', 'Mask']) { const r = doc.get(num).dict.get(k); if (r instanceof Ref && use.has(num)) { const u = use.get(num), m = use.get(r.num); if (!m || m.w * m.h < u.w * u.h) use.set(r.num, { ...u, of: num }); } }
  const box = (p) => { const b = doc.array(p.MediaBox)?.map((x) => doc.num(x)) ?? [0, 0, 612, 792]; return Math.abs((b[2] - b[0]) * (b[3] - b[1])) || 1; };
  const list = pics.map((num) => { const p = describe(doc, num, use.get(num)); p.page = use.has(num) ? Math.min(1, (p.shown.w * p.shown.h) / box(pages[use.get(num).pages[0]])) : 0; p.isMask = !!use.get(num)?.of; return p; });
  const form = doc.dict(doc.root().get('AcroForm'));
  const signed = !!form && (doc.num(form.get('SigFlags')) & 1) === 1 && [...seen].some((n) => { const o = doc.get(n); return o instanceof Map && o.has('ByteRange') && o.has('Contents'); });
  return { doc, pages, pics: list, seen, signed, bytes, unlocked };
}

/** Raw material for the picture jobs. */
async function source(doc, pic) {
  if (pic.src) return pic.src;
  const base = { id: `${doc.tag ??= Math.random()}:${pic.num}`, w: pic.w, h: pic.h, dpi: pic.dpi, page: pic.page, mask: pic.isMask, fixed: pic.fixed, plain: pic.plain, layers: !(pic.smask || pic.cutout || pic.isMask || pic.plain || pic.cs.kind === 'spot' || pic.bare) };
  if (pic.jpeg) { pic.n0 = pic.info.n; return (pic.src = { ...base, n: pic.info.n, jpeg: pic.jpeg, quality: pic.info.quality }); }
  const r = await samples(doc, pic);
  pic.n0 = r.n; pic.drawn = r.drawn;
  return (pic.src = { ...base, n: r.n, samples: r.samples });
}

const put = (doc, pic, level) => {
  const v = pic.skip ? null : pic.at.get(level) ?? null;
  pic.used = v ? level : 0; pic.usedKind = v?.kind ?? null; pic.result = v;
  const objs = v ? toStreams(doc, pic, v) : [[pic.num, pic.clean]];
  for (const [n, s] of objs) doc.cache.set(n, s);
};

/**
 * Make a PDF fit. Returns { bytes, fits, level, checked, ... }.
 * opts: max (bytes), start (lowest level allowed), top (highest level allowed), onProgress
 */
export async function shrinkPdf(input, { max, top = TOP, guard = false, password, onProgress = () => {}, check = true } = {}) {
  const open = await openPdf(input, { password, anyway: !guard }), { doc, pics } = open;
  if (open.signed && guard) throw new Refusal('signed', 'This PDF has a digital signature. Making it smaller would break the signature.');
  onProgress({ step: 'open', done: 0, total: 1 });
  await tick();
  // Rights that Adobe granted to the exact original file end when it changes. Left in, they make Acrobat warn people.
  doc.root().delete('Perms');
  if (!open.signed) doc.dict(doc.root().get('AcroForm'))?.delete('SigFlags');
  const freed = dropLeftovers(doc);
  const live = reach(doc);
  let work = pics.filter((p) => live.has(p.num));
  const packed = packStreams(doc, { skip: new Set(work.filter((p) => p.codec === 'raw').map((p) => p.num)) });
  const merged = mergeCopies(doc), fonts = trimFonts(doc, open.pages);
  work = work.filter((p) => !doc.alias.has(p.num));

  // Level 0 for pictures: same pixels, packed better
  for (let i = 0; i < work.length; i++) {
    const p = work[i];
    p.clean = p.s;
    try {
      if (p.oneBit && p.codec !== 'jbig2') { const v = await jobs.run('ink', await source(doc, p), null); if (v.size < p.s.raw.length - 40) p.clean = toStreams(doc, p, v)[0][1]; } else if (p.codec === 'raw') { const s = repack(doc, p); if (s && s.raw.length < p.s.raw.length) p.clean = s; }
    } catch { /* keep it as it was */ }
    if (p.jpeg) p.jpeg = p.s.raw;
    p.now = p.clean.raw.length;
    doc.cache.set(p.num, p.clean);
    if (i % 8 === 0) { onProgress({ step: 'tidy', done: i, total: work.length }); await tick(); }
  }
  let out = writePdf(doc);
  const result = (extra) => ({ kind: 'pdf', before: input.length, after: out.bytes.length, bytes: out.bytes, freed, packed, merged, fonts, pages: open.pages.length, signed: open.signed, unlocked: open.unlocked, pics: work, doc, ...extra });
  if (max && out.bytes.length <= max) return finish(open.bytes, result({ fits: true, level: 0 }), { check, onProgress, redo: null });

  const base = out.bytes.length - work.reduce((a, p) => a + p.now, 0), movable = work.filter((p) => !p.skip && p.now > 600);
  const budget = new Budget({ pics: movable, fixed: work.reduce((a, p) => a + (movable.includes(p) ? 0 : p.now), 0), room: Math.floor((max ?? 1e15) * 0.998) - base, top, source: (p) => source(doc, p), onProgress });
  // Without a limit, stop where the change is too small to see
  const solve = async () => (max ? budget.solve() : { level: 4, sum: await budget.total(4), fits: true, plain: true });
  const apply = async (s) => { for (const [p, level] of s.plain ? movable.map((p) => [p, 4]) : budget.share(s)) put(doc, p, level); out = writePdf(doc); };
  let s = await solve();
  await apply(s);
  for (let i = 0; max && s.fits && out.bytes.length > max && i < 6; i++) { s = { ...s, level: Math.min(top, s.level + 0.5) }; s.sum = await budget.total(s.level); await apply(s); }
  const redo = async (bad) => { // pages that came out wrong: treat their pictures more carefully and settle again
    for (const p of movable) if (p.use?.pages.some((x) => bad.has(x))) { if (p.usedKind === 'layers') { p.bare = true; p.src = null; p.at.clear(); } else p.skip = 'kept'; }
    s = await solve(); await apply(s);
    return result({ fits: !max || out.bytes.length <= max, level: s.level });
  };
  return finish(open.bytes, result({ fits: !max || out.bytes.length <= max, level: s.level }), { check, onProgress, redo });
}

/** Draw the pages of both files and compare them. A result that does not match is sent back. */
export async function compare(before, after, { onProgress = () => {}, limit = 60, side = 700 } = {}) {
  const A = await View.open(before), B = await View.open(after);
  try {
    if (A.count !== B.count) return { pages: A.count, bad: new Set([...Array(A.count).keys()]), worst: 0, mean: 0, chars: 0, lost: 1 };
    const n = A.count, pick = n <= limit ? [...Array(n).keys()] : [...new Set(Array.from({ length: limit }, (_, i) => Math.round((i * (n - 1)) / (limit - 1))))], bad = new Set();
    let worst = 1, sum = 0, chars = 0, lost = 0;
    for (let k = 0; k < pick.length; k++) {
      const i = pick[k], size = A.size(i);
      if (!size) continue;
      const z = side / Math.max(...size), a = A.render(i, z), b = B.render(i, z);
      let like = a && b ? ssim(a, b) : a ? 0 : 1;
      if (b && like < 0.95) { // the renderer scales different kinds of pictures differently, so look at more detail before calling a page softer
        const big = [A, B].map((v) => v.render(i, z * 2.5)).map((p) => p && resize(p, a.w, a.h));
        if (big[0] && big[1]) like = Math.max(like, ssim(...big));
      }
      let shift = 0;
      if (a && b) { for (let p = 0; p < a.d.length; p += 7) shift += Math.abs(a.d[p] - b.d[p]); shift /= a.d.length / 7; }
      const ca = A.chars(i), cb = B.chars(i);
      chars += ca; if (cb < ca) lost += ca - cb;
      if (like < 0.62 || shift > 14 || cb < ca) bad.add(i);
      worst = Math.min(worst, like); sum += like;
      if (k % 4 === 0) { onProgress({ step: 'check', done: k, total: pick.length }); await tick(); }
    }
    return { pages: n, looked: pick.length, bad, worst, mean: pick.length ? sum / pick.length : 1, chars, lost };
  } finally { A.close(); B.close(); }
}

async function finish(input, r, { check, onProgress, redo }) {
  if (!check) return r;
  const look = host.compare ?? compare;
  try {
    let c = await look(input, r.bytes, { onProgress });
    for (let i = 0; c.bad.size && redo && i < 2; i++) { r = await redo(c.bad); c = await look(input, r.bytes, { onProgress }); }
    return { ...r, check: c };
  } catch (e) {
    if (e.asleep && host.compare) { host.compare = null; return finish(input, r, { check, onProgress, redo }); } // no worker could be started, so check right here
    return { ...r, check: { failed: String(e.message ?? e) } };
  }
}
