// Colour profiles. The numbers in a picture only mean something together with its profile. So the profile travels
// along, or the colours are turned into sRGB, which is what every program assumes when there is none.
import { latin1, view } from '../bytes.js';
import { raster } from './resample.js';

const clamp = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
/** RGB, CMYK or GRAY */
export const spaceOf = (icc) => latin1(icc, 16, 20).trim();

// From the common ground of all profiles (XYZ or Lab, under D50 light) to sRGB
const fromXyz = (x, y, z) => [3.1338561 * x - 1.6168667 * y - 0.4906146 * z, -0.9787684 * x + 1.9161415 * y + 0.033454 * z, 0.0719453 * x - 0.2289914 * y + 1.4052427 * z];
const cube = (t) => (t > 6 / 29 ? t * t * t : (t - 4 / 29) * 3 * (6 / 29) ** 2);
const WHITE = [0.9642, 1, 0.8249], fromLab = (L, a, b) => { const y = (L + 16) / 116; return [WHITE[0] * cube(y + a / 500), cube(y), WHITE[2] * cube(y - b / 200)]; };
const encode = (x) => 255 * (x <= 0.0031308 ? 12.92 * Math.max(0, x) : 1.055 * Math.min(1, x) ** (1 / 2.4) - 0.055);
let steps;
const quick = (x) => (steps ??= Uint8Array.from({ length: 16385 }, (_, i) => Math.round(encode(i / 16384))))[x <= 0 ? 0 : x >= 1 ? 16384 : Math.round(x * 16384)];

/** One curve of a profile, as a function from 0..1 to 0..1, and how many bytes it takes up. */
function curve(b, at) {
  const v = view(b), type = latin1(b, at, at + 4);
  if (type === 'curv') {
    const n = v.getUint32(at + 8);
    if (!n) return { f: (x) => x, size: 12 };
    if (n === 1) { const g = v.getUint16(at + 12) / 256; return { f: (x) => x ** g, size: 14 }; }
    return { f: (x) => { const p = clamp(x) * (n - 1), i = Math.min(n - 2, Math.floor(p)), lo = v.getUint16(at + 12 + i * 2); return (lo + (v.getUint16(at + 14 + i * 2) - lo) * (p - i)) / 65535; }, size: 12 + n * 2 };
  }
  if (type !== 'para') throw new Error('Unknown curve');
  const kind = v.getUint16(at + 8), count = [1, 3, 4, 5, 7][kind], [g, a = 1, c = 0, d = 0, e = 0, m = 0, k = 0] = Array.from({ length: count }, (_, i) => v.getInt32(at + 12 + i * 4) / 65536);
  const f = [(x) => x ** g, (x) => (x >= -c / a ? (a * x + c) ** g : 0), (x) => (x >= -c / a ? (a * x + c) ** g + d : d), (x) => (x >= e ? (a * x + c) ** g : d * x), (x) => (x >= e ? (a * x + c) ** g + m : d * x + k)][kind];
  return { f, size: 12 + count * 4 };
}

/** The table kind of profile, used for printing and by some scanners: a grid of measured colours. */
function table(b, at, lab) {
  const v = view(b), type = latin1(b, at, at + 4), ins = b[at + 8], grid = [];
  if (b[at + 9] !== 3) throw new Error('Unknown table');
  let enter, read, start, leave, wide = type === 'mft2';
  if (type === 'mft1' || wide) {
    const w = wide ? 2 : 1, I = wide ? v.getUint16(at + 48) : 256, O = wide ? v.getUint16(at + 50) : 256, first = at + (wide ? 52 : 48);
    read = wide ? (p) => v.getUint16(p) / 65535 : (p) => b[p] / 255;
    const list = (p, n) => (x) => { const q = clamp(x) * (n - 1), i = Math.min(n - 2, Math.floor(q)), lo = read(p + i * w); return lo + (read(p + (i + 1) * w) - lo) * (q - i); };
    for (let i = 0; i < ins; i++) grid.push(b[at + 10]);
    enter = grid.map((_, i) => list(first + i * I * w, I)); start = first + ins * I * w;
    const after = start + grid.reduce((a, g) => a * g, 1) * 3 * w, out = [0, 1, 2].map((c) => list(after + c * O * w, O));
    leave = (p) => p.map((x, c) => out[c](x));
  } else if (type === 'mAB ') {
    const [B, matrix, M, clut, A] = [12, 16, 20, 24, 28].map((o) => v.getUint32(at + o)), set = (o, n) => { const all = []; for (let i = 0, p = at + o; i < n; i++) { const c = curve(b, p); all.push(c.f); p += (c.size + 3) & ~3; } return all; };
    if (!clut || !A) throw new Error('Unknown table');
    for (let i = 0; i < ins; i++) grid.push(b[at + clut + i]);
    const two = b[at + clut + 16] === 2, last = set(B, 3), mid = M ? set(M, 3) : null, k = matrix ? Array.from({ length: 12 }, (_, i) => v.getInt32(at + matrix + i * 4) / 65536) : null;
    read = two ? (p) => v.getUint16(p) / 65535 : (p) => b[p] / 255; wide = false;
    enter = set(A, ins); start = at + clut + 20;
    leave = (p) => { let q = p; if (mid && k) { q = q.map((x, c) => mid[c](clamp(x))); q = [0, 1, 2].map((r) => k[r * 3] * q[0] + k[r * 3 + 1] * q[1] + k[r * 3 + 2] * q[2] + k[9 + r]); } return q.map((x, c) => last[c](clamp(x))); };
    return { ins, grid, enter, leave, read, start, w: two ? 2 : 1, pcs: lab ? ([L, x, y]) => fromLab(L * 100, x * 255 - 128, y * 255 - 128) : (p) => p.map((x) => (x * 65535) / 32768) };
  } else throw new Error('Unknown table');
  // The 16 bit version counts Lab a little differently from the 8 bit one
  return { ins, grid, enter, leave, read, start, w: wide ? 2 : 1, pcs: !lab ? (p) => p.map((x) => (x * 65535) / 32768) : wide ? ([L, x, y]) => fromLab((L * 6553500) / 65280, (x * 65535) / 256 - 128, (y * 65535) / 256 - 128) : ([L, x, y]) => fromLab(L * 100, x * 255 - 128, y * 255 - 128) };
}

/** Look colours up between the grid points of a table. `flip`: 0 stands for full ink. */
function lookup({ ins, grid, enter, leave, read, start, w: size, pcs }, black) {
  const count = grid.reduce((a, g) => a * g, 1), node = new Float32Array(count * 3), stride = grid.map((_, i) => grid.slice(i + 1).reduce((a, g) => a * g, 1) * 3), at0 = (k) => { const p = start + k * 3 * size; return pcs(leave([read(p), read(p + size), read(p + 2 * size)])); };
  // Ink on paper never gets as dark as a screen. Stretched, so that the darkest print is black and not dark grey
  const dark = black ?? WHITE.map((x) => x * Math.min(0.184, at0(ins === 4 ? count - 1 : 0)[1]));
  for (let k = 0; k < count; k++) { const c = fromXyz(...at0(k).map((x, i) => ((x - dark[i]) * WHITE[i]) / (WHITE[i] - dark[i]))); for (let i = 0; i < 3; i++) node[k * 3 + i] = encode(c[i]); }
  const at = grid.map(() => new Int32Array(256)), part = grid.map(() => new Float32Array(256));
  grid.forEach((g, c) => { for (let x = 0; x < 256; x++) { const p = clamp(enter[c](x / 255)) * (g - 1), i = Math.min(g - 2, Math.floor(p)); at[c][x] = i * stride[c]; part[c][x] = p - i; } });
  return ({ w, h, n, d }, flip = false) => {
    const keep = n === 4 && ins === 3 ? 4 : 3, out = new Uint8ClampedArray(w * h * keep), f = new Float32Array(ins), order = new Uint8Array(ins);
    for (let i = 0, o = 0; o < out.length; i += n, o += keep) {
      let p = 0;
      for (let c = 0; c < ins; c++) { const x = flip ? 255 - d[i + c] : d[i + c]; p += at[c][x]; f[c] = part[c][x]; let j = c; while (j > 0 && f[order[j - 1]] < f[c]) { order[j] = order[j - 1]; j--; } order[j] = c; }
      let r = 0, g = 0, b = 0, left = 1;
      for (let j = 0; j < ins; j++) { const c = order[j], t = left - f[c]; r += node[p] * t; g += node[p + 1] * t; b += node[p + 2] * t; p += stride[c]; left = f[c]; }
      out[o] = r + node[p] * left; out[o + 1] = g + node[p + 1] * left; out[o + 2] = b + node[p + 2] * left;
      if (keep === 4) out[o + 3] = d[i + 3];
    }
    return raster(w, h, keep, new Uint8Array(out.buffer));
  };
}

/** Three primaries and a curve for each: screens, cameras, Display P3, Adobe RGB. */
function mixer(icc, tag) {
  const v = view(icc), lin = ['rTRC', 'gTRC', 'bTRC'].map((t) => { const { f } = curve(icc, tag.get(t)); return Float32Array.from({ length: 256 }, (_, i) => f(i / 255)); });
  const [r, g, b] = ['rXYZ', 'gXYZ', 'bXYZ'].map((t) => fromXyz(...[8, 12, 16].map((o) => v.getInt32(tag.get(t) + o) / 65536)));
  return ({ w, h, n, d }) => {
    const out = new Uint8Array(d.length), [R, G, B] = lin;
    if (n === 1) { for (let i = 0; i < d.length; i++) out[i] = quick(R[d[i]] * r[1] + G[d[i]] * g[1] + B[d[i]] * b[1]); return raster(w, h, 1, out); }
    for (let i = 0; i < d.length; i += n) {
      const x = R[d[i]], y = G[d[i + 1]], z = B[d[i + 2]];
      out[i] = quick(x * r[0] + y * g[0] + z * b[0]); out[i + 1] = quick(x * r[1] + y * g[1] + z * b[1]); out[i + 2] = quick(x * r[2] + y * g[2] + z * b[2]);
      if (n === 4) out[i + 3] = d[i + 3];
    }
    return raster(w, h, n, out);
  };
}

/** A function that turns pixels described by this profile into sRGB. Null for a kind of profile we cannot read. */
export function converter(icc) {
  try {
    const v = view(icc), tag = new Map(), space = spaceOf(icc);
    for (let i = 0, n = Math.min(200, v.getUint32(128)); i < n; i++) tag.set(latin1(icc, 132 + i * 12, 136 + i * 12), v.getUint32(136 + i * 12));
    const grid = tag.get('A2B0') ?? tag.get('A2B1');
    if (grid && space !== 'GRAY') { const t = table(icc, grid, latin1(icc, 20, 24) === 'Lab '); return t.ins === (space === 'CMYK' ? 4 : 3) ? lookup(t, icc[8] >= 4 && tag.has('A2B0') ? [0.00336, 0.0034731, 0.00287] : null) : null; } // version 4 names its black point
    if (space === 'RGB') return mixer(icc, tag);
    if (space !== 'GRAY') return null;
    const { f } = curve(icc, tag.get('kTRC')), lut = Uint8Array.from({ length: 256 }, (_, i) => quick(f(i / 255)));
    return ({ w, h, n, d }) => raster(w, h, n, d.map((x, i) => (n === 4 && (i & 3) === 3 ? x : lut[x])));
  } catch { return null; }
}

/** True when the profile only says what everyone assumes anyway. It then costs space and does nothing. */
export function isPlain(icc) {
  const S = [0, 32, 64, 128, 192, 255], grey = spaceOf(icc) === 'GRAY', d = grey ? Uint8Array.from(S) : Uint8Array.from(S.flatMap((r) => S.flatMap((g) => S.flatMap((b) => [r, g, b])))), to = spaceOf(icc) === 'CMYK' ? null : converter(icc);
  return !!to && to(raster(d.length / (grey ? 1 : 3), 1, grey ? 1 : 3, d)).d.every((x, i) => Math.abs(x - d[i]) <= 3);
}

/** Print colours without a profile: what is left of white after four inks. */
export function mixInk({ w, h, d }, flip) {
  const out = new Uint8Array(w * h * 3);
  for (let i = 0, o = 0; o < out.length; i += 4, o += 3) { const k = flip ? d[i + 3] : 255 - d[i + 3]; for (let c = 0; c < 3; c++) out[o + c] = ((flip ? d[i + c] : 255 - d[i + c]) * k) / 255 + 0.5; }
  return raster(w, h, 3, out);
}
