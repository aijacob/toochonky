// Finds out where each picture is used and how large it appears on the page. A 4000 pixel wide photo
// shown as a thumbnail can lose most of its pixels without anyone noticing.
import { Ref, Stream } from './parse.js';
import { concat, latin1 } from '../bytes.js';

const WS = new Uint8Array(256), DELIM = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;

const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const ID = [1, 0, 0, 1, 0, 0];

/** Walk drawing instructions, but only stop for the few that move or place things. */
export function placements(b, on) {
  let ctm = ID, stack = [], p = 0;
  const starts = new Int32Array(8), ends = new Int32Array(8);
  let k = 0, name = null;
  const end = b.length;
  while (p < end) {
    const c = b[p];
    if (WS[c]) { p++; continue; }
    if (c === 40) { let d = 1; p++; while (p < end && d) { const x = b[p++]; if (x === 92) p++; else if (x === 40) d++; else if (x === 41) d--; } continue; }
    if (c === 37) { while (p < end && b[p] !== 10 && b[p] !== 13) p++; continue; }
    if (c === 47) { const s = ++p; while (p < end && !WS[b[p]] && !DELIM[b[p]]) p++; name = [s, p]; continue; }
    if (DELIM[c]) { p++; continue; }
    const s = p;
    while (p < end && !WS[b[p]] && !DELIM[b[p]]) p++;
    if ((c >= 48 && c <= 57) || c === 45 || c === 46 || c === 43) { starts[k & 7] = s; ends[k & 7] = p; k++; continue; }
    const len = p - s;
    if (len === 1 && c === 113) { if (stack.length < 5000) stack.push(ctm); }
    else if (len === 1 && c === 81) { if (stack.length) ctm = stack.pop(); }
    else if (len === 2 && c === 99 && b[s + 1] === 109) { // cm
      if (k >= 6) { const m = []; for (let i = 6; i > 0; i--) m.push(parseFloat(latin1(b, starts[(k - i) & 7], ends[(k - i) & 7])) || 0); ctm = mul(m, ctm); }
    } else if (len === 2 && c === 68 && b[s + 1] === 111) { if (name) on('Do', latin1(b, name[0], name[1]), ctm); } // Do
    else if (len === 2 && c === 103 && b[s + 1] === 115) { if (name) on('gs', latin1(b, name[0], name[1]), ctm); } // gs
    else if (len === 3 && (c === 115 || c === 83) && (b[s + 1] === 99 || b[s + 1] === 67) && (b[s + 2] === 110 || b[s + 2] === 78)) { if (name) on('pattern', latin1(b, name[0], name[1]), ctm); } // scn SCN
    else if (len === 2 && c === 66 && b[s + 1] === 73) { // BI ... ID <data> EI
      let q = p;
      while (q < end - 2 && !(b[q] === 73 && b[q + 1] === 68 && WS[b[q - 1]] && WS[b[q + 2]])) q++;
      const from = q + 3;
      q = from;
      while (q < end - 1 && !(b[q] === 69 && b[q + 1] === 73 && WS[b[q - 1]] && (q + 2 >= end || WS[b[q + 2]]) && looksLikeCode(b, q + 2))) q++;
      on('inline', q - from, ctm);
      p = Math.min(end, q + 2);
    }
    k = 0; name = null;
  }
}
const looksLikeCode = (b, p) => { for (let i = 0; i < 12 && p + i < b.length; i++) { const c = b[p + i]; if (c > 126 || (c < 32 && !WS[c])) return false; } return true; };

const unhash = (s) => s.replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

export function contentBytes(doc, x) {
  const v = doc.resolve(x), list = Array.isArray(v) ? v.map((r) => doc.resolve(r)) : [v], out = [];
  for (const s of list) if (s instanceof Stream) { const { data, codec } = doc.streamData(s); if (!codec) out.push(data, Uint8Array.of(10)); }
  return out.length === 2 ? out[0] : concat(out);
}

/**
 * Map of picture object number -> { w, h, pages }: the largest size it is shown at, in points,
 * and the first pages it is on.
 */
export function pictureUse(doc, pages = doc.pages()) {
  const use = new Map(), cache = new Map(), budget = { left: 4e8 };
  const note = (num, m, page, unit) => {
    const w = Math.hypot(m[0], m[1]) * unit, h = Math.hypot(m[2], m[3]) * unit;
    let u = use.get(num);
    if (!u) use.set(num, u = { w: 0, h: 0, pages: [] });
    if (w * h > u.w * u.h) { u.w = w; u.h = h; }
    if (u.pages[u.pages.length - 1] !== page && u.pages.length < 50 && !u.pages.includes(page)) u.pages.push(page);
  };
  const parsed = (key, get) => { // each stream is read once, however often it is drawn
    if (cache.has(key)) return cache.get(key);
    const list = [];
    cache.set(key, list);
    let bytes;
    try { bytes = get(); } catch { return list; }
    budget.left -= bytes.length;
    if (budget.left > 0) placements(bytes, (kind, name, m) => { if (list.length < 200000) list.push([kind, name, m]); });
    return list;
  };
  const run = (list, resources, ctm, page, unit, depth, path) => {
    const res = doc.dict(resources), xo = doc.dict(res?.get('XObject')), gs = doc.dict(res?.get('ExtGState')), pat = doc.dict(res?.get('Pattern'));
    const seen = new Set();
    for (const [kind, raw, m] of list) {
      if (kind === 'inline') continue;
      const name = unhash(raw);
      if (kind === 'Do') {
        const ref = xo?.get(name), s = doc.resolve(ref);
        if (!(s instanceof Stream)) continue;
        const type = doc.resolve(s.dict.get('Subtype'))?.name, at = mul(m, ctm);
        if (type === 'Image') { if (ref instanceof Ref) note(ref.num, at, page, unit); } else if (type === 'Form') form(s, ref, at, page, unit, depth, path, resources);
      } else if (!seen.has(kind + name)) {
        seen.add(kind + name);
        if (kind === 'gs') { const g = doc.dict(doc.dict(gs?.get(name))?.get('SMask'))?.get('G'), s = doc.resolve(g); if (s instanceof Stream) form(s, g, mul(m, ctm), page, unit, depth, path, resources); } else {
          const r = pat?.get(name), s = doc.resolve(r);
          if (s instanceof Stream) form(s, r, ctm, page, unit, depth, path, resources);
        }
      }
    }
  };
  const form = (s, ref, m, page, unit, depth, path, outer) => {
    const id = ref instanceof Ref ? ref.num : s;
    if (depth > 14 || path.includes(id) || --budget.left < 0) return;
    const mat = doc.array(s.dict.get('Matrix'))?.map((x) => doc.num(x)) ?? ID;
    run(parsed(id, () => doc.streamData(s).data), s.dict.get('Resources') ?? outer, mul(mat.length === 6 ? mat : ID, m), page, unit, depth + 1, [...path, id]);
  };
  pages.forEach((p, i) => {
    const unit = doc.num(p.dict.get('UserUnit'), 1) || 1;
    if (p.dict.has('Contents')) run(parsed(p.dict, () => contentBytes(doc, p.dict.get('Contents'))), p.Resources, ID, i, unit, 0, []);
    for (const r of doc.array(p.dict.get('Annots')) ?? []) {
      const a = doc.dict(r), ap = doc.dict(a?.get('AP')), rect = doc.array(a?.get('Rect'))?.map((x) => doc.num(x));
      if (!ap || !rect) continue;
      for (const k of ['N', 'D', 'R']) {
        const v = doc.resolve(ap.get(k));
        const list = v instanceof Stream ? [[ap.get(k), v]] : v instanceof Map ? [...v.values()].map((x) => [x, doc.resolve(x)]) : [];
        for (const [ref, s] of list) {
          if (!(s instanceof Stream)) continue;
          const bb = doc.array(s.dict.get('BBox'))?.map((x) => doc.num(x)) ?? [0, 0, 1, 1];
          const sx = Math.abs(rect[2] - rect[0]) / (Math.abs(bb[2] - bb[0]) || 1), sy = Math.abs(rect[3] - rect[1]) / (Math.abs(bb[3] - bb[1]) || 1);
          form(s, ref, [sx, 0, 0, sy, 0, 0], i, unit, 0, [], null);
        }
      }
    }
  });
  return use;
}

