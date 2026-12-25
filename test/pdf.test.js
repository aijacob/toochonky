import test from 'node:test';
import assert from 'node:assert/strict';
import { shrink, explain } from '../src/index.js';
import { openPdf } from '../src/pdf/shrink.js';
import { chars, colour, drawn, file, near, sample, text } from './tools.js';

test('a scanned contract fits, and its pages still match', async () => {
  const b = sample('signed-contract-scan.pdf');
  for (const max of [1e6, 5e5, 1e5]) {
    const r = await shrink(b, { name: 'scan.pdf', max });
    assert.equal(r.status, 'done'); assert.ok(r.after <= max, `${r.after} is over ${max}`);
    assert.equal(r.raw.check.bad.size, 0); assert.equal(r.raw.check.pages, 3);
    assert.ok(r.like > 0.96, `likeness ${r.like} at ${max}`);
  }
});

test('blue ink stays blue and red ink stays red', async () => {
  const r = await shrink(sample('signed-contract-scan.pdf'), { name: 'scan.pdf', max: 2e5 }), page = await drawn(r.bytes, 2, 1);
  const marks = (box, want) => { const [x0, y0, x1, y1] = box; let n = 0; for (let y = Math.floor(y0 * page.h); y < y1 * page.h; y++) for (let x = Math.floor(x0 * page.w); x < x1 * page.w; x++) { const i = (y * page.w + x) * 3; if (want(page.d[i], page.d[i + 1], page.d[i + 2])) n++; } return n; };
  assert.ok(marks([0.1, 0.13, 0.5, 0.25], (r, g, b) => b > r + 50) > 100, 'the signature');
  assert.ok(marks([0.5, 0.28, 0.95, 0.52], (r, g, b) => r > b + 50) > 100, 'the stamp');
});

test('JPEG 2000 pictures keep their colours', async () => {
  const b = file('jpeg2000.pdf'), r = await shrink(b, { name: 'a.pdf', max: 6e4 }), before = await drawn(b), after = await drawn(r.bytes);
  assert.ok(r.after <= 6e4);
  for (const box of [[0.5, 0.18, 0.62, 0.28], [0.02, 0.3, 0.1, 0.5], [0.75, 0.5, 0.9, 0.6]]) assert.ok(near(colour(before, ...box), colour(after, ...box), 8), `${colour(before, ...box)} became ${colour(after, ...box)}`);
});

test('text can still be selected', async () => {
  const b = file('words.pdf'), r = await shrink(b, { name: 'words.pdf', max: 400 });
  assert.equal(await chars(r.bytes), await chars(b));
  assert.equal(r.status, 'closest');
  const page = await drawn(r.bytes);
  assert.ok(near(colour(page, 0.05, 0.9, 0.2, 0.98), [255, 0, 0], 2)); assert.ok(near(colour(page, 0.3, 0.9, 0.45, 0.98), [0, 0, 255], 2));
});

test('a signed PDF is only touched when told to', async () => {
  const b = file('signed.pdf');
  await assert.rejects(shrink(b, { name: 's.pdf', max: 500 }), { code: 'signed' });
  const r = await shrink(b, { name: 's.pdf', max: 500, anyway: true });
  assert.match(r.notes.join(' '), /signature in this PDF no longer counts/);
});

test('locked and restricted PDFs', async () => {
  await assert.rejects(shrink(file('password.pdf'), { max: 700 }), { code: 'locked', message: /needs a password/ });
  await assert.rejects(shrink(file('password.pdf'), { max: 700, password: 'wrong' }), { code: 'locked', message: /does not open/ });
  await assert.rejects(shrink(file('restricted.pdf'), { max: 700 }), { code: 'restricted' });
  const words = await chars(file('words.pdf'));
  for (const r of [await shrink(file('password.pdf'), { max: 700, password: 'sesame' }), await shrink(file('restricted.pdf'), { max: 700, anyway: true })]) { assert.equal(await chars(r.bytes), words); assert.ok(!text(r.bytes).includes('/Encrypt')); }
  assert.equal((await explain(file('restricted.pdf'))).facts[0], '1 page', 'looking is always allowed');
});

test('rights that Adobe granted to the original are not carried over', async () => {
  const r = await shrink(file('reader-rights.pdf'), { max: 600 }), { doc } = await openPdf(r.bytes);
  assert.equal(doc.root().get('Perms'), undefined);
});

test('old versions and leftovers go, and the report names them', async () => {
  // Saving a PDF again and again appends new versions and keeps the old ones inside
  const first = file('jpeg2000.pdf'), page = '\n3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 6 0 R>>\nendobj\n6 0 obj\n<</Length 27>>stream\n0 0.5 0 rg 0 0 300 200 re f\nendstream\nendobj\n';
  const at = first.length + 1, tail = `${page}xref\n3 1\n${String(at).padStart(10, '0')} 00000 n \n6 1\n${String(first.length + page.indexOf('6 0 obj')).padStart(10, '0')} 00000 n \ntrailer\n<</Size 7/Root 1 0 R/Prev ${/startxref\n(\d+)/.exec(text(first))[1]}>>\nstartxref\n${first.length + page.length}\n%%EOF`;
  const b = new Uint8Array(Buffer.concat([first, Buffer.from(tail)])), why = await explain(b), r = await shrink(b, { max: 5000 });
  assert.equal(why.parts[0].name, 'Leftovers');
  assert.ok(r.after < 1500, `${r.after}`);
  assert.ok(near(colour(await drawn(r.bytes), 0.2, 0.2, 0.8, 0.8), [0, 128, 0], 2));
});

test('the result is never bigger than the original', async () => {
  const b = file('words.pdf'), first = await shrink(b, { name: 'w.pdf', max: 300 }), again = await shrink(first.bytes, { name: 'w.pdf', max: 300 });
  assert.equal(again.status, 'closest'); assert.equal(again.bytes, first.bytes); assert.equal(again.after, first.after);
});

test('without a limit it stops before anyone could tell', async () => {
  const r = await shrink(sample('signed-contract-scan.pdf'), {});
  assert.equal(r.status, 'done'); assert.ok(r.like > 0.98); assert.ok(r.after < r.before / 3);
});
