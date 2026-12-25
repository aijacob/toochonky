// Some PDFs carry a complete font, thousands of letters, to draw a dozen words. This finds out which
// letters are really used and empties the rest. Letter numbers never change, so nothing else has to.
import { Lexer, Name, Op, PStr, Ref, Stream, EOF } from './parse.js';
import { contentBytes } from './usage.js';
import { host } from '../host.js';
import { concat, latin1, view } from '../bytes.js';

class GiveUp extends Error {}

/** Map of font object number -> Set of two-byte codes used. Throws GiveUp when anything is unclear. */
function lettersUsed(doc, pages) {
  const used = new Map(), done = new Set();
  let left = 6e7;
  const note = (font, s) => {
    if (font === null) return;
    let set = used.get(font);
    if (!set) used.set(font, set = new Set());
    const v = s.value;
    for (let i = 0; i + 1 < v.length; i += 2) set.add((v.charCodeAt(i) << 8) | v.charCodeAt(i + 1));
  };
  const run = (bytes, resources, font0, depth) => {
    if ((left -= bytes.length) < 0 || depth > 14) throw new GiveUp();
    const res = doc.dict(resources), get = (k) => doc.dict(res?.get(k)), fonts = get('Font'), xo = get('XObject'), gs = get('ExtGState'), pat = get('Pattern'), lx = new Lexer(bytes);
    let font = font0, args = [];
    const stack = [];
    for (;;) {
      const v = lx.obj();
      if (v === EOF) break;
      if (!(v instanceof Op)) { args.push(v); if (args.length > 4000) args = args.slice(-10); continue; }
      const a = args, last = a[a.length - 1];
      args = [];
      switch (v.op) {
        case 'q': stack.push(font); break;
        case 'Q': if (stack.length) font = stack.pop(); break;
        case 'Tf': { const r = a[0] instanceof Name ? fonts?.get(a[0].name) : null; font = r instanceof Ref ? r.num : null; break; }
        case 'Tj': case "'": case '"': if (last instanceof PStr) note(font, last); break;
        case 'TJ': if (Array.isArray(last)) for (const x of last) if (x instanceof PStr) note(font, x); break;
        case 'Do': { const r = last instanceof Name ? xo?.get(last.name) : null, s = doc.resolve(r); if (s instanceof Stream && doc.resolve(s.dict.get('Subtype'))?.name === 'Form') form(s, r, resources, font, depth); break; }
        case 'gs': { const g = last instanceof Name ? doc.dict(gs?.get(last.name)) : null; if (!g) break; const f = doc.array(g.get('Font')); if (f) font = f[0] instanceof Ref ? f[0].num : null; const m = doc.dict(g.get('SMask'))?.get('G'), s = doc.resolve(m); if (s instanceof Stream) form(s, m, resources, font, depth); break; }
        case 'scn': case 'SCN': { const r = last instanceof Name ? pat?.get(last.name) : null, s = doc.resolve(r); if (s instanceof Stream) form(s, r, resources, null, depth); break; }
        case 'BI': { // skip the picture data
          const b = bytes;
          let q = lx.p;
          while (q < b.length - 2 && !(b[q] === 73 && b[q + 1] === 68 && b[q + 2] <= 32)) q++;
          q += 3;
          while (q < b.length - 2 && !(b[q] <= 32 && b[q + 1] === 69 && b[q + 2] === 73 && (q + 3 >= b.length || b[q + 3] <= 32))) q++;
          lx.p = Math.min(b.length, q + 3); break;
        }
        default:
      }
    }
  };
  const form = (s, ref, outer, font, depth) => {
    const own = s.dict.get('Resources'), id = `${ref instanceof Ref ? ref.num : Math.random()}|${own ? '' : outer instanceof Ref ? outer.num : 'x'}|${font}`;
    if (done.has(id)) return;
    done.add(id);
    const { data, codec } = doc.streamData(s);
    if (!codec) run(data, own ?? outer, font, depth + 1);
  };
  for (const p of pages) {
    if (p.dict.has('Contents')) run(contentBytes(doc, p.dict.get('Contents')), p.Resources, null, 0);
    for (const r of doc.array(p.dict.get('Annots')) ?? []) {
      const ap = doc.dict(doc.dict(r)?.get('AP'));
      if (ap) for (const k of ap.values()) { const v = doc.resolve(k); for (const [x, s] of v instanceof Stream ? [[k, v]] : v instanceof Map ? [...v.values()].map((y) => [y, doc.resolve(y)]) : []) if (s instanceof Stream) form(s, x, p.Resources, null, 0); }
    }
  }
  return used;
}

/* ---------- font files ---------- */

const KEEP = new Set(['head', 'hhea', 'hmtx', 'maxp', 'loca', 'glyf', 'cvt ', 'fpgm', 'prep', 'vhea', 'vmtx', 'CFF ', 'OS/2', 'post']);

function tables(b) {
  const v = view(b), n = v.getUint16(4), out = new Map();
  if (n > 80) throw new GiveUp();
  for (let i = 0; i < n; i++) { const p = 12 + i * 16, off = v.getUint32(p + 8), len = v.getUint32(p + 12); if (off + len > b.length + 3) throw new GiveUp(); out.set(latin1(b, p, p + 4), b.subarray(off, Math.min(b.length, off + len))); }
  return out;
}

const checksum = (d) => { let s = 0; for (let i = 0; i < d.length; i += 4) s = (s + (((d[i] << 24) | ((d[i + 1] ?? 0) << 16) | ((d[i + 2] ?? 0) << 8) | (d[i + 3] ?? 0)) >>> 0)) >>> 0; return s; };

function sfnt(version, t) {
  const names = [...t.keys()].sort(), n = names.length, head = new Uint8Array(12 + n * 16), h = view(head), parts = [head], pow = Math.floor(Math.log2(n));
  h.setUint32(0, version); h.setUint16(4, n); h.setUint16(6, 16 << pow); h.setUint16(8, pow); h.setUint16(10, n * 16 - (16 << pow));
  let off = head.length;
  names.forEach((name, i) => { const d = t.get(name), p = 12 + i * 16; for (let k = 0; k < 4; k++) head[p + k] = name.charCodeAt(k); h.setUint32(p + 4, checksum(d)); h.setUint32(p + 8, off); h.setUint32(p + 12, d.length); const pad = new Uint8Array((4 - (d.length & 3)) & 3); parts.push(d, pad); off += d.length + pad.length; });
  return concat(parts);
}

/** Empty every TrueType outline that is not in `keep` (a set of glyph numbers). */
function trimTrueType(b, keep) {
  const v = view(b), t = tables(b), head = t.get('head'), loca = t.get('loca'), glyf = t.get('glyf'), maxp = t.get('maxp');
  if (!head || !loca || !glyf || !maxp) throw new GiveUp();
  const count = view(maxp).getUint16(4), long = view(head).getInt16(50) === 1, L = view(loca), at = (i) => (long ? L.getUint32(i * 4) : L.getUint16(i * 2) * 2);
  if (loca.length < (count + 1) * (long ? 4 : 2)) throw new GiveUp();
  const need = new Set([0]), todo = [...keep, 0];
  while (todo.length) { // letters built from other letters need those too
    const g = todo.pop();
    if (g >= count) continue;
    need.add(g);
    const s = at(g), e = at(g + 1);
    if (e - s < 10 || e > glyf.length) continue;
    const G = view(glyf);
    if (G.getInt16(s) >= 0) continue;
    for (let p = s + 10; p + 4 <= e;) { const f = G.getUint16(p), k = G.getUint16(p + 2); if (!need.has(k)) { need.add(k); todo.push(k); } p += 4 + (f & 1 ? 4 : 2) + (f & 8 ? 2 : f & 0x40 ? 4 : f & 0x80 ? 8 : 0); if (!(f & 0x20)) break; }
  }
  const parts = [], nl = new Uint8Array((count + 1) * 4), N = view(nl);
  let off = 0;
  for (let i = 0; i < count; i++) { N.setUint32(i * 4, off); if (!need.has(i)) continue; const s = at(i), e = Math.min(glyf.length, at(i + 1)); if (e > s) { const d = glyf.subarray(s, e); parts.push(d); off += d.length; if (off & 3) { const p = 4 - (off & 3); parts.push(new Uint8Array(p)); off += p; } } }
  N.setUint32(count * 4, off);
  const out = new Map();
  for (const [k, d] of t) if (KEEP.has(k)) out.set(k, d);
  out.set('glyf', off ? concat(parts) : new Uint8Array(1)); out.set('loca', nl);
  const H = head.slice(); view(H).setInt16(50, 1); out.set('head', H);
  const post = t.get('post');
  if (post) { const P = post.slice(0, 32); view(P).setUint32(0, 0x00030000); out.set('post', P); }
  const hhea = t.get('hhea'), hmtx = t.get('hmtx');
  if (hhea && hmtx) { const m = view(hhea).getUint16(34), X = hmtx.slice(); for (let i = 1; i < count; i++) if (!need.has(i)) { if (i < m - 1) X.fill(0, i * 4, i * 4 + 4); else if (i >= m) { const p = m * 4 + (i - m) * 2; X.fill(0, p, p + 2); } } out.set('hmtx', X); }
  return { bytes: sfnt(v.getUint32(0), out), kept: need.size, count };
}

/** Empty CFF outlines in place: the file keeps its layout and the blanks pack down to nothing. */
function trimCff(b, cids) {
  const v = view(b), index = (p) => { const n = v.getUint16(p); if (!n) return { n, end: p + 2, at: () => 0 }; const s = b[p + 2], o = (i) => { let x = 0; for (let k = 0; k < s; k++) x = x * 256 + b[p + 3 + i * s + k]; return x; }, base = p + 2 + (n + 1) * s; return { n, s, at: (i) => base + o(i), end: base + o(n), table: p + 3, base }; };
  const names = index(b[2]), top = index(names.end), dict = new Map();
  if (top.n !== 1) throw new GiveUp();
  for (let p = top.at(0), e = top.at(1), st = []; p < e;) {
    const c = b[p++];
    if (c <= 21) { let k = c; if (c === 12) k = 1200 + b[p++]; dict.set(k, st); st = []; } else if (c === 28) { st.push(v.getInt16(p)); p += 2; } else if (c === 29) { st.push(v.getInt32(p)); p += 4; } else if (c === 30) { while (p < e && (b[p] & 15) !== 15 && b[p] >> 4 !== 15) p++; p++; st.push(NaN); } else if (c <= 246) st.push(c - 139); else if (c <= 250) st.push((c - 247) * 256 + b[p++] + 108); else st.push(-(c - 251) * 256 - b[p++] - 108);
  }
  const cs = dict.get(17)?.[0], ty = dict.get(1206)?.[0] ?? 2;
  if (!cs || ty !== 2) throw new GiveUp();
  const chars = index(cs), need = new Set([0]);
  if (dict.has(1230)) { // letters are numbered by CID, so look each one up
    const co = dict.get(15)?.[0] ?? 0;
    if (co <= 2) for (const c of cids) need.add(c);
    else { const f = b[co]; let p = co + 1, g = 1; while (g < chars.n) { if (f === 0) { if (cids.has(v.getUint16(p))) need.add(g); g++; p += 2; } else { const first = v.getUint16(p), left = f === 1 ? b[p + 2] : v.getUint16(p + 2); for (let i = 0; i <= left && g < chars.n; i++, g++) if (cids.has(first + i)) need.add(g); p += f === 1 ? 3 : 4; } } }
  } else for (const c of cids) need.add(c);
  const out = b.slice(), data = [];
  let off = 1;
  const put = (i, x) => { for (let k = chars.s - 1; k >= 0; k--) { out[chars.table + i * chars.s + k] = x & 255; x = Math.floor(x / 256); } };
  for (let i = 0; i < chars.n; i++) { put(i, off); const d = need.has(i) ? b.subarray(chars.at(i), chars.at(i + 1)) : Uint8Array.of(14); data.push(d); off += d.length; }
  put(chars.n, off);
  if (off > chars.end - chars.base) return null; // already empty
  out.fill(0, chars.base + 1, chars.end);
  let p = chars.base + 1;
  for (const d of data) { out.set(d, p); p += d.length; }
  return { bytes: out, kept: need.size, count: chars.n };
}

/**
 * Cut fonts down to the letters used. Only touches fonts addressed by glyph number (Type0 with an
 * Identity encoding), which is how nearly every oversized font is stored. Returns what was saved.
 */
export function trimFonts(doc, pages, { least = 12000 } = {}) {
  const list = [];
  let used;
  const real = (r) => { let n = r instanceof Ref ? r.num : null; for (let i = 0; n !== null && doc.alias?.has(n) && i < 20; i++) n = doc.alias.get(n); return n; };
  try { used = lettersUsed(doc, pages); } catch (e) { if (e instanceof GiveUp || e instanceof RangeError || e instanceof TypeError) return list; throw e; }
  const files = new Map(), blocked = new Set();
  const form = doc.dict(doc.root()?.get('AcroForm')), dr = doc.dict(doc.dict(form?.get('DR'))?.get('Font')), typed = new Set([...(dr?.values() ?? [])].filter((r) => r instanceof Ref).map((r) => r.num));
  for (const num of [...doc.xref.keys()]) {
    const f = doc.get(num);
    if (!(f instanceof Map) || doc.resolve(f.get('Type'))?.name !== 'Font') continue;
    const sub = doc.resolve(f.get('Subtype'))?.name;
    if (sub === 'CIDFontType0' || sub === 'CIDFontType2') continue; // reached through their parent
    const down = sub === 'Type0' ? doc.dict(doc.array(f.get('DescendantFonts'))?.[0]) : null, fd = doc.dict((down ?? f).get('FontDescriptor'));
    if (!fd) continue;
    for (const k of ['FontFile2', 'FontFile3', 'FontFile']) {
      const id = real(fd.get(k));
      if (id === null) continue;
      const enc = doc.resolve(f.get('Encoding'));
      if (sub !== 'Type0' || !(enc instanceof Name && /^Identity-[HV]$/.test(enc.name)) || typed.has(num) || k === 'FontFile') { blocked.add(id); continue; }
      const map = doc.resolve(down.get('CIDToGIDMap')), codes = used.get(num);
      if (!codes) continue; // never drawn with, so it needs nothing
      const cids = files.get(id)?.cids ?? new Set();
      if (map instanceof Stream) { const { data } = doc.streamData(map); for (const c of codes) cids.add((data[c * 2] << 8) | (data[c * 2 + 1] ?? 0)); } else for (const c of codes) cids.add(c);
      files.set(id, { key: k, cids, fd, name: doc.resolve(fd.get('FontName'))?.name ?? '' });
    }
  }
  for (const [num, { key, cids, fd, name }] of files) {
    const s = doc.get(num);
    if (blocked.has(num) || !(s instanceof Stream) || s.raw.length < least) continue;
    try {
      const { data, codec } = doc.streamData(s);
      if (codec) continue;
      const tag = latin1(data, 0, 4), before = s.raw.length;
      let r;
      if (key === 'FontFile2' || tag === '\x00\x01\x00\x00' || tag === 'true') r = trimTrueType(data, cids);
      else if (tag === 'OTTO') { const t = tables(data), c = trimCff(t.get('CFF '), cids); if (!c) continue; const keep = new Map([...t].filter(([k]) => KEEP.has(k))); keep.set('CFF ', c.bytes); r = { ...c, bytes: sfnt(0x4f54544f, keep) }; } else r = trimCff(data, cids);
      if (!r) continue;
      const raw = host.deflate(r.bytes);
      if (raw.length > before * 0.9) continue;
      const d = new Map([['Filter', Name.of('FlateDecode')]]);
      if (key === 'FontFile2') d.set('Length1', r.bytes.length); else if (s.dict.has('Subtype')) d.set('Subtype', s.dict.get('Subtype'));
      doc.cache.set(num, new Stream(d, raw));
      fd.delete('CIDSet');
      list.push({ name: name.replace(/^[A-Z]{6}\+/, ''), before, after: raw.length, kept: r.kept, count: r.count });
    } catch (e) { if (!(e instanceof GiveUp || e instanceof RangeError || e instanceof TypeError)) throw e; }
  }
  return list;
}
