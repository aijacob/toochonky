// Where the bytes in a PDF go, in words a person can act on.
import { Ref, Stream, pdfText } from './parse.js';
import { filtersOf } from './tidy.js';

const GROUPS = { pictures: 'Pictures', fonts: 'Fonts', drawing: 'Text and line art', files: 'Attached files', leftovers: 'Leftovers', rest: 'Structure and the rest' };
export const groupName = (k) => GROUPS[k] ?? k;

/** Sort every stream into a group. `open` comes from openPdf, before anything is changed. */
export function weighPdf(bytes, { doc, pages, pics, seen }) {
  const of = new Map(), fonts = [], mark = (r, g) => { if (r instanceof Ref && !of.has(r.num)) of.set(r.num, g); };
  for (const p of pics) of.set(p.num, 'pictures');
  const inside = (x, g, depth = 0) => { if (depth > 30) return; if (x instanceof Ref) { if (of.has(x.num)) return; of.set(x.num, g); inside(doc.get(x.num), g, depth + 1); } else if (x instanceof Stream) inside(x.dict, g, depth + 1); else if (Array.isArray(x)) for (const v of x) inside(v, g, depth + 1); else if (x instanceof Map) for (const [k, v] of x) if (k !== 'Parent' && k !== 'P') inside(v, g, depth + 1); };
  for (const num of seen) {
    const o = doc.get(num), d = o instanceof Stream ? o.dict : o instanceof Map ? o : null;
    if (!d) continue;
    const type = doc.resolve(d.get('Type'))?.name;
    if (d.has('PieceInfo')) inside(d.get('PieceInfo'), 'leftovers');
    if (d.has('Thumb') && type === 'Page') inside(d.get('Thumb'), 'leftovers');
    if (d.has('Metadata')) mark(d.get('Metadata'), 'leftovers');
    if (type === 'EmbeddedFile') of.set(num, 'files');
    if (type === 'FontDescriptor' || d.has('FontFile') || d.has('FontFile2') || d.has('FontFile3')) for (const k of ['FontFile', 'FontFile2', 'FontFile3', 'CIDSet']) { mark(d.get(k), 'fonts'); if (k !== 'CIDSet' && d.get(k) instanceof Ref) { const s = doc.get(d.get(k).num); if (s instanceof Stream) fonts.push({ num: d.get(k).num, desc: num, key: k, name: doc.resolve(d.get('FontName'))?.name ?? 'Unnamed', bytes: s.raw.length }); } }
    if (type === 'Font') { mark(d.get('ToUnicode'), 'fonts'); mark(d.get('CIDToGIDMap'), 'fonts'); mark(d.get('Encoding'), 'fonts'); const cp = doc.dict(d.get('CharProcs')); if (cp) for (const r of cp.values()) mark(r, 'fonts'); }
    if (type === 'Page') for (const r of [d.get('Contents')].flatMap((x) => { const v = doc.resolve(x); return Array.isArray(v) ? v : [x]; })) mark(r, 'drawing');
    if (o instanceof Stream && doc.resolve(d.get('Subtype'))?.name === 'Form' && !of.has(num)) of.set(num, 'drawing');
  }
  const sum = Object.fromEntries(Object.keys(GROUPS).map((k) => [k, 0]));
  let known = 0;
  for (const num of seen) { const o = doc.get(num); if (o instanceof Stream) { sum[of.get(num) ?? 'rest'] += o.raw.length; known += o.raw.length; } }
  // Old versions and orphans: streams in the file that the current document no longer uses
  let dead = 0;
  for (const num of doc.xref.keys()) { if (seen.has(num) || !doc.xref.get(num)) continue; const o = doc.get(num); if (o instanceof Stream) { const t = doc.resolve(o.dict.get('Type'))?.name; if (t !== 'ObjStm' && t !== 'XRef') dead += o.raw.length; } }
  sum.leftovers += dead;
  sum.rest += Math.max(0, bytes.length - known - dead);
  const loose = [...seen].reduce((a, num) => { const o = doc.get(num); return o instanceof Stream && !filtersOf(doc, o.dict).length ? a + o.raw.length : a; }, 0);
  return { total: bytes.length, groups: Object.entries(sum).filter(([, v]) => v > 0).map(([key, size]) => ({ key, name: GROUPS[key], size })).sort((a, b) => b.size - a.size), fonts: fonts.filter((f, i) => fonts.findIndex((g) => g.num === f.num) === i).sort((a, b) => b.bytes - a.bytes), dead, loose, versions: doc.sections ?? 1, pages: pages.length, title: pdfText(doc.resolve(doc.dict(doc.trailer.get('Info'))?.get('Title'))) };
}
