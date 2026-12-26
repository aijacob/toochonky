// Files from the internet are broken in every possible way. Whatever comes in, the answer must be a result or a
// clear message, never a crash, a hang or a file that is quietly wrong.
import test from 'node:test';
import assert from 'node:assert/strict';
import { explain, shrink } from '../src/index.js';
import { Zip } from '../src/zip.js';
import { file, sample } from './tools.js';
import { entries, parseXml, serialize } from '../src/xml.js';

const KNOWN = ['damaged', 'locked', 'restricted', 'signed', 'unsupported', 'too-big', 'too-long', 'old', 'empty'];
const random = (seed) => () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 8) / 2 ** 24;
async function survives(b, name, limit) {
  for (const job of [() => explain(b, { name }), () => shrink(b, { name, max: limit })]) {
    let done; const late = new Promise((_, no) => { done = setTimeout(() => no(new Error(`${name} hangs`)), 60000); });
    try { const r = await Promise.race([job(), late]); if (r.bytes && r.status === 'done') assert.ok(r.bytes.length <= limit); } catch (e) { assert.ok(KNOWN.includes(e.code), `${name}: ${e.stack}`); assert.ok(e.message.length > 12); } finally { clearTimeout(done); }
  }
}

for (const name of ['words.pdf', 'jpeg2000.pdf', 'turned.jpg', 'cutout.png', 'screen.png', 'photo.webp', 'photo.heic', 'small.bmp', 'move.gif', 'ink.jpg']) test(`${name}, cut short and scratched`, async () => {
  const b = file(name), r = random(name.length * 7919);
  for (const part of [0.02, 0.3, 0.75, 0.99]) await survives(b.slice(0, Math.floor(b.length * part)), name, Math.round(b.length * 0.3));
  for (let k = 0; k < 4; k++) { const c = b.slice(); for (let i = 0; i < 6 + k * 20; i++) c[Math.floor(r() * (k % 2 ? c.length : Math.min(c.length, 3000)))] = Math.floor(r() * 256); await survives(c, name, Math.round(b.length * 0.3)); }
});

test('a deck, cut short and scratched', async () => {
  const b = sample('old-port-office-refit.pptx'), r = random(99);
  await survives(b.slice(0, b.length >> 1), 'deck.pptx', 1e6);
  for (let k = 0; k < 2; k++) { const c = b.slice(); for (let i = 0; i < 30; i++) c[c.length - 1 - Math.floor(r() * 4000)] = Math.floor(r() * 256); await survives(c, 'deck.pptx', 3e6); }
});

test('a picture that claims to be enormous', async () => {
  const b = file('screen.png').slice(); new DataView(b.buffer).setUint32(16, 900000); new DataView(b.buffer).setUint32(20, 900000);
  await assert.rejects(shrink(b, { name: 'big.png', max: 1000 }), (e) => KNOWN.includes(e.code));
});

test('a file that unpacks to far more than it holds', async () => {
  const z = Zip.read(sample('old-port-office-refit.pptx'));
  z.set('ppt/media/image1.jpg', new Uint8Array(3e8));
  await survives(z.write(), 'bomb.pptx', 1e6);
});

test('nonsense with a familiar name', async () => {
  const r = random(5), junk = Uint8Array.from({ length: 5000 }, () => Math.floor(r() * 256));
  for (const name of ['a.pdf', 'a.pptx', 'a.jpg', 'a']) await survives(junk, name, 1000);
  await assert.rejects(shrink(new Uint8Array(0), { name: 'a.pdf', max: 10 }), { code: 'empty' });
});

test('a small file that is broken at the end cannot keep it busy', () => {
  // unclosed tags and comments after the last ">" used to take hours
  for (const junk of ['<', '<!--', '<a ', '<a b="', '<![CDATA[', '<?x ', '</a ']) {
    const src = `<a><b c="1">Total 5</b></a>${junk.repeat(Math.ceil(300_000 / junk.length))}`, t = Date.now(), root = parseXml(src);
    assert.ok(Date.now() - t < 10_000, junk);
    assert.equal(root.children[0].children[0].children[0].text, 'Total 5');
    assert.equal(serialize(root), src, junk);
  }
});
test('parts nested without end are refused with a clear message', () => {
  assert.throws(() => parseXml('<a>'.repeat(100_000)), { code: 'damaged' });
  const ok = `${'<a>'.repeat(900)}5${'</a>'.repeat(900)}`;
  assert.equal(serialize(parseXml(ok)), ok);
});
test('unfinished entries in a list file are read once', () => {
  const t = Date.now();
  entries('<Override PartName="a" '.repeat(20_000), 'Override', () => '');
  assert.ok(Date.now() - t < 5_000);
});
