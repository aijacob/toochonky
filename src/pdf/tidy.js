// Savings that change nothing on the page: leftovers from the program that made the file, copies of the
// same thing, and streams that were never packed properly.
import { Name, Ref, Stream } from './parse.js';
import { host } from '../host.js';
import { reach, write } from './write.js';
import { stripJpeg } from '../raster/jpeg.js';

const N = (s) => Name.of(s);
const IMAGE = new Set(['DCTDecode', 'DCT', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode', 'CCF']);
export const filtersOf = (doc, d) => { const f = doc.resolve(d.get('Filter')); return Array.isArray(f) ? f.map((x) => doc.resolve(x)?.name) : f instanceof Name ? [f.name] : []; };

/** Remove private data that only the authoring program reads. Returns bytes freed, per kind. */
export function dropLeftovers(doc) {
  const freed = { app: 0, thumbs: 0, notes: 0 };
  const weigh = (x) => { let n = 0; const seen = new Set(), go = (v, d) => { if (d > 40) return; if (v instanceof Ref) { if (seen.has(v.num)) return; seen.add(v.num); go(doc.get(v.num), d + 1); } else if (v instanceof Stream) { n += v.raw.length; go(v.dict, d + 1); } else if (Array.isArray(v)) v.forEach((y) => go(y, d + 1)); else if (v instanceof Map) v.forEach((y) => go(y, d + 1)); }; go(x, 0); return n; };
  const root = doc.root();
  reach(doc, (num, o) => {
    const d = o instanceof Stream ? o.dict : o instanceof Map ? o : null;
    if (!d) return;
    if (d.has('PieceInfo')) { freed.app += weigh(d.get('PieceInfo')); d.delete('PieceInfo'); if (doc.resolve(d.get('Type'))?.name === 'Page') d.delete('LastModified'); }
    if (d.has('Thumb') && doc.resolve(d.get('Type'))?.name === 'Page') { freed.thumbs += weigh(d.get('Thumb')); d.delete('Thumb'); }
    if (d.has('Metadata') && d !== root) { freed.notes += weigh(d.get('Metadata')); d.delete('Metadata'); }
  });
  // The document's own description stays, unless it has been stuffed with previews and editing history
  const meta = doc.resolve(root?.get('Metadata'));
  if (meta instanceof Stream) {
    const { data } = doc.streamData(meta);
    if (data.length > 6000) {
      const t = new TextDecoder().decode(data);
      const s = t.replace(/<(xmp|xap):Thumbnails>[\s\S]*?<\/\1:Thumbnails>/g, '').replace(/<(xmpMM|xapMM):(History|Ingredients|Pantry|Manifest)>[\s\S]*?<\/\1:\2>/g, '').replace(/<(photoshop):(DocumentAncestors|TextLayers)>[\s\S]*?<\/\1:\2>/g, '').replace(/[ \t\r\n]{40,}(?=<\?xpacket end)/, '\n');
      if (s.length < t.length) { const raw = new TextEncoder().encode(s); freed.notes += Math.max(0, meta.raw.length - raw.length); meta.raw = raw; meta.dict = new Map([['Type', N('Metadata')], ['Subtype', N('XML')]]); }
    }
  }
  return freed;
}

/** Point every reference at one copy of streams, fonts and tables that are identical. */
export function mergeCopies(doc) {
  const alias = doc.alias ??= new Map();
  const real = (n) => { for (let i = 0; alias.has(n) && i < 30; i++) n = alias.get(n); return n; };
  const refOut = (r) => `${real(r.num)} R`;
  const objs = [];
  reach(doc, (num, o) => {
    if (o instanceof Stream) { const t = doc.resolve(o.dict.get('Type'))?.name; if (t !== 'Metadata' && !(doc.resolve(o.dict.get('Subtype'))?.name === 'Form' && o.dict.has('StructParent')) && !o.dict.has('StructParents')) objs.push([num, o]); } else if (o instanceof Map) { const t = doc.resolve(o.get('Type'))?.name; if (['Font', 'FontDescriptor', 'ExtGState', 'Encoding', 'CMap'].includes(t)) objs.push([num, o]); } else if (Array.isArray(o) && o.length > 8 && o.every((x) => typeof x === 'number')) objs.push([num, o]);
  });
  const mark = (b) => { let h1 = 0x811c9dc5, h2 = b.length; for (let i = 0; i < b.length; i++) { h1 = Math.imul(h1 ^ b[i], 0x01000193); h2 = (Math.imul(h2, 31) + b[i]) | 0; } return `${h1}.${h2}`; };
  const hash = new Map();
  let saved = 0;
  for (let round = 0; round < 6; round++) {
    const seen = new Map();
    let changed = 0;
    for (const [num, o] of objs) {
      if (alias.has(num)) continue;
      let key;
      if (o instanceof Stream) { if (!hash.has(num)) hash.set(num, mark(o.raw)); const d = new Map(o.dict); d.delete('Length'); key = write(new Map([...d].sort((a, b) => (a[0] < b[0] ? -1 : 1))), refOut) + hash.get(num) + o.raw.length; } else key = write(o, refOut);
      const first = seen.get(key);
      if (first === undefined) { seen.set(key, num); continue; }
      const f = doc.get(first);
      if (o instanceof Stream && !(f.raw.length === o.raw.length && f.raw.every((v, i) => v === o.raw[i]))) continue;
      alias.set(num, first); changed++;
      saved += o instanceof Stream ? o.raw.length : key.length / 3;
    }
    if (!changed) break;
  }
  return Math.round(saved);
}

/** Pack every ordinary stream as tightly as possible. Pictures are handled elsewhere. */
export function packStreams(doc, { level = 9, skip = new Set() } = {}) {
  let saved = 0;
  reach(doc, (num, o) => {
    if (!(o instanceof Stream) || skip.has(num) || doc.alias?.has(num)) return;
    const names = filtersOf(doc, o.dict), last = names[names.length - 1];
    if (names.includes('Crypt') || o.dict.has('F') || o.dict.has('FFilter')) return;
    const before = o.raw.length;
    if (IMAGE.has(last)) {
      if (last !== 'DCTDecode' && last !== 'DCT') return;
      let raw = o.raw;
      if (names.length > 1) { const r = doc.streamData(o); if (r.codec !== last) return; raw = r.data; }
      raw = stripJpeg(raw);
      if (raw.length < before) { o.raw = raw; o.dict.set('Filter', N('DCTDecode')); if (names.length > 1) o.dict.delete('DecodeParms'); saved += before - raw.length; }
      return;
    }
    if (names.length && before < 200 && last === 'FlateDecode') return;
    if (doc.resolve(o.dict.get('Type'))?.name === 'Metadata' && !names.length) return; // must stay readable for other programs
    let r;
    try { r = doc.streamData(o); } catch { return; }
    if (r.codec || (names.length && !r.data.length)) return;
    if (r.data.length < 60 && !names.length) return;
    const z = host.deflate(r.data, level);
    const best = z.length + 20 < r.data.length ? z : r.data;
    if (best.length + (names.length ? 0 : 20) >= before) return;
    o.raw = best;
    if (best === z) o.dict.set('Filter', N('FlateDecode')); else o.dict.delete('Filter');
    o.dict.delete('DecodeParms'); o.dict.delete('DL');
    saved += before - best.length;
  });
  return saved;
}
