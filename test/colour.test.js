import test from 'node:test';
import assert from 'node:assert/strict';
import { shrink } from '../src/index.js';
import { converter, isPlain } from '../src/raster/icc.js';
import { iccOf, encodeJpeg, jpegInfo, withIcc } from '../src/raster/jpeg.js';
import { dressPng, encodePng, pngExtras } from '../src/raster/png.js';
import { decodeWebp, dressWebp, webpExtras, webpInfo } from '../src/image/webp.js';
import { decodeBmp } from '../src/image/bmp.js';
import { raster } from '../src/raster/resample.js';
import { colour, file, jpeg, near, png } from './tools.js';

const s15 = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(Math.round(v * 65536)); return b; }, u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; };
/** A colour profile from scratch: a header, a list of tags, and the tags. */
function profile(space, pcs, tags) {
  const head = Buffer.alloc(128); head[8] = 2; head.write('mntr', 12); head.write(space.padEnd(4), 16); head.write(pcs.padEnd(4), 20); head.write('acsp', 36);
  const list = Object.entries(tags), at = []; let p = 132 + list.length * 12;
  for (const [, d] of list) { at.push(p); p += (d.length + 3) & ~3; }
  head.writeUInt32BE(p, 0);
  return new Uint8Array(Buffer.concat([head, u32(list.length), ...list.map(([k, d], i) => Buffer.concat([Buffer.from(k), u32(at[i]), u32(d.length)])), ...list.map(([, d]) => Buffer.concat([d, Buffer.alloc(-d.length & 3)]))]));
}
const xyz = (...v) => Buffer.concat([Buffer.from('XYZ \0\0\0\0'), ...v.map(s15)]), para = Buffer.concat([Buffer.from('para\0\0\0\0\0\x03\0\0'), ...[2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045].map(s15)]);
const screen = (r, g, b, more = {}) => profile('RGB', 'XYZ', { rXYZ: xyz(...r), gXYZ: xyz(...g), bXYZ: xyz(...b), rTRC: para, gTRC: para, bTRC: para, ...more });
const SRGB = [[0.43607, 0.22249, 0.01392], [0.38515, 0.71687, 0.09708], [0.14307, 0.06061, 0.7141]], P3 = [[0.51512, 0.2412, -0.00105], [0.29198, 0.69225, 0.04189], [0.1571, 0.06657, 0.78407]];
const p3 = screen(...P3), plain = screen(...SRGB), heavy = screen(...P3, { desc: Buffer.alloc(40000) });
/** Two flat halves with a bit of life in them, so it is not packed to nothing. */
const halves = (a, b, n = 3) => { const w = 400, h = 300, d = new Uint8Array(w * h * n); for (let i = 0; i < w * h; i++) for (let c = 0; c < n; c++) d[i * n + c] = Math.max(0, Math.min(255, (i % w < w / 2 ? a : b)[c] + ((i * 7919) % 5) - 2)); return raster(w, h, n, d); };

test('colour profiles: sRGB changes nothing, Display P3 is converted like LittleCMS does it', () => {
  assert.ok(isPlain(plain)); assert.ok(!isPlain(p3));
  const out = converter(p3)(raster(4, 1, 3, Uint8Array.of(200, 100, 100, 30, 160, 90, 250, 250, 250, 120, 60, 200))).d;
  assert.ok(near([...out], [215, 93, 97, 0, 163, 82, 250, 250, 250, 129, 56, 207], 1), String(out)); // the numbers LittleCMS gives
});

test('a picture keeps its colour profile in every format, and only when it matters', async () => {
  const img = halves([200, 100, 100], [30, 160, 90]), b = dressPng(encodePng(img, 1), { icc: p3 }), max = 30000;
  assert.deepEqual(pngExtras((await shrink(b, { name: 'mac.png', max })).bytes).icc, p3);
  assert.deepEqual(iccOf((await shrink(b, { name: 'mac.png', max, to: 'jpg' })).bytes), p3);
  assert.deepEqual(webpExtras((await shrink(b, { name: 'mac.png', max, to: 'webp' })).bytes).icc, p3);
  const same = await shrink(dressPng(encodePng(img, 1), { icc: plain }), { name: 'a.png', max }); assert.equal(pngExtras(same.bytes).icc, null); assert.ok(near(colour(png(same.bytes), 0.1, 0.1, 0.4, 0.9), [200, 100, 100], 3));
});

test('a profile that is too heavy for the limit is worked into the colours', async () => {
  const b = withIcc(await encodeJpeg(halves([200, 100, 100], [30, 160, 90]), { q: 95 }), heavy), r = await shrink(b, { name: 'scan.jpg', max: 9000 }), img = await jpeg(r.bytes);
  assert.ok(r.after <= 9000, `${r.after}`); assert.equal(iccOf(r.bytes), null);
  assert.ok(near(colour(img, 0.1, 0.1, 0.4, 0.9), [215, 93, 97], 4), String(colour(img, 0.1, 0.1, 0.4, 0.9))); assert.ok(near(colour(img, 0.6, 0.1, 0.9, 0.9), [0, 163, 82], 6));
});

test('print colours become screen colours, with and without a print profile', async () => {
  // Stored upside down, the way Adobe programs do it: 0 is full ink. Left: a dark green with 60% black. Right: only cyan
  const b = await encodeJpeg(halves([80, 220, 100, 102], [0, 255, 255, 255], 4), { q: 95 });
  assert.equal(jpegInfo(b).n, 4);
  const bare = await shrink(b, { name: 'flyer.jpg', max: 9000 }), img = await jpeg(bare.bytes);
  assert.ok(near(colour(img, 0.1, 0.1, 0.4, 0.9), [32, 88, 40], 6), String(colour(img, 0.1, 0.1, 0.4, 0.9))); assert.ok(near(colour(img, 0.6, 0.1, 0.9, 0.9), [2, 253, 253], 6)); assert.match(bare.notes.join(), /CMYK/);
  // A profile with the smallest possible table: paper, and what each mix of full inks looks like on it
  const lab = (L, x, y) => [Math.round(L * 2.55), x + 128, y + 128], mix = Array.from({ length: 16 }, (_, k) => (k & 1 ? lab(0, 0, 0) : k & 8 ? lab(55, -37, -50) : lab(100, 0, 0))), line = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const table = Buffer.concat([Buffer.from('mft1\0\0\0\0'), Buffer.from([4, 3, 2, 0]), Buffer.alloc(36), line, line, line, line, Buffer.from(mix.flat()), line, line, line]), known = await shrink(withIcc(b, profile('CMYK', 'Lab', { A2B0: table })), { name: 'flyer.jpg', max: 9000 });
  assert.ok(near(colour(await jpeg(known.bytes), 0.6, 0.1, 0.9, 0.9), [0, 158, 224], 8), String(colour(await jpeg(known.bytes), 0.6, 0.1, 0.9, 0.9)));
});

test('a PNG or WebP that says which way is up still says so, and a JPG is turned', async () => {
  const w = await decodeWebp(file('photo.webp')), turned = dressWebp(file('photo.webp'), { up: 6 }, w.w, w.h), side = dressPng(encodePng(w, 1), { up: 8 });
  const a = await shrink(turned, { name: 'a.webp', max: 15000 }); assert.equal(webpExtras(a.bytes).up, 6); assert.ok(webpInfo(a.bytes).w > webpInfo(a.bytes).h === w.w > w.h);
  const b = await shrink(turned, { name: 'a.webp', max: 15000, to: 'jpg' }), i = jpegInfo(b.bytes); assert.equal(i.w > i.h, w.h > w.w); assert.equal(i.orientation, 1);
  assert.equal(pngExtras((await shrink(side, { name: 'a.png', max: 40000, keep: true })).bytes).up, 8);
});

test('a HEIC with several pictures inside gives the main one', async () => {
  const img = await jpeg((await shrink(file('two.heic'), { name: 'two.heic', max: 9000 })).bytes);
  assert.ok(colour(img, 0.3, 0.3, 0.5, 0.5)[0] < 150, 'not the red one that comes first');
});

test('BMP files with colour masks, 16 bits or run-length packing', () => {
  const u16 = (v) => [v & 255, v >> 8], le = (v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24];
  const bmp = (bits, pack, after, data) => { const at = 54 + after.length; return Uint8Array.from([0x42, 0x4d, ...le(at + data.length), 0, 0, 0, 0, ...le(at), ...le(40), ...le(4), ...le(2), 1, 0, ...u16(bits), ...le(pack), ...le(data.length), ...le(0), ...le(0), ...le(pack === 1 ? 3 : 0), ...le(0), ...after, ...data]); };
  const want = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255], both = (row) => [...row, ...row], ok = (b) => assert.ok(near([...decodeBmp(b).d], both(want), 1), String(decodeBmp(b).d));
  ok(bmp(32, 3, [...le(0xff), ...le(0xff00), ...le(0xff0000)], both([...le(0xff), ...le(0xff00), ...le(0xff0000), ...le(0xffffff)]))); // red comes first here, not blue
  ok(bmp(16, 3, [...le(0xf800), ...le(0x7e0), ...le(0x1f)], both([...u16(0xf800), ...u16(0x7e0), ...u16(0x1f), ...u16(0xffff)])));
  ok(bmp(16, 0, [], both([...u16(0x7c00), ...u16(0x3e0), ...u16(0x1f), ...u16(0x7fff)])));
  const list = [0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0]; // red, green, blue
  assert.deepEqual([...decodeBmp(bmp(8, 1, list, [2, 0, 1, 1, 0, 0, 0, 3, 2, 1, 0, 0, 0, 1])).d], [0, 0, 255, 0, 255, 0, 255, 0, 0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 0]);
});
