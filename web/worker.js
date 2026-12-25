// Runs the whole engine away from the page, so the page never freezes. The same file also serves as
// helper for pictures and as checker for PDF pages; its name says which part it plays.
import { gunzipSync, inflateSync, unzlibSync } from 'fflate';
import { host } from '../src/host.js';
import { check, makeChecker } from '../src/checker.js';
import { answer, makePool } from '../src/pool.js';
import { table } from '../src/jobs.js';
import { compare } from '../src/pdf/shrink.js';
import { View } from '../src/pdf/render.js';
import { explain, shrink, shrinkAll, sniff, verdict } from '../src/index.js';
import { decodeHeic } from '../src/image/heic.js';
import { raster, toRgba } from '../src/raster/resample.js';
import { Zip } from '../src/zip.js';

const attempt = (fn) => (data) => { try { return fn(data); } catch { return null; } };
host.inflate = attempt((d) => unzlibSync(d));
host.inflateRaw = attempt((d) => inflateSync(d));

// Codecs come from whoever started this worker: the page fetches them, helpers get them ready to run
const asked = new Map(), wait = new Map();
const ask = (what) => { if (!asked.has(what)) asked.set(what, new Promise((ok, fail) => { wait.set(what, { ok, fail }); postMessage({ need: what }); })); return asked.get(what); };
const compiled = new Map();
host.wasm = (name) => { if (!compiled.has(name)) compiled.set(name, ask(name).then((x) => (x instanceof WebAssembly.Module ? x : WebAssembly.compile(x[0] === 0x1f && x[1] === 0x8b ? gunzipSync(x) : x)))); return compiled.get(name); };

const helper = self.name === 'toochonky-helper';
let own = self.location.href; // a page opened from disk gives this address a home that helpers cannot reach, so the page sends the code along
const spawn = (reply, died) => {
  const w = new Worker(own, { name: 'toochonky-helper' });
  w.onmessage = ({ data }) => { if (data.need) host.wasm(data.need).then((m) => w.postMessage({ have: data.need, it: m }), (e) => w.postMessage({ have: data.need, err: String(e.message) })); else reply(data); };
  w.onerror = (e) => { e.preventDefault(); died(new Error(e.message || 'A worker stopped')); };
  return { post: (m) => w.postMessage(m), stop: () => w.terminate() };
};
if (!helper && typeof Worker !== 'undefined') {
  const cores = navigator.hardwareConcurrency || 2, phone = /Android|iPhone|iPad|Mobile/.test(navigator.userAgent);
  makePool(Math.max(1, Math.min(phone ? 2 : 6, cores - 1)), spawn);
  host.compare = makeChecker(spawn).run;
}

let media;
const clips = () => (media ??= ask('media').then((it) => { importScripts(typeof it === 'string' ? it : URL.createObjectURL(it)); return self.toochonkyMedia; }).catch(() => { media = null; asked.delete('media'); throw Object.assign(new Error('The part that handles video could not be loaded. Check your connection and try again.'), { code: 'offline' }); }));
host.media = async (bytes, o) => (await clips()).shrinkMedia(o.blob, o);
host.measure = async (bytes, o) => (await clips()).measure(o.blob);
host.picture = async (bytes) => { // formats only the browser knows, such as AVIF
  const b = await createImageBitmap(new Blob([bytes])).catch(() => { throw Object.assign(new Error('This browser cannot open this kind of picture.'), { code: 'unsupported' }); });
  const c = new OffscreenCanvas(b.width, b.height).getContext('2d', { willReadFrequently: true });
  c.drawImage(b, 0, 0);
  return raster(b.width, b.height, 4, new Uint8Array(c.getImageData(0, 0, b.width, b.height).data.buffer));
};

/** Stands in for a file that this browser will not let a worker read. The page has sent the bytes instead. */
class Held {
  constructor(b, name = '', type = '') { Object.assign(this, { b, name, type, size: b.byteLength }); }
  slice(from, to) { return new Held(this.b.slice(from, to)); }
  async arrayBuffer() { return this.b.slice(0); }
}
const revive = (x) => (x?.held ? new Held(x.held, x.name, x.type) : Array.isArray(x) ? x.map(revive) : x);

/** What a kind of file needs. Fetched up front, so a lost connection is noticed before the work starts. */
const JPG = ['mozjpeg_dec', 'mozjpeg_enc'], NEEDS = { pdf: ['pdfium', ...JPG], zip: JPG, image: JPG };
const ready = (kind) => Promise.all((NEEDS[kind] ?? []).map((n) => host.wasm(n)));

/** Clips can be larger than memory, so only their first bytes are read here. */
async function load(file) {
  const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer()), { kind } = sniff(head, file.name), clip = kind === 'video' || kind === 'audio';
  if (!clip && file.size > 1.5e9) throw Object.assign(new Error('This file is too big for a browser. The command line version can take it.'), { code: 'too-big' });
  return { kind, name: file.name, size: file.size, blob: file, bytes: clip || head.length === file.size ? head : new Uint8Array(await file.arrayBuffer()) };
}

const whole = (b) => (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b : b.slice());
function pack(r) {
  const { raw, bytes, ...rest } = r, out = { ...rest, looks: verdict(r), pairs: [], pages: 0, bad: [] }, move = [];
  if (r.status !== 'already' && !r.untouched) { out.bytes = whole(bytes); move.push(out.bytes.buffer); }
  if (raw?.kind === 'pdf') { out.pages = raw.pages; out.bad = [...(raw.check?.bad ?? [])]; out.show = [...new Set(raw.pics.filter((p) => p.used && p.use).sort((a, b) => b.page - a.page).flatMap((p) => p.use.pages))].slice(0, 200); } else if (raw?.office) for (const p of raw.pics.filter((p) => p.used).sort((a, b) => b.page - a.page || b.w * b.h - a.w * a.h).slice(0, 6)) out.pairs.push({ label: p.where[0] ?? '', before: new Blob([p.data]), after: new Blob([raw.office.zip.get(p.name)]) });
  if (raw && ['image', 'gif'].includes(r.kind)) Object.assign(out, { w: raw.w, h: raw.h, was: { w: raw.was.w, h: raw.was.h } });
  if (r.kind === 'video') Object.assign(out, { w: raw.plan.w, h: raw.plan.h, was: { w: raw.info.video.w, h: raw.info.video.h }, silent: raw.silent });
  return [out, move];
}

let views = null; // the two versions of the PDF being looked at
const todo = {
  explain: async ({ file, opts }) => { const f = await load(file); return [await explain(f.bytes, { ...f, ...opts })]; },
  shrink: async ({ file, opts }, onProgress) => { const { kind, ...f } = await load(file); await ready(kind); return pack(await shrink(f.bytes, { ...opts, ...f, onProgress })); },
  all: async ({ files, opts }, onProgress) => {
    const list = [];
    for (const [n, f] of files.entries()) try { const { kind, ...g } = await load(f); await ready(kind); list.push({ ...g, opts: opts.each?.[n] }); } catch (e) { list.push({ name: f.name, size: f.size, bytes: new Uint8Array(1), blob: f, bad: e }); }
    const { total, each, ...rest } = opts, all = await shrinkAll(list, { total, ...rest, onProgress }), move = [], out = [];
    for (const f of all.files) { if (f.error || f.bad) out.push({ error: { code: (f.bad ?? f.error).code, message: (f.bad ?? f.error).message } }); else { const [r, m] = f.result && f.result.after < f.size ? pack(f.result) : [{ status: 'already', name: f.name, before: f.size, after: f.size, notes: [], looks: 'Already small. Nothing was changed.', pairs: [], pages: 0, bad: [] }, []]; out.push(r); move.push(...m); } }
    return [{ files: out, before: all.before, after: all.after, fits: all.fits }, move];
  },
  /** One page of a PDF before and after, as pixels ready for a canvas. */
  page: async ({ key, before, after, password, i, side }) => {
    if (views?.key !== key) { views?.A.close(); views?.B.close(); views = null; views = { key, A: await View.open(new Uint8Array(await before.arrayBuffer()), password), B: await View.open(new Uint8Array(await after.arrayBuffer())) }; }
    const size = views.A.size(i), z = side / Math.max(...size), pics = [views.A, views.B].map((v) => { const p = v.render(i, z), d = toRgba(p); return new ImageData(new Uint8ClampedArray(d.buffer, d.byteOffset, d.length), p.w, p.h); });
    return [pics, pics.map((p) => p.data.buffer)];
  },
  /** Several finished files as one zip. */
  bundle: async ({ files }) => { const z = new Zip(), used = new Set(); for (const f of files) { let n = f.name; for (let i = 2; used.has(n); i++) n = f.name.replace(/(\.[^.]+)?$/, (e) => `-${i}${e}`); used.add(n); z.set(n, new Uint8Array(await f.arrayBuffer())); } const b = whole(z.write()); return [b, [b.buffer]]; },
  /** A HEIC photo as something the page can show. */
  photo: async ({ file }) => { const p = await decodeHeic(new Uint8Array(await file.arrayBuffer())), d = toRgba(p), full = new ImageData(new Uint8ClampedArray(d.buffer, d.byteOffset, d.length), p.w, p.h); return [await createImageBitmap(full, { resizeWidth: Math.round(p.w * Math.min(1, 1600 / Math.max(p.w, p.h))), resizeQuality: 'high' })]; },
};

self.onmessage = async ({ data: m }) => {
  if (m.code) { own = URL.createObjectURL(m.code); new Blob(['x']).arrayBuffer().then(() => postMessage({ reads: true }), () => postMessage({ reads: false })); return; }
  if (m.have) { const w = wait.get(m.have); if (m.err) { w?.fail(Object.assign(new Error(m.err), { code: 'offline' })); asked.delete(m.have); compiled.delete(m.have); if (m.have === 'media') media = null; } else w?.ok(m.it); return; }
  if (m.check) { check(compare, m.check, (r) => postMessage(r)); return; }
  if (helper) { answer(table, m, (r) => postMessage(r)); return; }
  for (const k of ['file', 'files', 'before', 'after']) if (m[k]) m[k] = revive(m[k]);
  let last = 0;
  const onProgress = (p) => { const t = performance.now(); if (t - last > 60) { last = t; postMessage({ id: m.id, progress: p }); } };
  try { const [ok, move = []] = await todo[m.do](m, onProgress); postMessage({ id: m.id, ok }, move); } catch (e) { if (!e.code) console.error(e); postMessage({ id: m.id, err: { code: e.code ?? 'error', message: e.code ? e.message : `Something went wrong with this file. ${e.message}` } }); }
};
