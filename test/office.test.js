import test from 'node:test';
import assert from 'node:assert/strict';
import { explain, shrink } from '../src/index.js';
import { Zip } from '../src/zip.js';
import { file, sample } from './tools.js';

const deck = sample('old-port-office-refit.pptx');
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

test('a heavy deck fits, and everything but the pictures is untouched', async () => {
  const r = await shrink(deck, { name: 'deck.pptx', max: 1e6 }), a = Zip.read(deck), b = Zip.read(r.bytes);
  assert.equal(r.status, 'done'); assert.ok(r.after <= 1e6); assert.ok(r.after > 6e5, 'and uses the room it has');
  assert.ok(r.like > 0.98);
  assert.equal(a.names().filter((n) => /slides\/slide\d+\.xml$/.test(n)).length, 5);
  for (const n of a.names()) if (/slides\/slide\d+\.xml$|charts?\/|embeddings\//.test(n)) assert.ok(same(a.get(n), b.get(n)), n);
  for (const n of b.names()) if (n.endsWith('.rels')) { const dir = n.replace(/_rels\/[^/]+$/, ''); for (const m of new TextDecoder().decode(b.get(n)).matchAll(/<Relationship [^>]*Target="([^"]+)"[^>]*>/g)) if (!/TargetMode="External"/.test(m[0])) { const t = m[1].startsWith('/') ? m[1].slice(1) : new URL(m[1], `http://x/${dir}`).pathname.slice(1); assert.ok(b.has(t), `${n} points to ${t}`); } }
});

test('the report says which slides are heavy', async () => {
  const why = await explain(deck, { name: 'deck.pptx' });
  assert.equal(why.label, 'PowerPoint deck'); assert.equal(why.parts[0].name, 'Pictures');
  assert.match(why.headline, /pictures with far more detail than the slide can show/);
  assert.match(why.big[0].name, /Picture on slide \d/);
});

test('the same picture used twice is stored once', async () => {
  const z = Zip.read(deck), name = z.names().find((n) => /media\/image\d+\.jpe?g$/.test(n)), copy = name.replace(/image\d+/, 'image99');
  z.set(copy, z.get(name));
  const slide = 'ppt/slides/_rels/slide5.xml.rels', xml = new TextDecoder().decode(z.get(slide));
  z.set(slide, new TextEncoder().encode(xml.replace('</Relationships>', `<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${copy.split('/').pop()}"/></Relationships>`)));
  const r = await shrink(z.write(), { name: 'deck.pptx', max: 7e6 }), out = Zip.read(r.bytes);
  assert.ok(!(out.has(copy) && out.has(name)), 'one of the two is gone');
  assert.match(r.notes.join(' '), /stored once/);
});

test('old and locked Office files get a clear answer', async () => {
  const old = new Uint8Array(2048); old.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  await assert.rejects(shrink(old, { name: 'old.ppt', max: 1000 }), (e) => ['old', 'locked'].includes(e.code) && e.message.length > 20);
});

test('a zip keeps its names and folders', async () => {
  const z = new Zip();
  z.set('photos/turned.jpg', file('turned.jpg')); z.set('scan.pdf', file('jpeg2000.pdf')); z.set('notes/read me.txt', new TextEncoder().encode('Old Port\n'.repeat(40)));
  const b = z.write(), r = await shrink(b, { name: 'all.zip', max: 2e5 }), out = Zip.read(r.bytes);
  assert.ok(r.after <= 2e5, `${r.after}`);
  assert.deepEqual(out.names().sort(), ['notes/read me.txt', 'photos/turned.jpg', 'scan.pdf']);
  assert.equal(new TextDecoder().decode(out.get('notes/read me.txt')), 'Old Port\n'.repeat(40));
});
