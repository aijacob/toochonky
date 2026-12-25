// Everything needed to pull a picture out of a PDF and put a smaller one back in its place.
import { Name, PStr, Ref, Stream } from './parse.js';
import { fromLatin1, latin1 } from '../bytes.js';
import { jpegInfo } from '../raster/jpeg.js';
import { packRows } from '../raster/png.js';
import { View } from './render.js';
import { writePdf } from './write.js';

const N = (s) => Name.of(s);

/** What the numbers in a picture mean. */
export function space(doc, x, depth = 0) {
  const v = doc.resolve(x);
  if (depth > 6) return { kind: 'other', n: 0 };
  if (v instanceof Name) return { DeviceGray: { kind: 'grey', n: 1 }, G: { kind: 'grey', n: 1 }, CalGray: { kind: 'grey', n: 1 }, DeviceRGB: { kind: 'rgb', n: 3 }, RGB: { kind: 'rgb', n: 3 }, CalRGB: { kind: 'rgb', n: 3 }, DeviceCMYK: { kind: 'cmyk', n: 4 }, CMYK: { kind: 'cmyk', n: 4 } }[v.name] ?? { kind: 'other', n: 0 };
  if (!Array.isArray(v)) return { kind: 'other', n: 0 };
  const type = doc.resolve(v[0])?.name;
  if (v.length === 1) return space(doc, v[0], depth + 1);
  if (type === 'CalGray') return { kind: 'grey', n: 1 };
  if (type === 'CalRGB') return { kind: 'rgb', n: 3 };
  if (type === 'ICCBased') { const n = doc.num(doc.dict(v[1])?.get('N')); return n === 1 ? { kind: 'grey', n } : n === 3 ? { kind: 'rgb', n, icc: true } : n === 4 ? { kind: 'cmyk', n } : { kind: 'other', n }; }
  if (type === 'Separation') return { kind: 'spot', n: 1 };
  if (type === 'Lab') return { kind: 'other', n: 3 };
  if (type === 'DeviceN') return { kind: 'other', n: doc.array(v[1])?.length ?? 0 };
  if (type === 'Indexed' || type === 'I') {
    const base = space(doc, v[1], depth + 1), t = doc.resolve(v[3]);
    const table = t instanceof Stream ? doc.streamData(t).data : t instanceof PStr ? fromLatin1(t.value) : new Uint8Array(0);
    return { kind: 'indexed', n: 1, base, baseObj: v[1], table, hival: doc.num(v[2]) };
  }
  return { kind: 'other', n: 0 };
}

/** Sort a picture into the few kinds we know how to handle. Anything unusual stays exactly as it is. */
export function describe(doc, num, use) {
  const s = doc.get(num), d = s.dict, w = doc.num(d.get('Width') ?? d.get('W')), h = doc.num(d.get('Height') ?? d.get('H'));
  const stencil = doc.resolve(d.get('ImageMask')) === true, bits = stencil ? 1 : doc.num(d.get('BitsPerComponent') ?? d.get('BPC'), 8);
  const f = doc.resolve(d.get('Filter')), filters = (Array.isArray(f) ? f.map((x) => doc.resolve(x)?.name) : f instanceof Name ? [f.name] : []), codec = { DCTDecode: 'jpeg', DCT: 'jpeg', JPXDecode: 'jpx', JBIG2Decode: 'jbig2', CCITTFaxDecode: 'fax', CCF: 'fax' }[filters[filters.length - 1]] ?? 'raw';
  const cs = stencil ? { kind: 'grey', n: 1 } : codec === 'jpx' && !d.has('ColorSpace') ? { kind: 'jpx', n: 0 } : space(doc, d.get('ColorSpace') ?? d.get('CS'));
  const pic = { num, s, w, h, bits, stencil, codec, filters, cs, bytes: s.raw.length, use, at: new Map() };
  const shown = use && use.w > 0.5 && use.h > 0.5 ? use : { w: 540, h: (540 * h) / Math.max(1, w), guess: true };
  pic.shown = shown;
  pic.dpi = Math.max(w / (shown.w / 72), h / (shown.h / 72));
  pic.colourKey = Array.isArray(doc.resolve(d.get('Mask')));
  pic.smask = d.get('SMask') instanceof Ref ? d.get('SMask').num : null;
  pic.cutout = d.get('Mask') instanceof Ref ? d.get('Mask').num : null;
  pic.fixed = doc.dict(d.get('SMask'))?.has('Matte') ?? false;
  if (!(w > 0 && h > 0) || w * h > 3e8) pic.skip = 'size';
  else if (doc.num(d.get('SMaskInData'))) pic.skip = 'alpha';
  else if (d.has('Alternates') || d.has('OPI')) pic.skip = 'print';
  else if (codec === 'jpeg') {
    const data = filters.length > 1 ? doc.streamData(s).data : s.raw, info = jpegInfo(data);
    if (!info || info.odd || info.bits !== 8 || ![1, 3, 4].includes(info.n) || (cs.n && cs.kind !== 'other' && cs.n !== info.n)) pic.skip = 'format';
    else { pic.jpeg = data; pic.info = info; if (info.w !== w || info.h !== h) { pic.w = info.w; pic.h = info.h; pic.dpi *= info.w / w; } if (d.has('DecodeParms') && doc.dict(d.get('DecodeParms'))?.has('ColorTransform')) pic.skip = 'format'; if (cs.kind === 'other' && info.n !== 1) pic.skip = 'format'; }
  } else if (codec === 'raw' && (cs.kind === 'other' || (cs.kind === 'indexed' && !['grey', 'rgb'].includes(cs.base.kind)) || ![1, 2, 4, 8, 16].includes(bits))) pic.skip = 'format';
  if (codec === 'jpeg' && cs.kind === 'indexed') pic.skip = 'format';
  if (pic.colourKey) pic.skip = 'format'; // one exact colour is see-through, so not a single value may change
  const dec = doc.array(d.get('Decode'))?.map((x) => doc.num(x));
  pic.plain = !!dec && dec.some((v, i) => (cs.kind === 'indexed' ? (i & 1 ? v !== (1 << bits) - 1 : v !== 0) : v !== (i & 1))); // numbers mean something unusual: keep their layout
  pic.oneBit = !pic.skip && bits === 1 && (cs.kind === 'grey' || cs.kind === 'spot' || (cs.kind === 'indexed' && codec !== 'raw')) && codec !== 'jpeg' && codec !== 'jpx';
  return pic;
}

/** Unpack rows of 1 to 16 bit numbers into bytes. `full` stretches short numbers to 0..255. */
function unpack(data, w, h, n, bits, full) {
  const out = new Uint8Array(w * h * n), row = Math.ceil((w * n * bits) / 8);
  if (bits === 8) { out.set(data.subarray(0, out.length)); return out; }
  const max = (1 << bits) - 1;
  for (let y = 0, o = 0; y < h; y++) for (let x = 0, r = y * row; x < w * n; x++, o++) {
    if (bits === 16) out[o] = data[r + x * 2] ?? 0;
    else { const b = x * bits, v = ((data[r + (b >> 3)] ?? 0) >> (8 - bits - (b & 7))) & max; out[o] = full ? Math.round((v * 255) / max) : v; }
  }
  return out;
}

/** Let the page renderer decode a picture for us, by drawing it alone on a page of exactly its size. */
async function drawAlone(doc, pic) {
  const d = new Map(pic.s.dict);
  for (const k of ['SMask', 'Mask', 'Metadata', 'Decode', 'Interpolate', 'Intent', 'StructParent', 'OC']) d.delete(k);
  if (pic.oneBit) { d.delete('ImageMask'); d.set('ColorSpace', N('DeviceGray')); d.set('BitsPerComponent', 1); }
  const mini = Object.create(doc), content = fromLatin1(`${pic.w} 0 0 ${pic.h} 0 0 cm /I Do`), pages = doc.add(null);
  const page = doc.add(new Map([['Type', N('Page')], ['Parent', pages], ['MediaBox', [0, 0, pic.w, pic.h]], ['Contents', doc.add(new Stream(new Map(), content))], ['Resources', new Map([['XObject', new Map([['I', doc.add(new Stream(d, pic.s.raw))]])]])]]));
  doc.cache.set(pages.num, new Map([['Type', N('Pages')], ['Kids', [page]], ['Count', 1]]));
  mini.trailer = new Map([['Root', doc.add(new Map([['Type', N('Catalog')], ['Pages', pages]]))]]);
  const v = await View.open(writePdf(mini).bytes);
  try { const img = v.render(0, 1, { maxSide: 1e6, annots: false }); if (!img || img.w !== pic.w || img.h !== pic.h) throw new Error('size'); return img; } finally { v.close(); }
}

/** Raw samples of a picture: { n, samples } with colour tables already applied, or 0/1 per pixel for `oneBit`. */
export async function samples(doc, pic) {
  const { w, h, bits, cs } = pic;
  if (pic.codec === 'raw') {
    const { data } = doc.streamData(pic.s);
    if (pic.oneBit) return { n: 1, samples: unpack(data, w, h, 1, 1, false) };
    if (cs.kind === 'indexed') {
      const idx = unpack(data, w, h, 1, bits, false), n = cs.base.n, out = new Uint8Array(w * h * n);
      for (let i = 0, o = 0; i < idx.length; i++) for (let c = 0; c < n; c++) out[o++] = cs.table[idx[i] * n + c] ?? 0;
      return { n, samples: out };
    }
    return { n: cs.n, samples: unpack(data, w, h, cs.n, bits, true) };
  }
  const img = await drawAlone(doc, pic);
  if (pic.oneBit) { const out = new Uint8Array(w * h); for (let i = 0; i < out.length; i++) out[i] = img.d[i * 3] > 127 ? 1 : 0; return { n: 1, samples: out }; }
  return { n: 3, samples: img.d, drawn: true };
}

const NOT = ['Filter', 'DecodeParms', 'F', 'DP', 'Metadata', 'W', 'H', 'BPC', 'CS', 'D', 'I', 'IM', 'Width', 'Height', 'BitsPerComponent', 'Length', 'PieceInfo', 'LastModified'];

/** Turn an encoded picture into PDF objects. Returns [[number, Stream], ...]. */
export function toStreams(doc, pic, v) {
  const d = new Map([...pic.s.dict].filter(([k]) => !NOT.includes(k)));
  const image = (dict, x, extra = {}) => { dict.set('Width', x.w); dict.set('Height', x.h); for (const [k, y] of Object.entries(extra)) if (y === null) dict.delete(k); else dict.set(k, y); return dict; };
  const colour = () => { // colour space for the new numbers
    if (pic.drawn) return N(v.n === 1 ? 'DeviceGray' : 'DeviceRGB');
    if (v.n === 1 && !(pic.cs.kind === 'grey' || pic.cs.kind === 'spot') && !(pic.cs.kind === 'indexed' && pic.cs.base.n === 1)) return N('DeviceGray');
    return pic.cs.kind === 'indexed' ? pic.cs.baseObj : pic.s.dict.get('ColorSpace') ?? N(v.n === 1 ? 'DeviceGray' : v.n === 4 ? 'DeviceCMYK' : 'DeviceRGB');
  };
  const samePolarity = v.n === pic.n0 && pic.cs.kind !== 'indexed' && !pic.drawn;
  if (!samePolarity) d.delete('Decode');
  if (v.kind === 'ink') return [[pic.num, new Stream(image(d, v, { BitsPerComponent: pic.stencil ? null : 1, Filter: N('JBIG2Decode') }), v.raw)]];
  if (v.kind === 'jpeg') return [[pic.num, new Stream(image(d, v, { BitsPerComponent: 8, ColorSpace: colour(), Filter: N('DCTDecode') }), v.raw)]];
  if (v.kind === 'rows') return [[pic.num, new Stream(image(d, v, { BitsPerComponent: 8, ColorSpace: colour(), Filter: N('FlateDecode'), DecodeParms: new Map([['Predictor', 15], ['Colors', v.n], ['Columns', v.w]]) }), v.raw)]];
  if (v.kind === 'palette') {
    d.delete('Decode');
    return [[pic.num, new Stream(image(d, v, { BitsPerComponent: v.bits, ColorSpace: [N('Indexed'), colour(), v.count - 1, new PStr(latin1(v.pal))], Filter: N('FlateDecode'), DecodeParms: new Map([['Predictor', 15], ['Colors', 1], ['BitsPerComponent', v.bits], ['Columns', v.w]]) }), v.raw)]];
  }
  if (v.kind === 'layers') {
    pic.slots ??= [doc.add(null), doc.add(null), doc.add(null)];
    const [B, F, M] = pic.slots, cs = colour(), one = (x, extra) => new Stream(image(new Map([['Type', N('XObject')], ['Subtype', N('Image')]]), x, { Interpolate: true, BitsPerComponent: 8, ColorSpace: cs, Filter: N('DCTDecode'), ...extra }), x.raw);
    const ink = new Stream(image(new Map([['Type', N('XObject')], ['Subtype', N('Image')], ['ImageMask', true]]), v.ink, { BitsPerComponent: 1, Filter: N('JBIG2Decode') }), v.ink.raw);
    const shade = v.tint && v.tint.map((x) => Math.round((x / 255) * 1000) / 1000).join(' ');
    const body = fromLatin1(v.colour ? '/B Do/F Do' : `/B Do ${shade} ${v.n === 1 ? 'g' : 'rg'}/M Do`), xo = new Map([['B', B], v.colour ? ['F', F] : ['M', M]]);
    const form = new Map([['Type', N('XObject')], ['Subtype', N('Form')], ['BBox', [0, 0, 1, 1]], ['Resources', new Map([['XObject', xo]])]]);
    for (const k of ['StructParent', 'OC']) if (pic.s.dict.has(k)) form.set(k, pic.s.dict.get(k));
    return [[pic.num, new Stream(form, body)], [B.num, one(v.back)], [F.num, v.colour ? one(v.colour, { Mask: M, Interpolate: null, BitsPerComponent: v.colour.bits, ColorSpace: [N('Indexed'), cs, v.colour.count - 1, new PStr(latin1(v.colour.pal))], Filter: N('FlateDecode'), DecodeParms: new Map([['Predictor', 15], ['Colors', 1], ['BitsPerComponent', v.colour.bits], ['Columns', v.colour.w]]) }) : null], [M.num, ink]];
  }
  throw new Error(v.kind);
}

/** Same pixels, tighter packing. Returns a Stream or null. */
export function repack(doc, pic) {
  if (pic.codec !== 'raw' || pic.oneBit || !pic.cs.n) return null;
  const { data } = doc.streamData(pic.s), n = pic.cs.n, row = Math.ceil((pic.w * n * pic.bits) / 8), need = row * pic.h;
  if (data.length < need) return null;
  const body = packRows(data.subarray(0, need), row, pic.h, Math.max(1, (n * pic.bits) >> 3)), d = new Map(pic.s.dict);
  d.set('Filter', N('FlateDecode')); d.set('DecodeParms', new Map([['Predictor', 15], ['Colors', n], ['BitsPerComponent', pic.bits], ['Columns', pic.w]]));
  d.delete('Metadata');
  return new Stream(d, body);
}
