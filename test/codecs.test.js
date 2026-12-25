import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeJbig2 } from '../src/raster/jbig2.js';
import { encodePalettePng, encodePng, decodePng } from '../src/raster/png.js';
import { decodeJpeg, encodeJpeg, jpegInfo } from '../src/raster/jpeg.js';
import { raster, resize } from '../src/raster/resample.js';
import { likeness } from '../src/raster/metrics.js';
import { quantize } from '../src/raster/quantize.js';
import { colour, drawn, file, jpeg, near } from './tools.js';

const noise = (n, seed = 7) => { let s = seed; return Uint8Array.from({ length: n }, () => ((s = (s * 1103515245 + 12345) >>> 0) >>> 16) & 255); };

test('PNG keeps every pixel, for grey, colour and see-through pictures', () => {
  for (const n of [1, 3, 4]) { const img = raster(37, 23, n, noise(37 * 23 * n)), back = decodePng(encodePng(img)); assert.equal(back.n, n); assert.deepEqual([...back.d], [...img.d]); }
});

test('black and white pages keep every dot', async () => {
  // Writing-like strokes. Letters are never swapped for similar ones, which is what broke some scanners in 2013.
  const w = 300, h = 200, bits = new Uint8Array(w * h);
  for (let i = 0; i < 90; i++) { const [a, b, c] = noise(3, i * 97 + 5), x = (a * 7) % 280, y = (b * 5) % 180; for (let k = 0; k < 4 + (c % 14); k++) { bits[(y + (c & 1 ? k : 0)) * w + x + (c & 1 ? 0 : k)] = 1; } }
  const ink = encodeJbig2(bits, w, h), objs = [`<</Type/Catalog/Pages 2 0 R>>`, `<</Type/Pages/Count 1/Kids[3 0 R]>>`, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]/Resources<</XObject<</I 5 0 R>>>>/Contents 4 0 R>>`];
  const body = `q ${w} 0 0 ${h} 0 0 cm /I Do Q`, parts = [`%PDF-1.6\n`, ...objs.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`), `4 0 obj\n<</Length ${body.length}>>stream\n${body}\nendstream\nendobj\n`, `5 0 obj\n<</Type/XObject/Subtype/Image/Width ${w}/Height ${h}/ColorSpace/DeviceGray/BitsPerComponent 1/Filter/JBIG2Decode/Length ${ink.length}>>stream\n`, ink, `\nendstream\nendobj\ntrailer\n<</Root 1 0 R/Size 6>>\n%%EOF`];
  const page = await drawn(new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))))); // no index: the reader rebuilds it
  let wrong = 0;
  for (let i = 0; i < bits.length; i++) if ((page.d[i * 3] < 128 ? 1 : 0) !== bits[i]) wrong++;
  assert.equal(wrong, 0);
  assert.ok(ink.length < w * h / 8 / 2, 'and take less than half the room of plain bits');
});

test('printing colours survive', async () => {
  const b = file('ink.jpg'), info = jpegInfo(b), img = await jpeg(b);
  assert.equal(info.n, 4);
  const out = await encodeJpeg(img, { q: 80 }), back = await decodeJpeg(out);
  assert.equal(jpegInfo(out).n, 4);
  assert.ok(near(colour(img, 0.4, 0.4, 0.6, 0.6), colour(back, 0.4, 0.4, 0.6, 0.6), 4));
});

test('shrinking a see-through picture leaves no dark edge', () => {
  const w = 64, d = new Uint8Array(w * w * 4);
  for (let i = 0; i < w * w; i++) { const inside = i % w > 31; d.set(inside ? [240, 200, 40, 255] : [0, 0, 0, 0], i * 4); }
  const s = resize(raster(w, w, 4, d), 21, 21, true);
  for (let i = 0; i < 21 * 21; i++) if (s.d[i * 4 + 3] > 8) assert.ok(near([...s.d.subarray(i * 4, i * 4 + 3)], [240, 200, 40], 3));
});

test('256 well chosen colours look like the original', async () => {
  const img = await jpeg(file('turned.jpg')), z = quantize(img, 256, { dither: 0.5 }), back = decodePng(encodePalettePng(img.w, img.h, 3, z));
  assert.ok(likeness(img, back) > 0.95);
});
