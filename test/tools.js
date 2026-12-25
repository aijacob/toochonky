import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import '../src/node.js';
import { decodeJpeg, jpegInfo } from '../src/raster/jpeg.js';
import { decodePng } from '../src/raster/png.js';
import { View } from '../src/pdf/render.js';

export const at = (p) => fileURLToPath(new URL(p, import.meta.url));
export const file = (name) => new Uint8Array(readFileSync(at(`files/${name}`)));
export const sample = (name) => new Uint8Array(readFileSync(at(`../docs/samples/${name}`)));
export const text = (b) => new TextDecoder('latin1').decode(b);
/** Average colour of a box, given in fractions of the picture. */
export function colour(img, x0, y0, x1, y1) {
  const { w, h, n, d } = img, sum = [0, 0, 0];
  let c = 0;
  for (let y = Math.floor(y0 * h); y < y1 * h; y++) for (let x = Math.floor(x0 * w); x < x1 * w; x++, c++) for (let k = 0; k < 3; k++) sum[k] += d[(y * w + x) * n + (n < 3 ? 0 : k)];
  return sum.map((v) => Math.round(v / c));
}
export const near = (a, b, by) => a.every((v, i) => Math.abs(v - b[i]) <= by);
export const jpeg = (b) => decodeJpeg(b, jpegInfo(b));
export const png = (b) => decodePng(b);
export async function drawn(bytes, page = 0, scale = 1) { const v = await View.open(bytes); try { return v.render(page, scale); } finally { v.close(); } }
export async function chars(bytes) { const v = await View.open(bytes); try { let n = 0; for (let i = 0; i < v.count; i++) n += v.chars(i); return n; } finally { v.close(); } }
