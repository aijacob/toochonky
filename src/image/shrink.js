// A single photo or screenshot, made to fit. Lossless savings first, then a little less quality,
// then fewer pixels, always in the order you would notice last.
import { concat, crc32, fromLatin1, latin1, view } from '../bytes.js';
import { decodeJpeg, encodeJpeg, iccOf, jpegInfo, stripJpeg, withIcc } from '../raster/jpeg.js';
import { decodePng, dressPng, encodePalettePng, encodePng, pngExtras, pngInfo } from '../raster/png.js';
import { converter, isPlain, mixInk, spaceOf } from '../raster/icc.js';
import { quantize } from '../raster/quantize.js';
import { character, fitWithin, isGrey, raster, resize, toGray } from '../raster/resample.js';
import { likeness } from '../raster/metrics.js';
import { patchwork } from '../raster/picture.js';
import { decodeWebp, dressWebp, encodeWebp, webpExtras, webpInfo } from './webp.js';
import { decodeHeic, heicIcc } from './heic.js';
import { bmpInfo, decodeBmp } from './bmp.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

export function imageInfo(b) {
  const j = jpegInfo(b); if (j) return { ...j, type: 'jpg' };
  const p = pngInfo(b); if (p) return { ...p, colour: p.type, type: 'png' };
  const w = webpInfo(b); if (w) return { ...w, type: 'webp' };
  const m = bmpInfo(b); if (m) return { ...m, type: 'bmp', extra: 0 };
  if (latin1(b, 4, 8) === 'ftyp') { const brand = latin1(b, 8, 40); if (/hei[cxms]|hevc|mif1|msf1/.test(brand) && !/avif/.test(brand)) return { type: 'heic', w: 0, h: 0, extra: 0 }; if (/avi[fs]/.test(brand)) return { type: 'avif', w: 0, h: 0, extra: 0 }; }
  return null;
}

/** Turn pixels the way the camera was held. */
export function turn(img, o) {
  if (o < 2 || o > 8) return img;
  const { w, h, n, d } = img, W = o > 4 ? h : w, H = o > 4 ? w : h, out = new Uint8Array(d.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sx = x, sy = y;
    if (o === 2) sx = w - 1 - x; else if (o === 3) { sx = w - 1 - x; sy = h - 1 - y; } else if (o === 4) sy = h - 1 - y; else if (o === 5) { sx = y; sy = x; } else if (o === 6) { sx = y; sy = h - 1 - x; } else if (o === 7) { sx = w - 1 - y; sy = h - 1 - x; } else if (o === 8) { sx = w - 1 - y; sy = x; }
    const p = (sy * w + sx) * n, q = (y * W + x) * n;
    for (let c = 0; c < n; c++) out[q + c] = d[p + c];
  }
  return raster(W, H, n, out);
}

/** Steps down for photos: most megapixels kept, quality. */
const PHOTO = [[1e9, 92], [1e9, 88], [40, 86], [24, 84], [16, 82], [12, 80], [10, 77], [8, 74], [6.5, 72], [5, 70], [4, 68], [3.2, 66], [2.5, 64], [2, 62], [1.6, 60], [1.25, 58], [1, 56], [0.8, 54], [0.62, 52], [0.48, 50], [0.37, 48], [0.28, 46], [0.21, 43], [0.16, 40], [0.12, 37], [0.085, 34], [0.06, 30], [0.04, 26], [0.026, 22], [0.016, 18], [0.009, 14]];

/** Shrinking a photo by a hair only blurs it, so up to a fifth it keeps its size and gives up a little quality instead. */
const step = (img, i) => { const k = Math.min(1, Math.sqrt((PHOTO[i][0] * 1e6) / (img.w * img.h))), q = PHOTO[i][1]; return k > 0.8 ? { k: 1, q: Math.round(q - (1 - k) * 30) } : { k, q }; };
const scaled = (img, k) => (k === 1 ? img : resize(img, ...fitWithin(img.w, img.h, k), img.n === 4));

/**
 * Find the gentlest step that fits, then use up what is left of the allowance with better quality.
 * A patchwork of the picture predicts the sizes; full-size tries confirm and correct the prediction.
 */
async function descend(img, room, encode, onProgress) {
  const last = PHOTO.length - 1, patches = new Map(), patch = (k) => { if (!patches.has(k)) patches.set(k, patchwork(img, 1.2e6, k)); return patches.get(k); };
  const guesses = new Map(), sizes = new Map();
  const about = async (k, q) => {
    const key = `${k}:${q}`;
    if (!guesses.has(key)) { const m = patch(k); guesses.set(key, (await encode(m, q, m.d !== img.d)).length / m.share); }
    return guesses.get(key);
  };
  let off = 1, best = null, r = null, big = null; // off: how far the prediction was from the truth
  const seen = (k) => { if (!sizes.has(k)) sizes.set(k, { good: 0, bad: 95, off: 0 }); return sizes.get(k); };
  for (let t = 0; t < 6; t++) {
    const fits = async (k, q) => q < seen(k).bad && (q <= seen(k).good || (await about(k, q)) * (seen(k).off || off) <= room);
    let lo = 0, hi = last;
    while (lo < hi) { const c = (lo + hi) >> 1, s = step(img, c); if (await fits(s.k, s.q)) hi = c; else lo = c + 1; }
    const s = step(img, lo);
    let q = s.q;
    for (const up of [16, 8, 4, 2, 1]) if (q + up <= 94 && await fits(s.k, q + up)) q += up;
    if (q <= seen(s.k).good || q >= seen(s.k).bad) break; // nothing left to try
    if (big?.k !== s.k) big = { k: s.k, img: scaled(img, s.k) };
    onProgress({ step: 'squeeze', done: t, total: 4, level: lo }); await tick();
    r = { i: s.k === 1 && q >= 88 ? 1 : lo, q, k: s.k, w: big.img.w, h: big.img.h, bytes: await encode(big.img, q) };
    const ok = r.bytes.length <= room, mark = seen(s.k);
    if (ok) mark.good = Math.max(mark.good, q); else mark.bad = Math.min(mark.bad, q);
    off = mark.off = (r.bytes.length / (await about(s.k, q))) * (ok ? 1 : 1.004);
    if (ok && (!best || r.k > best.k || (r.k === best.k && q > best.q))) best = r;
    if (ok && (r.bytes.length > room * 0.92 || q >= 94 || t > 2)) break;
  }
  return best ? { ...best, fits: true } : { ...r, fits: false };
}

/**
 * PNG can get smaller two ways: fewer colours or fewer pixels. Which one hurts less depends on the picture,
 * so a patchwork of it is tried both ways first.
 */
async function descendPng(img, room, looks, onProgress) {
  const dither = looks.flatness > 0.6 ? 0 : 0.5, sizeOf = (k) => (k > 0.985 ? [img.w, img.h] : fitWithin(img.w, img.h, k)), alpha = img.n === 4;
  const make = (src, colours, k) => { const r = k < 0.985 ? resize(src, ...fitWithin(src.w, src.h, k), alpha) : src; return { w: r.w, h: r.h, bytes: encodePalettePng(r.w, r.h, r.n, quantize(r, colours, { dither })) }; };
  const flat = looks.flatness > 0.6 && img.w * img.h < 6e6, m = flat ? { ...img, share: 1 } : patchwork(img, 4e5), side = Math.min(1, 900 / Math.max(img.w, img.h)) * Math.max(m.w, m.h), base = m.n === 4 ? flatten(m) : m, plans = [];
  for (const colours of flat ? [256, 48, 16] : [256, 128, 64, 32, 16]) {
    let lo = 1, hi = 14, best = null; // each step keeps 86% of the width and height
    const all = make(m, colours, 1); // sharp edges pack best untouched, so full size gets the first try
    if ((all.bytes.length * 1.02) / m.share <= room) { best = { colours, k: 1, ...all }; lo = 15; }
    while (lo <= hi) { const i = (lo + hi) >> 1, r = make(m, colours, 0.86 ** i); if ((r.bytes.length * 1.02) / m.share <= room) { best = { colours, k: 0.86 ** i, ...r }; hi = i - 1; } else lo = i + 1; }
    if (!best) continue;
    const d = decodePng(best.bytes);
    best.like = likeness(base, d.n === 4 ? flatten(d) : d, side);
    plans.push(best);
    onProgress({ step: 'squeeze', done: plans.length, total: 5 }); await tick();
  }
  plans.sort((a, b) => b.like - a.like);
  const plan = plans.find((p) => p.like > plans[0].like - 0.002 && p.colours > plans[0].colours) ?? plans[0] ?? { colours: 16, k: 0.12 };
  let k = plan.k, best = null, last = null;
  for (let i = 0; i < 7; i++) {
    const r = { ...make(img, plan.colours, k), colours: plan.colours, i: 1 + Math.round((1 - k) * 20) + (256 / plan.colours > 2 ? 2 : 0) };
    last = r;
    onProgress({ step: 'squeeze', done: i, total: 7 }); await tick();
    const off = Math.sqrt(room / r.bytes.length);
    if (r.bytes.length <= room) { if (!best || r.w > best.w) best = r; if (k > 0.985 || off < 1.06 || i > 3) break; k = Math.min(1, k * Math.min(1.3, off * 0.98)); if (best && sizeOf(k)[0] <= best.w) break; } else { const next = Math.max(4 / Math.min(img.w, img.h), k * Math.min(0.97, off * 0.97)); if (best && sizeOf(next)[0] <= best.w) break; if (next === k) break; k = next; }
  }
  return best ? { ...best, fits: true } : { ...last, fits: false };
}

/** Some forms ask for at least so many KB. Padding adds weight without changing a pixel. */
export function pad(b, type, min) {
  const need = min - b.length;
  if (need <= 0) return b;
  if (type === 'jpg') { const parts = [b.subarray(0, 2)]; for (let left = need; left > 0;) { const n = Math.max(4, Math.min(65535, left)); const seg = new Uint8Array(n).fill(32); seg.set([0xff, 0xfe, (n - 2) >> 8, (n - 2) & 255]); parts.push(seg); left -= n; } return concat([...parts, b.subarray(2)]); }
  if (type === 'png') { const n = Math.max(0, need - 12), c = new Uint8Array(n + 12).fill(32), v = view(c), at = 33; v.setUint32(0, n); c.set(fromLatin1('paDd'), 4); v.setUint32(n + 8, crc32(c.subarray(4, n + 8))); return concat([b.subarray(0, at), c, b.subarray(at)]); }
  return b;
}

export async function decodeAny(b, info = imageInfo(b), foreign = null) {
  try { return await decode(b, info, foreign); } catch (e) {
    if (e?.code || e instanceof ReferenceError) throw e;
    if (e instanceof RangeError && /alloc|length|size/i.test(e.message)) throw Object.assign(new Error('This picture needs more memory than there is here.'), { code: 'too-big' });
    throw Object.assign(new Error('This picture is damaged. Part of it cannot be read.', { cause: e }), { code: 'damaged' });
  }
}
/** `icc`: the colour profile, if it makes a difference. `up`: a note about which way is up that has not been followed yet. */
async function decode(b, info, foreign) {
  if (info.type === 'jpg') {
    const icc = iccOf(b), raw = await decodeJpeg(b, info), flip = info.adobe !== null; // Adobe programs store print colours upside down
    if (raw.n === 4) return { img: turn((icc && spaceOf(icc) === 'CMYK' && converter(icc)?.(raw, flip)) || mixInk(raw, flip), info.orientation), icc: null, print: true };
    return { img: turn(raw, info.orientation), icc };
  }
  if (info.type === 'png') return { img: decodePng(b), ...pngExtras(b, info) };
  if (info.type === 'webp') return { img: await decodeWebp(b), ...webpExtras(b) };
  if (info.type === 'bmp') return { img: decodeBmp(b), icc: null };
  if (info.type === 'heic') { const icc = heicIcc(b); return { img: await decodeHeic(b), icc: icc && !isPlain(icc) ? icc : null }; }
  if (foreign) return { img: await foreign(b), icc: null };
  throw Object.assign(new Error('This kind of picture cannot be opened here'), { code: 'unsupported' });
}

/**
 * Returns { bytes, type, fits, w, h, before: {w,h}, like, how }.
 * opts: max, min, to ('jpg' | 'png' | 'webp'), keep (never switch file type), gentle (no limit: just take out what nobody sees)
 */
export async function shrinkImage(input, { max, min = 0, to, keep = false, onProgress = () => {}, foreign } = {}) {
  const info = imageInfo(input);
  onProgress({ step: 'open', done: 0, total: 1 });
  if (info.animated) throw Object.assign(new Error(info.type === 'png' ? 'Animated PNG files are not supported yet.' : 'Animated WebP files are not supported yet.'), { code: 'unsupported' });
  const got = await decodeAny(input, info, foreign), notes = [], native = ['jpg', 'png', 'webp'].includes(info.type), looks = character(got.img), want = to ?? (native ? info.type : looks.graphic && info.type === 'bmp' ? 'png' : 'jpg');
  let { img, icc, up = 1, notes: hints = [] } = got;
  if (want === 'jpg' && up > 1) { img = turn(img, up); up = 1; } // some programs miss that note in a PNG or WebP, none does in a JPG
  const was = { w: img.w, h: img.h }, roomy = max ? max - 60 : Infinity;
  if (got.print) notes.push('print');
  const done = (r, type) => { const bytes = min ? pad(r.bytes, type, min) : r.bytes; return { kind: 'image', type, from: info.type, before: input.length, after: bytes.length, bytes, fits: !max || bytes.length <= max, short: min && bytes.length < min, w: r.w, h: r.h, was, like: r.like ?? 1, level: r.i ?? 0, notes, extra: (info.extra ?? 0) - (info.icc ?? 0) }; };

  // Nothing you could see: camera data out, better packing
  const free = [];
  if (want === info.type && !got.print) {
    if (want === 'jpg') free.push({ bytes: stripJpeg(input, { keepIcc: true, orientation: info.orientation }), w: img.w, h: img.h, i: 0 });
    if (want === 'png') { const z = quantize(img, 256); free.push({ bytes: dressPng(z.exact ? encodePalettePng(img.w, img.h, img.n, z) : encodePng(img), { icc: icc && spaceOf(icc) === 'RGB' ? icc : null, up, notes: hints }), w: img.w, h: img.h, i: 0 }); }
  }
  free.sort((a, b) => a.bytes.length - b.bytes.length);
  if (free[0] && max && free[0].bytes.length <= max) return done(free[0].bytes.length < input.length ? free[0] : { ...free[0], bytes: input }, want);

  // A profile that is heavy for this limit, or made for grey, is worked into the colours instead of carried along
  if (icc && (spaceOf(icc) !== 'RGB' || icc.length > Math.max(700, Math.min(roomy, 1e6) * 0.04))) { img = converter(icc)?.(img) ?? img; icc = null; hints = []; }
  const extras = { icc, up, notes: hints }, flat = img.n === 4 ? flatten(img) : img, grey = flat.n === 3 && isGrey(flat, 4) ? toGray(flat) : flat, sharp = looks.graphic;
  const tail = (want === 'jpg' ? withIcc(new Uint8Array(4), icc).length - 4 : want === 'png' ? dressPng(new Uint8Array(40), extras).length - 40 : icc || up > 1 ? (icc?.length ?? 0) + 90 : 0), room = roomy - tail;
  const dress = (r, type) => ({ ...r, bytes: type === 'jpg' ? withIcc(r.bytes, grey.n === 1 ? null : icc) : type === 'png' ? dressPng(r.bytes, extras) : dressWebp(r.bytes, extras, r.w, r.h) });
  const jpg = (r, q, quick) => encodeJpeg(r, { q: Math.min(94, q + (sharp ? 4 : 0)), sharp: sharp && !quick && q > 62, quick });
  const judge = (r, decode) => decode.then((d) => ({ ...r, like: likeness(flat, d) }));
  if (!max) { // no limit given: stop well before anyone would notice
    const r = want === 'png' ? { ...(() => { const z = quantize(img, 256, { dither: looks.flatness > 0.6 ? 0 : 0.75 }); return { bytes: encodePalettePng(img.w, img.h, img.n, z), w: img.w, h: img.h }; })() } : { bytes: want === 'webp' ? await encodeWebp(img, { q: 84 }) : await jpg(grey, 82), w: img.w, h: img.h };
    const pick = [{ ...dress(r, want), lossy: true }, ...free].sort((a, b) => a.bytes.length - b.bytes.length)[0];
    if (pick.bytes.length >= input.length * 0.97 && want === info.type) return done({ bytes: input, w: img.w, h: img.h }, want);
    if (!pick.lossy) return done(pick, want);
    const seen = want === 'jpg' ? await decodeJpeg(pick.bytes) : want === 'webp' ? await decodeWebp(pick.bytes) : decodePng(pick.bytes);
    return done({ ...pick, i: 1, like: likeness(flat, seen.n === 4 ? flatten(seen) : seen) }, want);
  }
  if (want === 'webp') { const r = await descend(img, room, (x, q, quick) => encodeWebp(x, { q, quick }), onProgress); return done(dress(await judge(r, decodeWebp(r.bytes).then((d) => (d.n === 4 ? flatten(d) : d))), 'webp'), 'webp'); }
  if (want === 'jpg') { if (img.n === 4) notes.push('flattened'); const r = await descend(grey, room, jpg, onProgress); return done(dress(await judge(r, decodeJpeg(r.bytes)), 'jpg'), 'jpg'); }
  const p = await descendPng(img, room, looks, onProgress), P = await judge(p, Promise.resolve(decodePng(p.bytes)).then((d) => (d.n === 4 ? flatten(d) : d)));
  if (to === 'png' || keep || img.n === 4 || (P.fits && P.like > 0.965)) return done(dress(P, 'png'), 'png');
  // A photo saved as PNG has to give up a lot to get small. As a JPG it keeps nearly everything.
  const j = await descend(turn(grey, up), roomy - (withIcc(new Uint8Array(4), icc).length - 4), jpg, onProgress), J = await judge(j, decodeJpeg(j.bytes).then((d) => turn(d, [0, 1, 2, 3, 4, 5, 8, 7, 6][up])));
  if (J.fits && (!P.fits || J.like > P.like + 0.01 || J.w > P.w * 1.2)) { notes.push('png-to-jpg'); return done(dress(J, 'jpg'), 'jpg'); }
  return done(dress(P, 'png'), 'png');
}

/** Put a see-through picture on white. */
export function flatten({ w, h, d }) {
  const o = new Uint8Array(w * h * 3);
  for (let i = 0, p = 0; i < o.length; i += 3, p += 4) { const a = d[p + 3], b = 255 * (255 - a); o[i] = (d[p] * a + b) / 255; o[i + 1] = (d[p + 1] * a + b) / 255; o[i + 2] = (d[p + 2] * a + b) / 255; }
  return raster(w, h, 3, o);
}
