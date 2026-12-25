import initEnc from '@jsquash/jpeg/codec/enc/mozjpeg_enc.js';
import initDec from '@jsquash/jpeg/codec/dec/mozjpeg_dec.js';
import { host } from '../host.js';
import { concat, fromLatin1 } from '../bytes.js';
import { isPlain } from './icc.js';
import { raster, takeChannels, toRgba } from './resample.js';
import { encodeCmyk } from './jpeg-cmyk.js';
import { decodeRaw } from './jpeg-raw.js';

const start = (factory, name) => {
  let mod;
  return () => (mod ??= host.wasm(name).then((wasm) => factory({
    noInitialRun: true, print() {}, printErr() {}, // it would write its complaints into the output of the command line
    instantiateWasm: (imports, done) => { WebAssembly.instantiate(wasm, imports).then((i) => done(i)); return {}; },
  })));
};
const encoder = start(initEnc, 'mozjpeg_enc'), decoder = start(initDec, 'mozjpeg_dec');

const STD_LUMA = [16,11,10,16,24,40,51,61,12,12,14,19,26,58,60,55,14,13,16,24,40,57,69,56,14,17,22,29,51,87,80,62,18,22,37,56,68,109,103,77,24,35,55,64,81,104,113,92,49,64,78,87,103,121,120,101,72,92,95,98,112,100,103,99];
const STD_SUM = STD_LUMA.reduce((a, b) => a + b);

/** Read the header without decoding. Returns null when it is not a usable JPEG. */
export function jpegInfo(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const info = { w: 0, h: 0, n: 0, bits: 8, progressive: false, adobe: null, quality: 100, extra: 0, exif: null, icc: 0, orientation: 1, sampling: [] };
  for (let p = 2; p + 4 <= b.length;) {
    if (b[p] !== 0xff) { p++; continue; }
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
    if (m === 0xd9 || m === 0xda) { if (m === 0xda) info.scan = p; break; }
    const len = (b[p + 2] << 8) | b[p + 3], s = p + 4, e = Math.min(b.length, p + 2 + len);
    if (len < 2) return null;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      info.progressive = m === 0xc2;
      info.odd = m !== 0xc0 && m !== 0xc1 && m !== 0xc2; // lossless and arithmetic variants
      info.bits = b[s]; info.h = (b[s + 1] << 8) | b[s + 2]; info.w = (b[s + 3] << 8) | b[s + 4]; info.n = b[s + 5];
      for (let i = 0; i < info.n && s + 7 + i * 3 < e; i++) info.sampling.push([b[s + 7 + i * 3] >> 4, b[s + 7 + i * 3] & 15]);
    } else if (m === 0xdb) {
      for (let q = s; q < e;) {
        const wide = b[q] >> 4, id = b[q] & 15;
        q++;
        let sum = 0;
        for (let i = 0; i < 64; i++) { sum += wide ? (b[q] << 8) | b[q + 1] : b[q]; q += wide ? 2 : 1; }
        if (id === 0) { const k = (sum / STD_SUM) * 100; info.quality = Math.max(1, Math.min(100, Math.round(k <= 100 ? (200 - k) / 2 : 5000 / k))); }
      }
    } else if (m === 0xee && b[s] === 0x41 && b[s + 1] === 0x64) info.adobe = b[s + 11];
    if ((m >= 0xe1 && m <= 0xef && m !== 0xee) || m === 0xfe) {
      info.extra += len + 2;
      if (m === 0xe1 && b[s] === 0x45 && b[s + 1] === 0x78) { info.exif = [s + 6, e]; info.orientation = orientation(b, s + 6, e) || info.orientation; }
      if (m === 0xe2 && b[s] === 0x49 && b[s + 1] === 0x43) info.icc += len + 2;
    }
    p = e;
  }
  return info.w && info.h && info.n ? info : null;
}

/** Which way is up, from the camera data between `t` and `e`. */
export function orientation(b, t, e) {
  const le = b[t] === 0x49, u16 = (p) => (le ? b[p] | (b[p + 1] << 8) : (b[p] << 8) | b[p + 1]), u32 = (p) => (le ? u16(p) + u16(p + 2) * 65536 : u16(p) * 65536 + u16(p + 2));
  const ifd = t + u32(t + 4), n = u16(ifd);
  if (!(n < 500)) return 0;
  for (let i = 0; i < n; i++) { const p = ifd + 2 + i * 12; if (p + 12 > e) return 0; if (u16(p) === 0x0112) { const v = u16(p + 8); return v >= 1 && v <= 8 ? v : 0; } }
  return 0;
}

const isIcc = (b, p) => b[p + 1] === 0xe2 && b[p + 4] === 0x49 && b[p + 5] === 0x43 && b[p + 6] === 0x43;

/** Smallest possible note that says which way is up. */
export const upNote = (o) => Uint8Array.of(0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0);
const upright = (o) => concat([Uint8Array.of(0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0), upNote(o)]);

/** Take out camera data, thumbnails and comments without touching the picture itself. */
export function stripJpeg(b, { keepIcc = false, orientation = 1 } = {}) {
  const parts = [b.subarray(0, 2)], icc = keepIcc && iccOf(b);
  let p = 2, turned = orientation === 1;
  while (p + 4 <= b.length && b[p] === 0xff) {
    const m = b[p + 1];
    if (m === 0xda) break;
    if (m === 0xff) { p++; continue; }
    const e = p + 2 + ((b[p + 2] << 8) | b[p + 3]);
    if (e > b.length || e < p + 4) return b;
    if (!turned && m !== 0xe0) { parts.push(upright(orientation)); turned = true; }
    if (!((m >= 0xe1 && m <= 0xef && m !== 0xee && !(icc && isIcc(b, p))) || m === 0xfe)) parts.push(b.subarray(p, e));
    p = e;
  }
  parts.push(b.subarray(p));
  return concat(parts);
}

/** The colour profile, or null when there is none, or none that makes a difference. */
export function iccOf(b) {
  const parts = [];
  for (let p = 2; p + 4 <= b.length && b[p] === 0xff && b[p + 1] !== 0xda;) { if (b[p + 1] === 0xff) { p++; continue; } const e = p + 2 + ((b[p + 2] << 8) | b[p + 3]); if (e < p + 4) break; if (isIcc(b, p)) parts.push([b[p + 16], b.subarray(p + 18, e)]); p = e; }
  const all = concat(parts.sort((x, y) => x[0] - y[0]).map((x) => x[1]));
  return all.length > 128 && !isPlain(all) ? all : null;
}

/** Add a colour profile and a note about which way is up to a fresh JPEG. */
export function withIcc(b, icc, orientation = 1) {
  if (!icc && orientation === 1) return b;
  const at = b[3] === 0xe0 ? 4 + ((b[4] << 8) | b[5]) : 2, parts = [], most = 65519;
  for (let i = 0; icc && i * most < icc.length; i++) { const part = icc.subarray(i * most, (i + 1) * most), len = part.length + 16; parts.push(Uint8Array.of(0xff, 0xe2, len >> 8, len & 255), fromLatin1('ICC_PROFILE\0'), Uint8Array.of(i + 1, Math.ceil(icc.length / most)), part); }
  return concat([b.subarray(0, at), ...(orientation === 1 ? [] : [upright(orientation)]), ...parts, b.subarray(at)]);
}

/** Decode to 1, 3 or 4 (CMYK, as stored) channels. EXIF rotation is left to the caller. */
export async function decodeJpeg(b, info = jpegInfo(b)) {
  if (!info || info.odd || info.bits !== 8) throw new Error('Unusual JPEG');
  if (info.n === 4) return decodeRaw(b);
  const mod = await decoder(), r = mod.decode(b, false);
  if (!r) throw new Error('This JPEG is damaged');
  return takeChannels(raster(r.width, r.height, 4, r.data), info.n === 1 ? 1 : 3);
}

/** Encode 1, 3 or 4 (CMYK) channels. `sharp` keeps full colour detail, for screenshots and charts. */
export async function encodeJpeg(img, { q, sharp = false, quick = false }) {
  if (img.n === 4) return encodeCmyk(img, q);
  const mod = await encoder();
  const out = mod.encode(toRgba(img), img.w, img.h, {
    quality: q, baseline: quick, arithmetic: false, progressive: !quick, optimize_coding: true, smoothing: 0,
    color_space: img.n === 1 ? 1 : 3, quant_table: 3, trellis_multipass: false, trellis_opt_zero: false, trellis_opt_table: false, trellis_loops: 1,
    auto_subsample: !sharp, chroma_subsample: sharp ? 1 : 2, separate_chroma_quality: false, chroma_quality: q,
  });
  if (!out) throw new Error('Could not write the picture');
  return new Uint8Array(out);
}
