import { host } from '../host.js';
import { inflate } from '../inflate.js';
import { concat, crc32, fromLatin1, latin1, view } from '../bytes.js';
import { raster } from './resample.js';
import { isPlain } from './icc.js';
import { orientation, upNote } from './jpeg.js';

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];

export function pngInfo(b) {
  if (SIG.some((x, i) => b[i] !== x)) return null;
  const v = view(b), chunks = [];
  for (let p = 8; p + 12 <= b.length;) { const len = v.getUint32(p), type = latin1(b, p + 4, p + 8); if (p + 12 + len > b.length + 4) break; chunks.push({ type, at: p + 8, len }); p += 12 + len; if (type === 'IEND') break; }
  const h = chunks[0];
  if (h?.type !== 'IHDR') return null;
  const dead = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME', 'iCCP', 'dSIG', 'caBX']);
  return { w: v.getUint32(h.at), h: v.getUint32(h.at + 4), bits: b[h.at + 8], type: b[h.at + 9], interlace: b[h.at + 12], chunks, animated: chunks.some((c) => c.type === 'acTL'), extra: chunks.filter((c) => dead.has(c.type) || /^[a-z]/.test(c.type) && !['tRNS', 'gAMA', 'sRGB', 'pHYs', 'cHRM', 'acTL', 'fcTL', 'fdAT', 'bKGD'].includes(c.type)).reduce((a, c) => a + c.len + 12, 0), icc: chunks.find((c) => c.type === 'iCCP')?.len ?? 0 };
}

/** What a PNG says about its colours and which way is up. `notes` are the chunks for HDR and for gamma. */
export function pngExtras(b, info = pngInfo(b)) {
  const get = (t) => { const c = info.chunks.find((x) => x.type === t); return c ? b.subarray(c.at, c.at + c.len) : null; }, raw = get('iCCP'), exif = get('eXIf');
  let icc = null;
  if (raw) try { icc = inflate(raw.subarray(raw.indexOf(0) + 2)); if (icc.length < 129 || isPlain(icc)) icc = null; } catch { icc = null; }
  return { icc, up: (exif && orientation(exif, 0, exif.length)) || 1, notes: raw ? [] : ['cICP', 'gAMA', 'cHRM'].map((t) => [t, get(t)]).filter((x) => x[1]) };
}

/** Put them into a finished PNG, right behind its header. */
export function dressPng(b, { icc, up = 1, notes = [] }) {
  const more = [...notes.map(([t, d]) => chunk(t, d)), ...(icc ? [chunk('iCCP', concat([fromLatin1('icc\0\0'), host.deflate(icc, 9)]))] : []), ...(up > 1 ? [chunk('eXIf', upNote(up))] : [])];
  return more.length ? concat([b.subarray(0, 33), ...more, b.subarray(33)]) : b;
}

/** Undo the row filters used by PNG, and by PDF pictures packed the same way. */
export function unfilter(d, out, at, o, row, rows, bpp) {
  for (let r = 0; r < rows; r++) {
    const t = d[at++], up = o + (r - 1) * row, cur = o + r * row;
    for (let i = 0; i < row; i++) {
      const a = i >= bpp ? out[cur + i - bpp] : 0, b = r ? out[up + i] : 0, c = r && i >= bpp ? out[up + i - bpp] : 0;
      let v = d[at + i] ?? 0;
      if (t === 1) v += a; else if (t === 2) v += b; else if (t === 3) v += (a + b) >> 1;
      else if (t === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[cur + i] = v;
    }
    at += row;
  }
  return at;
}

/** Decode to 1, 3 or 4 channels of 8 bits. */
export function decodePng(b) {
  const info = pngInfo(b);
  if (!info || !info.w || !info.h || info.w * info.h > 6e8) throw new Error('This PNG is damaged');
  const { w, h, bits, type } = info, get = (t) => { const c = info.chunks.find((x) => x.type === t); return c ? b.subarray(c.at, c.at + c.len) : null; };
  const data = inflate(concat(info.chunks.filter((c) => c.type === 'IDAT').map((c) => b.subarray(c.at, c.at + c.len))));
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type], bpp = Math.max(1, (ch * bits) >> 3), pal = get('PLTE'), trns = get('tRNS');
  const samples = new Uint8Array(w * h * ch), key = trns && type !== 3 ? Array.from({ length: ch }, (_, i) => (trns[i * 2] << 8) | trns[i * 2 + 1]) : null;
  const keyed = key ? new Uint8Array(w * h) : null, max = (1 << Math.min(bits, 8)) - 1;
  const put = (raw, row, pw, ph, x0, y0, dx, dy) => {
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
      const o = (y0 + y * dy) * w + x0 + x * dx;
      let hit = !!key;
      for (let c = 0; c < ch; c++) {
        let v, full;
        if (bits === 8) full = v = raw[y * row + x * ch + c];
        else if (bits === 16) { const p = y * row + (x * ch + c) * 2; v = raw[p]; full = (raw[p] << 8) | raw[p + 1]; }
        else { const bit = x * bits; full = v = (raw[y * row + (bit >> 3)] >> (8 - bits - (bit & 7))) & max; if (type !== 3) v = (v * 255) / max; }
        samples[o * ch + c] = v;
        if (hit && full !== key[c]) hit = false;
      }
      if (hit) keyed[o] = 1;
    }
  };
  if (!info.interlace) { const row = Math.ceil((w * ch * bits) / 8), raw = new Uint8Array(row * h); unfilter(data, raw, 0, 0, row, h, bpp); put(raw, row, w, h, 0, 0, 1, 1); }
  else {
    let at = 0;
    for (const [x0, y0, dx, dy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]) {
      const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy);
      if (pw <= 0 || ph <= 0) continue;
      const row = Math.ceil((pw * ch * bits) / 8), raw = new Uint8Array(row * ph);
      at = unfilter(data, raw, at, 0, row, ph, bpp); put(raw, row, pw, ph, x0, y0, dx, dy);
    }
  }
  const N = w * h;
  if (type === 3) {
    if (!pal) throw new Error('This PNG is damaged');
    const n = trns?.some((a) => a < 255) ? 4 : 3, o = new Uint8Array(N * n);
    for (let i = 0, p = 0; i < N; i++, p += n) { const q = samples[i]; o[p] = pal[q * 3]; o[p + 1] = pal[q * 3 + 1]; o[p + 2] = pal[q * 3 + 2]; if (n === 4) o[p + 3] = trns[q] ?? 255; }
    return raster(w, h, n, o);
  }
  if (type === 4 || (type === 0 && key)) {
    const o = new Uint8Array(N * 4);
    for (let i = 0; i < N; i++) { const g = samples[i * ch]; o[i * 4] = o[i * 4 + 1] = o[i * 4 + 2] = g; o[i * 4 + 3] = type === 4 ? samples[i * 2 + 1] : keyed[i] ? 0 : 255; }
    return opaque(raster(w, h, 4, o));
  }
  if (type === 2 && key) { const o = new Uint8Array(N * 4); for (let i = 0; i < N; i++) { o[i * 4] = samples[i * 3]; o[i * 4 + 1] = samples[i * 3 + 1]; o[i * 4 + 2] = samples[i * 3 + 2]; o[i * 4 + 3] = keyed[i] ? 0 : 255; } return opaque(raster(w, h, 4, o)); }
  return type === 6 ? opaque(raster(w, h, 4, samples)) : raster(w, h, ch, samples);
}

/** An alpha channel that is solid everywhere is dead weight. */
export function opaque(img) {
  if (img.n !== 4) return img;
  for (let p = 3; p < img.d.length; p += 4) if (img.d[p] !== 255) return img;
  const o = new Uint8Array((img.d.length / 4) * 3);
  for (let i = 0, p = 0; i < o.length; i += 3, p += 4) { o[i] = img.d[p]; o[i + 1] = img.d[p + 1]; o[i + 2] = img.d[p + 2]; }
  return raster(img.w, img.h, 3, o);
}

/** Each row in whichever of the five PNG filters looks smoothest. */
function smartRows(raw, row, rows, bpp) {
  const out = new Uint8Array((row + 1) * rows), cand = [0, 1, 2, 3, 4].map(() => new Uint8Array(row));
  for (let y = 0; y < rows; y++) {
    const cur = y * row, up = cur - row;
    let best = 0, bs = Infinity;
    for (let t = 0; t < 5; t++) {
      const o = cand[t];
      let s = 0;
      for (let i = 0; i < row && s < bs; i++) {
        const x = raw[cur + i], a = i >= bpp ? raw[cur + i - bpp] : 0, b = y ? raw[up + i] : 0;
        let v;
        if (t === 0) v = x; else if (t === 1) v = x - a; else if (t === 2) v = x - b; else if (t === 3) v = x - ((a + b) >> 1);
        else { const c = y && i >= bpp ? raw[up + i - bpp] : 0, q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); v = x - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
        v &= 255; o[i] = v; s += v < 128 ? v : 256 - v;
      }
      if (s < bs) { bs = s; best = t; }
    }
    out[y * (row + 1)] = best; out.set(cand[best], y * (row + 1) + 1);
  }
  return out;
}

/** Pack rows of pixels. Flat graphics do best unfiltered, photos do best filtered, so a quick sample decides. */
export function packRows(raw, row, rows, bpp, { level = 9, filter = true } = {}) {
  const plain = new Uint8Array((row + 1) * rows);
  for (let y = 0; y < rows; y++) plain.set(raw.subarray(y * row, y * row + row), y * (row + 1) + 1);
  if (!filter) return host.deflate(plain, level);
  const smart = smartRows(raw, row, rows, bpp);
  if (plain.length < 150000) { const a = host.deflate(plain, level), b = host.deflate(smart, level); return a.length <= b.length ? a : b; }
  let a = 0, b = 0;
  for (let k = 0; k < 4; k++) { const s = Math.floor(((plain.length - 40000) * (k + 0.5)) / 4), e = s + 40000; a += host.deflate(plain.subarray(s, e), 6).length; b += host.deflate(smart.subarray(s, e), 6).length; }
  return host.deflate(a <= b ? plain : smart, level);
}

/** Pack palette indexes as tightly as the palette allows. */
export function packIndexes(idx, w, h, count) {
  const bits = count <= 2 ? 1 : count <= 4 ? 2 : count <= 16 ? 4 : 8, row = Math.ceil((w * bits) / 8);
  if (bits === 8) return { bits, row, raw: idx };
  const raw = new Uint8Array(row * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * row + ((x * bits) >> 3)] |= idx[y * w + x] << (8 - bits - ((x * bits) & 7));
  return { bits, row, raw };
}

const chunk = (type, data) => { const out = new Uint8Array(data.length + 12), v = view(out); v.setUint32(0, data.length); out.set(fromLatin1(type), 4); out.set(data, 8); v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length))); return out; };
const header = (w, h, bits, type) => { const d = new Uint8Array(13), v = view(d); v.setUint32(0, w); v.setUint32(4, h); d[8] = bits; d[9] = type; return chunk('IHDR', d); };

/** Wrap rows that are already filtered and packed. `v` comes from encodePicture: kind 'rows' or 'palette'. */
export function pngFile(v) {
  const end = chunk('IEND', new Uint8Array(0));
  if (v.kind === 'rows') return concat([Uint8Array.from(SIG), header(v.w, v.h, 8, v.n === 1 ? 0 : v.n === 3 ? 2 : 6), chunk('IDAT', v.raw), end]);
  const rgb = new Uint8Array(v.count * 3), a = new Uint8Array(v.count).fill(255);
  for (let i = 0; i < v.count; i++) for (let c = 0; c < 3; c++) { rgb[i * 3 + c] = v.pal[i * v.n + (v.n === 1 ? 0 : c)]; if (v.n === 4) a[i] = v.pal[i * 4 + 3]; }
  return concat([Uint8Array.from(SIG), header(v.w, v.h, v.bits, 3), chunk('PLTE', rgb), ...(a.some((x) => x < 255) ? [chunk('tRNS', a)] : []), chunk('IDAT', v.raw), end]);
}

export function encodePng(img, level = 9) {
  const { w, h, n, d } = img;
  return concat([Uint8Array.from(SIG), header(w, h, 8, n === 1 ? 0 : n === 3 ? 2 : 6), chunk('IDAT', packRows(d, w * n, h, n, { level })), chunk('IEND', new Uint8Array(0))]);
}

export function encodePalettePng(w, h, n, { pal, idx, count }, level = 9) {
  let P = pal, I = idx, trns = null;
  if (n === 4) { // see-through colours first, so their list can be cut short
    const order = [...Array(count).keys()].sort((a, b) => pal[a * 4 + 3] - pal[b * 4 + 3]), back = new Uint8Array(count);
    order.forEach((o, i) => { back[o] = i; });
    P = new Uint8Array(count * 3); I = idx.map((i) => back[i]);
    order.forEach((o, i) => P.set(pal.subarray(o * 4, o * 4 + 3), i * 3));
    trns = Uint8Array.from(order.map((o) => pal[o * 4 + 3]).filter((a) => a < 255));
  } else if (n === 1) { P = new Uint8Array(count * 3); for (let i = 0; i < count; i++) P.fill(pal[i], i * 3, i * 3 + 3); }
  const { bits, row, raw } = packIndexes(I, w, h, count);
  return concat([Uint8Array.from(SIG), header(w, h, bits, 3), chunk('PLTE', P), ...(trns?.length ? [chunk('tRNS', trns)] : []), chunk('IDAT', packRows(raw, row, h, 1, { level })), chunk('IEND', new Uint8Array(0))]);
}
