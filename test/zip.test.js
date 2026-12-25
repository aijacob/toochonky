import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import './tools.js';
import { shrink } from '../src/index.js';
import { Zip } from '../src/zip.js';
import { crc32 } from '../src/bytes.js';
import { file, sample } from './tools.js';

const bin = (s) => Uint8Array.from(Buffer.from(s, 'latin1')), txt = (b) => new TextDecoder().decode(b), code = (c) => (e) => e.code === c && e.message.length > 15;
const u = (n, v) => { const b = Buffer.alloc(n); if (n === 8) b.writeBigUInt64LE(BigInt(v)); else b.writeUIntLE(v, 0, n); return b; };

/** A zip writer of its own, so the tests do not check our writer with our reader. */
function pack(list, { zip64 = false, junk = '' } = {}) {
  const parts = [Buffer.from(junk)], dir = [];
  let at = junk.length;
  for (const { name, data = Buffer.alloc(0), method = 0, flags = 0, extra = Buffer.alloc(0), made = 20, outer = 0, time = 0x5a215c3a, crc = crc32(data), body = method === 8 ? deflateRawSync(data) : data } of list) {
    const n = Buffer.from(name), same = [u(2, flags), u(2, method), u(4, time), u(4, crc)];
    const local = Buffer.concat([u(4, 0x04034b50), u(2, 20), ...same, u(4, body.length), u(4, data.length), u(2, n.length), u(2, 0), n]);
    const x = Buffer.concat([zip64 ? Buffer.concat([u(2, 1), u(2, 24), u(8, data.length), u(8, body.length), u(8, at)]) : Buffer.alloc(0), extra]), z = (v) => (zip64 ? u(4, 0xffffffff) : u(4, v));
    dir.push(Buffer.concat([u(4, 0x02014b50), u(2, made), u(2, 20), ...same, z(body.length), z(data.length), u(2, n.length), u(2, x.length), u(2, 0), u(2, 0), u(2, 0), u(4, outer), z(at), n, x]));
    parts.push(local, Buffer.from(body)); at += local.length + body.length;
  }
  const cd = Buffer.concat(dir), n = list.length, end64 = zip64 ? Buffer.concat([u(4, 0x06064b50), u(8, 44), u(2, 45), u(2, 45), u(4, 0), u(4, 0), u(8, n), u(8, n), u(8, cd.length), u(8, at), u(4, 0x07064b50), u(4, 0), u(8, at + cd.length), u(4, 1)]) : Buffer.alloc(0);
  return new Uint8Array(Buffer.concat([...parts, cd, end64, u(4, 0x06054b50), u(4, 0), u(2, zip64 ? 0xffff : n), u(2, zip64 ? 0xffff : n), u(4, zip64 ? 0xffffffff : cd.length), u(4, zip64 ? 0xffffffff : at), u(2, 0)]));
}
/** The names in the index exactly as stored, with their flags and attributes. */
function index(b) {
  const v = Buffer.from(b), out = [];
  let at = v.readUInt32LE(v.length - 6);
  for (let n = v.readUInt16LE(v.length - 12); n > 0; n--) { const len = v.readUInt16LE(at + 28); out.push({ name: v.subarray(at + 46, at + 46 + len).toString('latin1'), utf8: !!(v.readUInt16LE(at + 8) & 0x800), method: v.readUInt16LE(at + 10), time: v.readUInt32LE(at + 12), made: v.readUInt16LE(at + 4), outer: v.readUInt32LE(at + 38) }); at += 46 + len + v.readUInt16LE(at + 30) + v.readUInt16LE(at + 32); }
  return out;
}
const words = Buffer.from('Old Port keeps its papers in order.\n'.repeat(200)), photo = Buffer.from(file('turned.jpg'));

test('a zip keeps old style names, empty folders, dates and permissions', async () => {
  // Windows used to write names in the code page of the computer. Read as UTF-8, these two would become the same name
  const names = ['B\x81ro.txt', 'B\x94ro.txt'], b = pack([
    { name: bin(names[0]), data: words, method: 0 }, { name: bin(names[1]), data: photo }, { name: 'empty/' }, { name: Buffer.from('Größe/Rechnung.txt'), data: words, flags: 0x800 },
    { name: 'run.sh', data: words, made: 0x0314, outer: 0o100755 * 65536 }, { name: 'link', data: Buffer.from('run.sh'), made: 0x0314, outer: 0o120777 * 65536 }]);
  for (const max of [undefined, 90000]) {
    const r = await shrink(b, { name: 'office.zip', max }), now = index(r.bytes), was = index(b);
    assert.deepEqual(now.map(({ method, ...x }) => x), was.map(({ method, ...x }) => x));
    if (max) { assert.ok(r.after <= max, `${r.after}`); assert.equal(txt(Zip.read(r.bytes).get('run.sh')), String(words)); }
  }
});

test('a zip with the Unicode name next to the old one gets the Unicode name', async () => {
  const old = bin('?.txt'), real = Buffer.from('報告.txt'), extra = Buffer.concat([u(2, 0x7075), u(2, 5 + real.length), u(1, 1), u(4, crc32(old)), real]);
  const r = await shrink(pack([{ name: old, data: words, extra }]), { name: 'a.zip' }), [e] = index(r.bytes);
  assert.deepEqual([Buffer.from(e.name, 'latin1').toString(), e.utf8], ['報告.txt', true]);
});

test('Zip64, junk in front, and folders split by backslashes', async () => {
  for (const o of [{ zip64: true }, { junk: 'MZ self extracting stub ' }, { zip64: true, junk: 'MZ stub' }]) {
    const z = Zip.read(pack([{ name: 'a\\b.txt', data: words, method: 8 }, { name: 'c.txt', data: words }], o));
    assert.deepEqual(z.names(), ['a/b.txt', 'c.txt']); assert.equal(txt(z.get('a/b.txt')), String(words)); assert.equal(txt(z.get('c.txt')), String(words));
    assert.deepEqual(index(z.write()).map((e) => e.name), ['a\\b.txt', 'c.txt'], 'found under the usual name, written as it was');
  }
});

test('entries packed in a way only some programs know are passed on untouched', async () => {
  const odd = Buffer.from('pretend this is LZMA'.repeat(9)), r = await shrink(pack([{ name: 'odd.bin', data: words, body: odd, method: 14 }, { name: 'photo.jpg', data: photo }]), { name: 'a.zip', max: 80000 });
  const z = Zip.read(r.bytes), e = z.entries.get('odd.bin');
  assert.ok(r.after <= 80000, `${r.after}`); assert.equal(e.method, 14); assert.equal(e.crc, crc32(words)); assert.deepEqual(Buffer.from(z.packed(e)), odd);
});

test('a broken file inside is reported, not made to look healthy', async () => {
  const b = pack([{ name: 'words.txt', data: words, crc: 12345 }, { name: 'photo.jpg', data: photo }]);
  await assert.rejects(shrink(b, { name: 'a.zip', max: 60000 }), code('damaged'));
  const cut = pack([{ name: 'a.txt', data: words }, { name: 'b.txt', data: words }]), end = cut.length - 22; cut[end + 8] = cut[end + 10] = 3; // the index promises three files and lists two
  await assert.rejects(shrink(cut, { name: 'a.zip', max: 100 }), code('damaged'));
});

test('apps and other files that only happen to be zips are left alone', async () => {
  for (const name of ['game.apk', 'tool.jar', 'chair.usdz']) await assert.rejects(shrink(pack([{ name: 'a.txt', data: words }]), { name, max: 1000 }), code('unsupported'));
  assert.equal((await shrink(pack([{ name: '01.jpg', data: photo }]), { name: 'comic.cbz', max: 60000 })).status, 'done');
});

test('an Office file with a damaged table of contents is reported, not emptied', async () => {
  const z = Zip.read(sample('old-port-office-refit.pptx')); z.set('_rels/.rels', '<?xml version="1.0"?>\nBROKEN');
  await assert.rejects(shrink(z.write(), { name: 'deck.pptx', max: 1e6 }), code('damaged'));
});

test('an Office file that writes its lists in lower case keeps them', async () => {
  const z = Zip.read(sample('old-port-office-refit.pptx')), types = z.get('[Content_Types].xml'); z.rename('[Content_Types].xml', '[content_types].xml'); z.rename('_rels/.rels', '_RELS/.rels');
  const out = Zip.read((await shrink(z.write(), { name: 'deck.pptx', max: 5e6 })).bytes);
  assert.ok(out.names().includes('[content_types].xml')); assert.ok(out.names().includes('_RELS/.rels')); assert.ok(txt(out.get('[content_types].xml')).length > types.length * 0.8);
});

test('a signed Office file is refused, and loses the signature when told to go on', async () => {
  const z = Zip.read(sample('old-port-office-refit.pptx')), T = 'http://schemas.openxmlformats.org/package/2006/relationships/digital-signature';
  z.set('_xmlsignatures/origin.sigs', ''); z.set('_xmlsignatures/_rels/origin.sigs.rels', `<Relationships><Relationship Id="rId1" Type="${T}/signature" Target="sig1.xml"/></Relationships>`); z.set('_xmlsignatures/sig1.xml', '<Signature/>');
  z.set('_rels/.rels', txt(z.get('_rels/.rels')).replace('</Relationships>', `<Relationship Id="rId99" Type="${T}/origin" Target="_xmlsignatures/origin.sigs"/></Relationships>`));
  const b = z.write();
  await assert.rejects(shrink(b, { name: 'deck.pptx', max: 1e6 }), code('signed'));
  const r = await shrink(b, { name: 'deck.pptx', max: 1e6, anyway: true }), out = Zip.read(r.bytes);
  assert.ok(r.after <= 1e6); assert.ok(!out.names().some((n) => /xmlsignatures/.test(n))); assert.doesNotMatch(txt(out.get('_rels/.rels')), /xmlsignatures/); assert.match(r.notes[0], /signature is gone/);
});
