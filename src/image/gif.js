// Animated GIFs. Frames are decoded, then rebuilt with one shared palette, only the changed part of each
// frame, and a packer that may swap a colour for a near twin when that makes a longer run.
import { concat, latin1, view } from '../bytes.js';
import { fitWithin, raster, resize } from '../raster/resample.js';
import { quantize } from '../raster/quantize.js';

export const isGif = (b) => /^GIF8[79]a/.test(latin1(b, 0, 6));

function unpack(d, p, min, count) {
  const out = new Uint8Array(count), clear = 1 << min, end = clear + 1, prefix = new Uint16Array(4097), suffix = new Uint8Array(4097), stack = new Uint8Array(4097);
  for (let i = 0; i < clear; i++) suffix[i] = i;
  let size = min + 1, next = end + 1, old = -1, first = 0, buf = 0, bits = 0, o = 0, left = 0;
  for (;;) {
    while (bits < size) { if (!left) { left = d[p++]; if (!left) return { out, p }; } if (p >= d.length) return { out, p }; buf |= d[p++] << bits; bits += 8; left--; }
    let code = buf & ((1 << size) - 1);
    buf >>>= size; bits -= size;
    if (code === clear) { size = min + 1; next = end + 1; old = -1; continue; }
    if (code === end) break;
    let sp = 0;
    const now = code;
    if (old < 0) { if (o < count) out[o++] = suffix[code]; old = code; first = suffix[code]; continue; }
    if (code >= next) { stack[sp++] = first; code = old; }
    while (code > end && sp < 4096) { stack[sp++] = suffix[code]; code = prefix[code]; }
    first = suffix[code]; stack[sp++] = first;
    while (sp && o < count) out[o++] = stack[--sp];
    if (next < 4096) { prefix[next] = old; suffix[next] = first; next++; if (next === 1 << size && size < 12) size++; }
    old = now;
  }
  p += left;
  while (p < d.length && d[p]) p += d[p] + 1;
  return { out, p: p + 1 };
}

/** Layout of the file: { w, h, frames: [{ delay, at }], loop }. Pixels are decoded one frame at a time by `play`. */
export function gifInfo(b) {
  const v = view(b), w = v.getUint16(6, true), h = v.getUint16(8, true), frames = [];
  let p = 13, loop = null, gct = null, extra = 0;
  if (b[10] & 128) { const n = 3 << ((b[10] & 7) + 1); gct = b.subarray(p, p + n); p += n; }
  let ctl = { delay: 10, dispose: 0, clear: -1 };
  while (p < b.length && b[p] !== 0x3b) {
    if (b[p] === 0x21) {
      const type = b[p + 1], s = p;
      p += 2;
      if (type === 0xf9) ctl = { delay: v.getUint16(p + 2, true), dispose: (b[p + 1] >> 2) & 7, clear: b[p + 1] & 1 ? b[p + 4] : -1 };
      else if (type === 0xff && latin1(b, p + 1, p + 9) === 'NETSCAPE') loop = v.getUint16(p + 14, true);
      while (b[p] && p < b.length) p += b[p] + 1;
      p++;
      if (type === 0xfe || (type === 0xff && loop === null)) extra += p - s;
    } else if (b[p] === 0x2c) {
      const f = { ...ctl, x: v.getUint16(p + 1, true), y: v.getUint16(p + 3, true), w: v.getUint16(p + 5, true), h: v.getUint16(p + 7, true), lace: !!(b[p + 9] & 64), pal: gct, at: 0 };
      const flags = b[p + 9];
      p += 10;
      if (flags & 128) { const n = 3 << ((flags & 7) + 1); f.pal = b.subarray(p, p + n); p += n; }
      f.at = p;
      p++;
      while (b[p] && p < b.length) p += b[p] + 1;
      p++;
      if (f.w && f.h && f.pal) frames.push(f);
      ctl = { delay: 10, dispose: 0, clear: -1 };
    } else break;
  }
  if (!w || !h || !frames.length) throw Object.assign(new Error('This GIF is damaged'), { code: 'damaged' });
  return { w, h, frames, loop, extra };
}

/** Full pictures, one after the other: yields RGBA. */
export function* play(b, info) {
  const { w, h } = info, canvas = new Uint8Array(w * h * 4);
  let saved = null;
  for (const f of info.frames) {
    if (f.dispose === 3) saved = canvas.slice();
    const { out } = unpack(b, f.at + 1, b[f.at], f.w * f.h), rows = [];
    if (f.lace) for (const [s, d] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let y = s; y < f.h; y += d) rows.push(y);
    for (let r = 0, i = 0; r < f.h; r++) { const y = f.y + (f.lace ? rows[r] : r); for (let x = 0; x < f.w; x++, i++) { const c = out[i], X = f.x + x; if (c === f.clear || X >= w || y >= h) continue; const p = (y * w + X) * 4; canvas[p] = f.pal[c * 3]; canvas[p + 1] = f.pal[c * 3 + 1]; canvas[p + 2] = f.pal[c * 3 + 2]; canvas[p + 3] = 255; } }
    yield canvas.slice();
    if (f.dispose === 2) for (let y = f.y; y < Math.min(h, f.y + f.h); y++) canvas.fill(0, (y * w + f.x) * 4, (y * w + Math.min(w, f.x + f.w)) * 4);
    else if (f.dispose === 3 && saved) canvas.set(saved);
  }
}

/** LZW. `near[c]` lists colours that may stand in for c, closest first. */
function pack(idx, min, near) {
  const clear = 1 << min, end = clear + 1, out = [];
  let size = min + 1, next = end + 1, buf = 0, bits = 0, block = new Uint8Array(256), n = 0;
  let kids = new Map();
  const byte = (x) => { block[++n] = x; if (n === 255) { block[0] = 255; out.push(block); block = new Uint8Array(256); n = 0; } };
  const put = (c) => { buf |= c << bits; bits += size; while (bits >= 8) { byte(buf & 255); buf >>>= 8; bits -= 8; } };
  put(clear);
  let cur = idx[0];
  for (let i = 1; i < idx.length; i++) {
    const c = idx[i];
    let hit = kids.get(cur * 256 + c);
    if (hit === undefined && near) for (const t of near[c]) { hit = kids.get(cur * 256 + t); if (hit !== undefined) break; }
    if (hit !== undefined) { cur = hit; continue; }
    put(cur);
    if (next < 4096) { kids.set(cur * 256 + c, next); if (next === 1 << size && size < 12) size++; next++; } else { put(clear); kids = new Map(); size = min + 1; next = end + 1; }
    cur = c;
  }
  put(cur); put(end);
  if (bits > 0) byte(buf & 255);
  if (n) { block[0] = n; out.push(block.subarray(0, n + 1)); }
  return concat([Uint8Array.of(min), ...out, Uint8Array.of(0)]);
}

const u16 = (x) => [x & 255, (x >> 8) & 255];

/** `frames`: [{ rgba, delay }] all w x h. */
function build(frames, w, h, loop, { colours, lossy, still }) {
  // One palette for the whole clip, learned from a handful of frames
  const pick = frames.length <= 6 ? frames : Array.from({ length: 6 }, (_, i) => frames[Math.floor((i * (frames.length - 1)) / 5)]), per = Math.min(w * h, Math.floor(6e5 / pick.length)), step = Math.max(1, Math.floor((w * h) / per)), seen = [];
  for (const f of pick) for (let p = 0; p < w * h; p += step) if (f.rgba[p * 4 + 3] > 127) seen.push(f.rgba[p * 4], f.rgba[p * 4 + 1], f.rgba[p * 4 + 2]);
  const q = quantize(raster(seen.length / 3, 1, 3, Uint8Array.from(seen)), colours - 1, { dither: 0 }), pal = q.pal, count = q.count, clear = count, bits = Math.max(2, Math.ceil(Math.log2(count + 1)));
  const lut = new Int16Array(32768).fill(-1), find = (r, g, b) => { const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3); if (lut[k] >= 0) return lut[k]; let best = 0, bd = 1e9; for (let i = 0; i < count; i++) { const x = r - pal[i * 3], y = g - pal[i * 3 + 1], z = b - pal[i * 3 + 2], e = x * x * 2 + y * y * 4 + z * z; if (e < bd) { bd = e; best = i; } } return (lut[k] = best); };
  const near = lossy ? Array.from({ length: count + 1 }, (_, i) => (i === count ? [] : [...Array(count).keys()].filter((j) => j !== i).map((j) => [j, (pal[i * 3] - pal[j * 3]) ** 2 * 2 + (pal[i * 3 + 1] - pal[j * 3 + 1]) ** 2 * 4 + (pal[i * 3 + 2] - pal[j * 3 + 2]) ** 2]).filter(([, e]) => e < lossy * lossy).sort((a, b) => a[1] - b[1]).slice(0, 10).map(([j]) => j))) : null;
  const table = new Uint8Array(3 << bits);
  table.set(pal);
  const parts = [Uint8Array.of(0x47, 0x49, 0x46, 0x38, 0x39, 0x61, ...u16(w), ...u16(h), 0x80 | ((bits - 1) << 4) | (bits - 1), 0, 0), table];
  if (loop !== null && frames.length > 1) parts.push(Uint8Array.of(0x21, 0xff, 11, 78, 69, 84, 83, 67, 65, 80, 69, 50, 46, 48, 3, 1, ...u16(loop), 0));
  const see = frames.some((f) => { for (let p = 3; p < f.rgba.length; p += 4) if (f.rgba[p] < 128) return true; return false; });
  let shown = null; // what is on screen before this frame, as real colours
  const flush = [];
  frames.forEach((f, fi) => {
    const { rgba } = f, idx = new Uint8Array(w * h);
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0, i = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, i++, p += 4) {
      const solid = rgba[p + 3] > 127;
      if (!solid) { idx[i] = clear; continue; }
      if (shown && !see && Math.abs(rgba[p] - shown[p]) <= still && Math.abs(rgba[p + 1] - shown[p + 1]) <= still && Math.abs(rgba[p + 2] - shown[p + 2]) <= still) { idx[i] = clear; continue; }
      idx[i] = find(rgba[p], rgba[p + 1], rgba[p + 2]);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < 0 && fi) { flush[flush.length - 1].delay += f.delay; return; } // nothing moved: show the last one longer
    if (x1 < 0 || see) { x0 = 0; y0 = 0; x1 = w - 1; y1 = h - 1; }
    if (!shown) shown = rgba.slice(); else for (let i = 0, p = 0; i < idx.length; i++, p += 4) if (idx[i] !== clear) { shown[p] = rgba[p]; shown[p + 1] = rgba[p + 1]; shown[p + 2] = rgba[p + 2]; }
    const W = x1 - x0 + 1, H = y1 - y0 + 1, cut = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) cut.set(idx.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + W), y * W);
    flush.push({ x: x0, y: y0, w: W, h: H, delay: f.delay, body: pack(cut, bits, near) });
  });
  for (const f of flush) parts.push(Uint8Array.of(0x21, 0xf9, 4, ((see ? 2 : 1) << 2) | 1, ...u16(Math.min(65535, f.delay)), clear, 0, 0x2c, ...u16(f.x), ...u16(f.y), ...u16(f.w), ...u16(f.h), 0), f.body);
  parts.push(Uint8Array.of(0x3b));
  return concat(parts);
}

/** Steps down: share of width and height, colours, how far a colour may drift, how many frames are kept. */
const STEPS = [[1, 256, 0, 1], [1, 256, 12, 1], [1, 160, 18, 1], [0.86, 160, 20, 1], [0.86, 128, 24, 1], [0.74, 128, 26, 1], [0.74, 96, 28, 1.5], [0.64, 96, 30, 1.5], [0.64, 64, 32, 2], [0.55, 64, 34, 2], [0.48, 64, 36, 2], [0.42, 64, 36, 2], [0.36, 48, 38, 2.5], [0.31, 48, 38, 2.5], [0.27, 32, 40, 3], [0.23, 32, 40, 3], [0.2, 32, 42, 4], [0.17, 24, 42, 4], [0.14, 16, 44, 5]];

export async function shrinkGif(input, { max, onProgress = () => {} } = {}) {
  const info = gifInfo(input), { w, h } = info, count = info.frames.length;
  if (w * h * count > 1.5e9) throw Object.assign(new Error('This GIF is too long to open here. A video would be far smaller.'), { code: 'too-big' });
  onProgress({ step: 'open', done: 0, total: 1 });
  const thin = (keep) => { // frames to keep, with their time added up
    const out = [];
    let next = 0;
    info.frames.forEach((f, i) => { const d = f.delay < 2 ? 10 : f.delay; if (i >= next - 0.001) { out.push({ i, delay: d }); next += keep; } else out[out.length - 1].delay += d; });
    return out;
  };
  const make = async (step, only = null) => {
    const [k, colours, lossy, every] = STEPS[step], [W, H] = k < 1 ? fitWithin(w, h, k) : [w, h], plan = thin(count > 8 ? every : 1), want = new Map((only ? plan.slice(...only) : plan).map((x) => [x.i, x])), frames = [], last = Math.max(...want.keys());
    let i = 0;
    for (const rgba of play(input, info)) { const f = want.get(i); if (f) frames.push({ rgba: k < 1 ? resize(raster(w, h, 4, rgba), W, H, true).d : rgba, delay: f.delay }); if (i++ >= last) break; if (i % 10 === 0) await new Promise((r) => setTimeout(r, 0)); }
    return { bytes: build(frames, W, H, info.loop, { colours, lossy, still: step ? 4 + step * 0.6 : 0 }), w: W, h: H, frames: plan.length, used: frames.length };
  };
  const done = (r, step, fits = true) => ({ kind: 'gif', type: 'gif', before: input.length, after: r.bytes.length, bytes: r.bytes, fits, level: step, w: r.w, h: r.h, was: { w, h, frames: count }, frames: r.frames });
  const zero = await make(0), clean = zero.bytes.length < input.length ? zero : { ...zero, bytes: input };
  if (!max) { const one = await make(1); return one.bytes.length < clean.bytes.length ? done(one, 1) : done(clean, 0); }
  if (clean.bytes.length <= max) return done(clean, 0);
  // A short run from the middle predicts the whole clip
  const sample = async (s) => { const n = thin(count > 8 ? STEPS[s][3] : 1).length; if (n <= 14) return (await make(s)).bytes.length; const from = Math.floor(n / 2) - 5, r = await make(s, [from, from + 11]), solo = await make(s, [from, from + 1]); return solo.bytes.length + ((r.bytes.length - solo.bytes.length) / 10) * (n - 1); };
  let lo = 1, hi = STEPS.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; onProgress({ step: 'squeeze', done: 0, total: 1, level: m }); if (await sample(m) <= max) hi = m; else lo = m + 1; }
  let r = await make(lo), s = lo, best = null;
  if (r.bytes.length <= max) { best = [r, s]; while (s > 1) { const up = await make(--s); if (up.bytes.length > max) break; best = [up, s]; } } else while (s < STEPS.length - 1) { r = await make(++s); if (r.bytes.length <= max) { best = [r, s]; break; } }
  return best ? done(...best) : done(r, s, false);
}
