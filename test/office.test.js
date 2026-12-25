import test from 'node:test';
import assert from 'node:assert/strict';
import { explain, shrink } from '../src/index.js';
import { Zip } from '../src/zip.js';
import { openOffice } from '../src/office/open.js';
import { jpegInfo } from '../src/raster/jpeg.js';
import { encodePng } from '../src/raster/png.js';
import { file, jpeg, sample } from './tools.js';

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

test('single quotes, odd spacing and closing tags in the package lists change nothing', async () => {
  // Not every program writes these lists the way Office does. A link that is missed loses a picture, a kind that is listed twice makes Office call the file damaged.
  const z = Zip.read(deck), odd = (t) => t.replace(/<(Relationship|Default|Override)\s([^>]*?)\/>/g, (_, tag, a) => `<${tag} ${a.replace(/(\w+)="([^"]*)"/g, "$1 = '$2'")}></${tag}>`), read = (zip, n) => new TextDecoder().decode(zip.get(n));
  for (const n of z.names()) if (/\.rels$|^\[Content/.test(n)) z.set(n, new TextEncoder().encode(odd(read(z, n))));
  assert.match(read(z, '[Content_Types].xml'), /Extension = 'xml'/);
  // A photo kept as PNG becomes a JPG, so it gets a new name, and every list has to follow
  const pic = z.names().find((n) => /media\/image1\.jpg$/.test(n)), png = pic.replace(/\.jpg$/, '.png'); z.set(png, encodePng(await jpeg(file('turned.jpg')), 1)); z.remove(pic);
  for (const n of z.names()) if (/\.rels$/.test(n)) z.set(n, new TextEncoder().encode(read(z, n).replaceAll('image1.jpg', 'image1.png')));
  const was = openOffice(z.write()), r = await shrink(z.write(), { name: 'deck.pptx', max: 8e5 }), now = openOffice(r.bytes);
  assert.ok(r.after <= 8e5); assert.ok(!now.zip.has(png) && now.zip.has(png.replace('.png', '.jpeg')), now.zip.names().filter((n) => /media/.test(n)).join(' '));
  for (const [part, list] of was.rels) for (const [id, x] of list) if (was.used.has(x.part) && !/thumbnail/.test(x.type)) { const y = now.rels.get(part)?.get(id); assert.ok(y && now.zip.has(y.part), `${part} ${id} ${x.part}`); }
  const kinds = [...read(now.zip, '[Content_Types].xml').matchAll(/<Default[^>]*Extension\s*=\s*["'](\w+)["']/g)].map((m) => m[1].toLowerCase());
  assert.equal(new Set(kinds).size, kinds.length, kinds.join(' ')); for (const n of now.zip.names()) if (/media\//.test(n)) assert.ok(kinds.includes(n.split('.').pop().toLowerCase()), n);
});

test('links to the web stay, also in a sheet that links to nothing else', async () => {
  const z = new Zip(), put = (n, x) => z.set(n, new TextEncoder().encode(x)), T = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', web = `<Relationships><Relationship Id="rId1" Type="${T}/hyperlink" Target="https://oldport.ae/" TargetMode="External"/></Relationships>`;
  put('[Content_Types].xml', '<Types><Default Extension="rels" ContentType="a"/><Default Extension="xml" ContentType="b"/></Types>');
  put('_rels/.rels', `<Relationships><Relationship Id="rId1" Type="${T}/officeDocument" Target="xl/workbook.xml"/></Relationships>`); put('xl/workbook.xml', '<workbook/>');
  put('xl/_rels/workbook.xml.rels', `<Relationships><Relationship Id="rId1" Type="${T}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  put('xl/worksheets/sheet1.xml', '<worksheet><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks></worksheet>'); put('xl/worksheets/_rels/sheet1.xml.rels', web); put('xl/left/over.xml', '<nobody links="here"/>');
  const r = Zip.read((await shrink(z.write(), { name: 'links.xlsx', max: 100 })).bytes);
  assert.equal(new TextDecoder().decode(r.get('xl/worksheets/_rels/sheet1.xml.rels') ?? new Uint8Array()), web); assert.ok(!r.has('xl/left/over.xml'));
});

test('Excel: the cells a picture is pinned to decide its size, not the old size written in it', () => {
  // Column B is 20 characters wide (145 pixels), row 3 is 60 points high. Everything else is standard: 64 pixels and 15 points.
  const z = new Zip(), put = (n, x) => z.set(n, new TextEncoder().encode(x)), R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', rel = (id, type, to) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${to}"/>`, rels = (...r) => `<Relationships>${r.join('')}</Relationships>`;
  const pic = (id, turn = '') => `<xdr:pic><xdr:blipFill><a:blip r:embed="${id}"/></xdr:blipFill><xdr:spPr><a:xfrm${turn}><a:ext cx="914400" cy="914400"/></a:xfrm></xdr:spPr></xdr:pic>`, cell = (t, c, r) => `<xdr:${t}><xdr:col>${c}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:${t}>`;
  put('_rels/.rels', rels(rel('rId1', 'officeDocument', 'xl/workbook.xml'))); put('xl/workbook.xml', '<workbook/>'); put('xl/_rels/workbook.xml.rels', rels(rel('rId1', 'worksheet', 'worksheets/sheet1.xml')));
  put('xl/worksheets/sheet1.xml', '<worksheet><sheetFormatPr defaultRowHeight="15"/><cols><col min="2" max="2" width="20.7109375" customWidth="1"/></cols><sheetData><row r="3" ht="60" customHeight="1"/></sheetData><drawing r:id="rId1"/></worksheet>');
  put('xl/worksheets/_rels/sheet1.xml.rels', rels(rel('rId1', 'drawing', '../drawings/drawing1.xml')));
  put('xl/drawings/drawing1.xml', `<xdr:wsDr><xdr:twoCellAnchor>${cell('from', 0, 0)}${cell('to', 10, 10)}${pic('rId1')}</xdr:twoCellAnchor><xdr:oneCellAnchor>${cell('from', 0, 0)}<xdr:ext cx="4572000" cy="2743200"/>${pic('rId2')}</xdr:oneCellAnchor><xdr:absoluteAnchor><xdr:pos x="0" y="0"/><xdr:ext cx="457200" cy="2743200"/>${pic('rId3', ' rot="5400000"')}</xdr:absoluteAnchor></xdr:wsDr>`);
  put('xl/drawings/_rels/drawing1.xml.rels', rels(...[1, 2, 3].map((n) => rel(`rId${n}`, 'image', `../media/image${n}.png`)))); for (const n of [1, 2, 3]) z.set(`xl/media/image${n}.png`, file('screen.png'));
  const { shown } = openOffice(z.write()), size = (n) => { const s = shown.get(`xl/media/image${n}.png`); return [s.w, s.h].map((v) => +v.toFixed(2)); };
  assert.deepEqual(size(1), [+((9 * 64 + 145) / 96).toFixed(2), +((9 * 15 + 60) / 72).toFixed(2)]);
  assert.deepEqual(size(2), [5, 3]);
  assert.deepEqual(size(3), [3, 1], 'turned on its side, and never smaller than it says');
});

test('OpenDocument: a cropped or repeating picture keeps its pixels, others are resized', async () => {
  // OpenDocument stores a crop in centimetres of the picture's own size. With fewer pixels the crop would move.
  const z = new Zip(), pic = Zip.read(deck).get('ppt/media/image1.jpg'), style = (n, clip) => `<style:style style:name="${n}" style:family="graphic"><style:graphic-properties fo:clip="rect(0cm, ${clip}cm, 0cm, 0cm)"/></style:style>`, frame = (st, n) => `<draw:frame draw:style-name="${st}" svg:width="12cm" svg:height="8cm"><draw:image xlink:href="Pictures/${n}.jpg"/></draw:frame>`;
  z.set('mimetype', new TextEncoder().encode('application/vnd.oasis.opendocument.presentation'));
  z.set('content.xml', new TextEncoder().encode(`<office:document-content>${style('a', '26.3')}${style('b', '0')}${frame('a', 'cropped')}${frame('b', 'plain')}</office:document-content>`));
  z.set('styles.xml', new TextEncoder().encode('<office:styles><draw:fill-image draw:name="x" xlink:href="Pictures/pattern.jpg"/></office:styles>'));
  ['cropped', 'plain', 'pattern'].forEach((n, i) => { const b = pic.slice(); b[b.length - 3] = i; z.set(`Pictures/${n}.jpg`, b); });
  const r = await shrink(z.write(), { name: 'a.odp', max: 2.4e6 }), out = Zip.read(r.bytes), wide = (n) => jpegInfo(out.get(`Pictures/${n}.jpg`)).w, was = jpegInfo(pic).w;
  assert.ok(r.after <= 2.4e6); assert.equal(wide('cropped'), was); assert.equal(wide('pattern'), was); assert.ok(wide('plain') < was);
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
