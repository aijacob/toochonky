// One job: take a picture and settings, return the smallest version that still looks right at those settings.
// Pure data in, pure data out, so it can run in a worker.
import { decodeJpeg, encodeJpeg, jpegInfo } from './jpeg.js';
import { character, isGrey, raster, resize, toGray } from './resample.js';
import { quantize } from './quantize.js';
import { decodePng, packIndexes, packRows } from './png.js';
import { encodeJbig2 } from './jbig2.js';
import { layers, looksWritten } from './scan.js';

/**
 * The ladder. Level 0 changes nothing you could see even in theory; each step up trades a little more.
 * dpi: most dots per inch kept, at the size the picture is shown. q: JPEG quality.
 * ink / paper / pq: for scanned pages, resolution of the writing, of the paper behind it, and its quality.
 */
export const LADDER = [
  null,
  { dpi: 300, q: 90 },
  { dpi: 260, q: 86 },
  { dpi: 230, q: 82 },
  { dpi: 200, q: 78, ink: 300, paper: 200, pq: 74 },
  { dpi: 175, q: 73, ink: 300, paper: 150, pq: 62 },
  { dpi: 155, q: 68, ink: 300, paper: 120, pq: 55 },
  { dpi: 140, q: 62, ink: 300, paper: 100, pq: 48 },
  { dpi: 125, q: 57, ink: 250, paper: 90, pq: 44 },
  { dpi: 112, q: 52, ink: 230, paper: 75, pq: 40 },
  { dpi: 100, q: 47, ink: 200, paper: 60, pq: 36 },
  { dpi: 90, q: 42, ink: 200, paper: 50, pq: 32 },
  { dpi: 80, q: 37, ink: 180, paper: 42, pq: 28 },
  { dpi: 72, q: 32, ink: 160, paper: 36, pq: 26 },
  { dpi: 62, q: 28, ink: 145, paper: 30, pq: 24 },
  { dpi: 54, q: 24, ink: 130, paper: 0, pq: 22 },
];
export const TOP = LADDER.length - 1;

/** Settings for a level between two steps. */
export function rung(level) {
  const i = Math.min(TOP, Math.max(1, Math.floor(level))), f = Math.min(1, Math.max(0, level - i));
  const a = LADDER[i], b = LADDER[Math.min(TOP, i + 1)], mix = (k) => (a[k] === undefined ? undefined : Math.round(a[k] + ((b[k] ?? a[k]) - a[k]) * f));
  return { level, dpi: mix('dpi'), q: mix('q'), ink: mix('ink'), paper: mix('paper'), pq: mix('pq') };
}

const small = (n) => Math.max(1, Math.round(n));
const kept = new Map(); // decoded pictures, most recent last
let held = 0;
export class Missing extends Error {}
async function pixels(src) {
  const hit = kept.get(src.id);
  if (hit) { kept.delete(src.id); kept.set(src.id, hit); return hit; }
  if (src.light || !(src.jpeg || src.png || src.samples)) throw new Missing('missing');
  const img = src.jpeg ? await decodeJpeg(src.jpeg) : src.png ? decodePng(src.png) : raster(src.w, src.h, src.n, src.samples);
  kept.set(src.id, img); held += img.d.length;
  for (const [k, v] of kept) { if (held < 3.5e8 || kept.size < 2) break; kept.delete(k); held -= v.d.length; }
  return img;
}
export const forget = () => { kept.clear(); held = 0; };

/** How much smaller a picture gets at a level. `least`: pixels its longer side must keep, for books that show pictures at their own size. */
const scaleOf = (src, p) => (src.fixed ? 1 : Math.min(1, Math.max(p.dpi / src.dpi, (src.least ?? 0) / Math.max(src.w, src.h))));

/** Facts that do not depend on the level. */
export async function studyPicture(src) {
  const img = await pixels(src), t = character(img), alpha = !!src.png && img.n === 4;
  return { ...t, alpha, written: img.n < 4 && !src.mask && !src.plain && src.layers !== false && src.page > 0.2 && !(t.graphic && !src.jpeg) ? looksWritten(img).written : false, grey: img.n === 3 && isGrey(img, 6), greyish: img.n === 3 && isGrey(img, 14) };
}

/**
 * src: { id, w, h, n, jpeg | samples, dpi, mask, page, fixed, study, quality, layers: false to forbid splitting }
 * Returns { kind: 'jpeg'|'rows'|'palette'|'ink'|'layers', w, h, n, size, ... } or null to keep what is there.
 */
export async function encodePicture(src, p) {
  let img = src.fresh ? raster(src.w, src.h, src.n, src.samples) : await pixels(src);
  const s = scaleOf(src, p), { study } = src;
  const grey = !src.plain && !study.alpha && (study.grey || (p.level >= 6 && study.greyish));
  let best = null;
  const offer = (c, bias = 1) => { if (c && (!best || c.size * bias < best.size * best.bias)) best = { ...c, bias }; };

  if (study.written && p.ink && src.layers !== false && src.dpi > 90) {
    const page = grey ? toGray(img) : img;
    const tone = p.level >= 11 ? 12 : p.level >= 8 ? 18 : 25, ink0 = Math.min(p.ink, src.dpi);
    let L = layers(page, src.dpi, { ink: ink0, paper: p.paper, tone });
    if (!p.paper && L.pictures > 0.002) L = layers(page, src.dpi, { ink: ink0, paper: 36, tone });
    if (L.pictures < 0.6 && L.mask.count > 40) {
      const ink = encodeJbig2(L.mask.bits, L.mask.w, L.mask.h), pq = L.pictures > 0.002 ? Math.min(75, p.pq + 6) : p.pq;
      const back = await encodeJpeg(L.back, { q: pq });
      let colour = null;
      if (L.colour) { const { bits, row, raw } = packIndexes(L.colour.idx, L.colour.w, L.colour.h, L.colour.count); colour = { w: L.colour.w, h: L.colour.h, bits, row, pal: L.colour.pal, count: L.colour.count, raw: packRows(raw, row, L.colour.h, 1, { filter: false }) }; }
      return { kind: 'layers', w: src.w, h: src.h, n: page.n, size: ink.length + back.length + (colour?.raw.length ?? 0) + 420, ink: { w: L.mask.w, h: L.mask.h, raw: ink }, back: { w: L.back.w, h: L.back.h, raw: back }, colour, tint: L.tint };
    }
  }

  // Screenshots and charts turn fuzzy sooner than photos, so they keep more of their pixels
  const scale = p.as ?? (study.graphic ? Math.min(1, s * 1.35) : s); // `as`: the pixels were scaled before they got here
  if (scale < 0.9 && !p.as) img = resize(img, small(img.w * scale), small(img.h * scale), study.alpha);
  if (grey) img = toGray(img);
  const { w, h, n } = img, q = Math.min(p.q, src.quality ? Math.max(20, src.quality) : 100);

  if (!src.jpeg || (study.graphic && study.flatness > 0.8)) {
    const near = study.colours <= 256 && scale >= 0.9 && !src.mask;
    if (!src.mask && !src.plain && (n < 4 || study.alpha) && (near || ((study.graphic || study.alpha) && p.level >= (study.alpha ? 2 : 4)))) {
      const count = near ? 256 : p.level >= 11 ? 48 : p.level >= 8 ? 96 : 256, z = quantize(img, count, { dither: study.flatness > 0.6 ? 0 : 0.5 }), { bits, row, raw } = packIndexes(z.idx, w, h, z.count), body = packRows(raw, row, h, 1, { filter: false });
      offer({ kind: 'palette', w, h, n, bits, row, pal: z.pal, count: z.count, raw: body, size: body.length + z.pal.length + 60 }, 0.75);
    }
    if (!src.jpeg) { const body = packRows(img.d, w * n, h, n); offer({ kind: 'rows', w, h, n, raw: body, size: body.length }, src.mask ? 0.5 : study.graphic ? 0.6 : 0.95); }
  }
  if (!(src.mask && p.level < 4) && !study.alpha) {
    const raw = await encodeJpeg(img, { q: src.mask ? Math.min(92, q + 18) : study.graphic ? Math.min(94, q + 8) : q, sharp: study.graphic && p.level < 9, quick: p.quick });
    offer({ kind: 'jpeg', w, h, n, raw, size: raw.length });
  }
  return best;
}

/**
 * A patchwork taken from all over a big picture, already scaled by `k`, for quick size estimates.
 * Every patch is scaled on its own and lands on a multiple of 16 pixels, so the seams cost a JPEG nothing.
 * `share` is how much of the finished picture it stands for. `target` is how many original pixels to look at.
 */
export function patchwork(img, target = 1e6, k = 1) {
  const { w, h, n, d } = img, T = 192, S = Math.round(T / k), cols = Math.floor(w / S), rows = Math.floor(h / S), all = cols * rows, want = Math.max(6, Math.round(target / (S * S)));
  if (all <= want * 1.7) { const out = k < 1 ? resize(img, small(w * k), small(h * k), n === 4) : img; return { ...out, share: 1 }; }
  const cw = Math.max(1, Math.round(Math.sqrt(want))), ch = Math.max(1, Math.floor(want / cw)), n2 = cw * ch, o = new Uint8Array(cw * T * ch * T * n);
  for (let t = 0; t < n2; t++) {
    const at = Math.floor(((t + 0.5) * all) / n2), sx = (at % cols) * S, sy = Math.floor(at / cols) * S, dx = (t % cw) * T, dy = Math.floor(t / cw) * T;
    let tile = new Uint8Array(S * S * n);
    for (let y = 0; y < S; y++) tile.set(d.subarray(((sy + y) * w + sx) * n, ((sy + y) * w + sx + S) * n), y * S * n);
    if (S !== T) tile = resize(raster(S, S, n, tile), T, T, n === 4).d;
    for (let y = 0; y < T; y++) o.set(tile.subarray(y * T * n, (y + 1) * T * n), ((dy + y) * cw * T + dx) * n);
  }
  return { ...raster(cw * T, ch * T, n, o), share: (n2 * T * T) / (w * k * (h * k)) };
}

async function swatch(src, k) {
  const id = `${src.id}~${k.toFixed(3)}`, hit = kept.get(id);
  if (hit) return hit;
  const img = await pixels(src), r = patchwork(img, src.study?.alpha ? 6e5 : 1.2e6, k);
  if (r.d !== img.d) { kept.set(id, r); held += r.d.length; }
  return r;
}

/** Names the method `encodePicture` uses at a level. Sizes change smoothly within one method and jump between two. */
export function manner(src, p) {
  const { study } = src, s = scaleOf(src, p), l = p.level;
  if (study.written && p.ink && src.layers !== false && src.dpi > 90) return `split${l >= 11 ? 3 : l >= 8 ? 2 : 1}`;
  const picky = study.graphic || study.alpha;
  return `${(study.graphic ? Math.min(1, s * 1.35) : s) < 0.9 ? 'small' : 'full'}${l >= 6 && study.greyish ? 'g' : ''}${picky ? (l >= 11 ? 4 : l >= 9 ? 3 : l >= 8 ? 2 : l >= 4 ? 1 : 0) : ''}`;
}

/** Roughly how many bytes `encodePicture` would return, at a fraction of the work. */
export async function estimatePicture(src, p) {
  const { study } = src, grey = !src.plain && (study.grey || (p.level >= 6 && study.greyish)), s = scaleOf(src, p);
  if (study.written && p.ink && src.layers !== false && src.dpi > 90) { // three strips: top, middle and bottom of the page
    const img = await pixels(src), row = img.w * img.n, each = Math.max(48, Math.min(Math.floor(img.h / 3), Math.floor((img.h * 0.08) / 16) * 16)), o = new Uint8Array(row * each * 3);
    [0.12, 0.44, 0.76].forEach((at, i) => { const y = Math.min(img.h - each, Math.floor(img.h * at)); o.set(img.d.subarray(y * row, (y + each) * row), i * each * row); });
    const band = raster(img.w, each * 3, img.n, o), L = layers(grey ? toGray(band) : band, src.dpi, { ink: Math.min(p.ink, src.dpi), paper: p.paper || 30 });
    return (encodeJbig2(L.mask.bits, L.mask.w, L.mask.h).length + (await encodeJpeg(L.back, { q: p.pq })).length - 600) / (band.h / img.h) + 1000 + (L.colour ? 900 : 0);
  }
  const scale = study.graphic ? Math.min(1, s * 1.35) : s, k = scale < 0.9 ? scale : 1, m = await swatch(src, k), whole = src.w * src.h * k * k;
  if (study.alpha || (!src.jpeg && study.graphic)) return ((await encodePicture({ ...src, id: `${src.id}~~`, w: m.w, h: m.h, n: m.n, samples: m.d, jpeg: null, png: null, light: false, fresh: true }, { ...p, as: scale, quick: true }))?.size ?? whole) / m.share;
  const q = Math.min(p.q, src.quality ? Math.max(20, src.quality) : 100), size = (await encodeJpeg(grey ? toGray(m) : m, { q: src.mask ? Math.min(92, q + 18) : study.graphic ? Math.min(94, q + 8) : q, sharp: study.graphic && p.level < 9, quick: true })).length;
  return (size - 500) / m.share * 0.96 + 500; // the header does not grow with the picture
}

/** Black and white picture: `samples` holds one byte per pixel, 0 or 1. */
export function encodeInk(src, p) {
  let { w, h, samples } = src;
  const cap = p ? (p.level >= 12 ? 160 : p.level >= 9 ? 200 : p.level >= 6 ? 300 : 0) : 0;
  if (cap && src.dpi > cap * 1.15 && !src.fixed) {
    const s = cap / src.dpi, W = small(w * s), H = small(h * s), g = resize(raster(w, h, 1, samples.map((v) => (v ? 255 : 0))), W, H);
    samples = g.d.map((v) => (v > 118 ? 1 : 0)); w = W; h = H;
  }
  const raw = encodeJbig2(samples.map((v) => 1 - v), w, h);
  return { kind: 'ink', w, h, n: 1, raw, size: raw.length };
}

export { jpegInfo };
