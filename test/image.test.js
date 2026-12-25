import test from 'node:test';
import assert from 'node:assert/strict';
import { shrink, shrinkAll } from '../src/index.js';
import { decodeWebp } from '../src/image/webp.js';
import { gifInfo } from '../src/image/gif.js';
import { jpegInfo } from '../src/raster/jpeg.js';
import { colour, file, jpeg, near, png, text } from './tools.js';

test('a phone photo fits, stands upright and loses its camera data', async () => {
  const b = file('turned.jpg'), r = await shrink(b, { name: 'a.jpg', max: 6e4 }), img = await jpeg(r.bytes);
  assert.ok(r.after <= 6e4 && r.after > 4e4, `${r.after}`);
  assert.ok(img.w > img.h, 'wide, the way it was taken');
  assert.ok(near(colour(img, 0.565, 0.2, 0.61, 0.27), [207, 60, 35], 30), `the red circle is where it should be: ${colour(img, 0.565, 0.2, 0.61, 0.27)}`);
  assert.ok(!text(r.bytes).includes('Test camera'));
});

test('a form that wants 20 to 50 KB gets exactly that', async () => {
  for (const name of ['turned.jpg', 'photo.heic', 'photo.webp', 'small.bmp', 'cutout.png']) { const r = await shrink(file(name), { name, max: 50000, min: 20480 }); assert.ok(r.after <= 50000 && r.after >= 20480, `${name} ${r.after}`); }
  const tiny = await shrink(file('turned.jpg'), { name: 'a.jpg', max: 8000 }), padded = await shrink(tiny.bytes, { name: 'a.jpg', max: 50000, min: 20480 });
  assert.ok(padded.after >= 20480 && padded.after <= 50000); assert.equal((await jpeg(padded.bytes)).w, (await jpeg(tiny.bytes)).w);
});

test('file types change only for a reason', async () => {
  const heic = await shrink(file('photo.heic'), { name: 'IMG_1.HEIC', max: 6e4 }); assert.equal(heic.name, 'IMG_1.jpg'); assert.ok(jpegInfo(heic.bytes));
  const webp = await shrink(file('photo.webp'), { name: 'a.webp', max: 2e4 }); assert.equal(webp.name, 'a.webp'); assert.ok((await decodeWebp(webp.bytes)).w > 100);
  const kept = await shrink(file('cutout.png'), { name: 'a.png', max: 2e5, keep: true }); assert.equal(kept.name, 'a.png'); assert.equal(png(kept.bytes).n, 4);
  const asked = await shrink(file('screen.png'), { name: 's.png', to: 'webp' }); assert.equal(asked.name, 's.webp');
});

test('a screenshot stays a sharp PNG', async () => {
  const b = file('screen.png'), r = await shrink(b, { name: 's.png', max: Math.round(b.length * 0.6) }), a = png(b), c = png(r.bytes);
  assert.equal(r.status, 'done'); assert.deepEqual([c.w, c.h], [a.w, a.h]);
});

test('what already fits is not touched', async () => {
  const b = file('screen.png'), r = await shrink(b, { name: 's.png', max: 1e6 });
  assert.equal(r.status, 'already'); assert.equal(r.bytes, b);
});

test('a GIF keeps its speed and its loop', async () => {
  const b = file('move.gif'), time = (g) => g.frames.reduce((a, f) => a + f.delay, 0), r = await shrink(b, { name: 'm.gif', max: 1.5e5 }), a = gifInfo(b), c = gifInfo(r.bytes);
  assert.ok(r.after <= 1.5e5, `${r.after}`); assert.equal(time(c), time(a)); assert.ok(text(r.bytes).includes('NETSCAPE2.0'));
});

test('several files share one total, and small ones are left alone', async () => {
  const files = ['turned.jpg', 'cutout.png', 'photo.webp'].map((name) => ({ name, bytes: file(name) })), r = await shrinkAll(files, { total: 3e5 });
  assert.ok(r.fits); assert.ok(r.after <= 3e5 && r.after > 1.8e5, `${r.after}`);
  assert.equal(r.files[2].result, null);
});
