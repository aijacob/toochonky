// A small PDF object reader: enough to walk any page tree, survive broken files, and write a clean copy.
import { latin1, fromLatin1, indexOf, lastIndexOf, startsWith } from '../bytes.js';
import { inflate, TooBig } from '../inflate.js';

const names = new Map();
export class Name { constructor(n) { this.name = n; } static of(n) { let x = names.get(n); if (!x) names.set(n, x = new Name(n)); return x; } }
export class Ref { constructor(n, g) { this.num = n; this.gen = g; } }
export class PStr { constructor(v, hex) { this.value = v; this.hex = hex; } }
export class Stream { constructor(dict, raw) { this.dict = dict; this.raw = raw; } }
export class Op { constructor(op) { this.op = op; } }
export const EOF = Symbol('eof');
export class Locked extends Error {}

const WS = new Uint8Array(256), DELIM = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;
const hexv = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);

export class Lexer {
  constructor(bytes, pos = 0, end = bytes.length) { this.b = bytes; this.p = pos; this.end = end; }

  ws() {
    const { b, end } = this;
    while (this.p < end) {
      const c = b[this.p];
      if (WS[c]) this.p++;
      else if (c === 37) { while (this.p < end && b[this.p] !== 10 && b[this.p] !== 13) this.p++; }
      else break;
    }
  }

  /** Read one object. In content streams, bare words come back as Op. */
  obj(depth = 0) {
    this.ws();
    const { b, end } = this;
    if (this.p >= end) return EOF;
    const c = b[this.p];
    if (c === 47) return this.nameTok();
    if (c === 40) return this.str();
    if (c === 60) {
      if (b[this.p + 1] === 60) { this.p += 2; return this.dict(depth); }
      return this.hex();
    }
    if (c === 91) {
      this.p++;
      const a = [];
      for (;;) {
        this.ws();
        if (this.p >= end) return a;
        if (b[this.p] === 93) { this.p++; return a; }
        const v = depth > 60 ? EOF : this.obj(depth + 1);
        if (v === EOF) return a;
        if (v instanceof Op) {
          if (v.op === 'R' && a.length >= 2) { const g = a.pop(), n = a.pop(); a.push(new Ref(n, g)); }
          else if (v.op === 'endobj' || v.op === 'endstream') return a;
          continue;
        }
        a.push(v);
      }
    }
    if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) return this.num();
    if (c === 93 || c === 41 || c === 62 || c === 123 || c === 125) { this.p++; return new Op(String.fromCharCode(c)); }
    const s = this.p;
    while (this.p < end && !WS[b[this.p]] && !DELIM[b[this.p]]) this.p++;
    const w = latin1(b, s, this.p);
    return w === 'true' ? true : w === 'false' ? false : w === 'null' ? null : new Op(w);
  }

  num() {
    const { b, end } = this, s = this.p;
    let neg = false, v = 0, frac = 0, dot = false, digits = 0;
    while (b[this.p] === 43 || b[this.p] === 45) { if (b[this.p] === 45) neg = true; this.p++; }
    for (; this.p < end; this.p++) {
      const c = b[this.p];
      if (c >= 48 && c <= 57) { digits++; if (dot) { frac /= 10; v += (c - 48) * frac; } else v = v * 10 + c - 48; }
      else if (c === 46 && !dot) { dot = true; frac = 1; }
      else if (c === 45) continue; // some writers emit "0.-5"
      else break;
    }
    if (!digits && !dot) { while (this.p < end && !WS[b[this.p]] && !DELIM[b[this.p]]) this.p++; return new Op(latin1(b, s, Math.max(this.p, s + 1))); }
    return neg ? -v : v;
  }

  nameTok() {
    const { b, end } = this;
    let s = ++this.p, out = '';
    while (this.p < end && !WS[b[this.p]] && !DELIM[b[this.p]]) {
      if (b[this.p] === 35 && hexv(b[this.p + 1]) >= 0 && hexv(b[this.p + 2]) >= 0) {
        out += latin1(b, s, this.p) + String.fromCharCode(hexv(b[this.p + 1]) * 16 + hexv(b[this.p + 2]));
        this.p += 3; s = this.p;
      } else this.p++;
    }
    return Name.of(out + latin1(b, s, this.p));
  }

  str() {
    const { b, end } = this, out = [];
    let depth = 1;
    this.p++;
    while (this.p < end) {
      let c = b[this.p++];
      if (c === 40) depth++;
      else if (c === 41) { if (!--depth) break; }
      else if (c === 92) {
        c = b[this.p++];
        const i = 'nrtbf'.indexOf(String.fromCharCode(c));
        if (i >= 0) c = [10, 13, 9, 8, 12][i];
        else if (c === 13) { if (b[this.p] === 10) this.p++; continue; }
        else if (c === 10) continue;
        else if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let k = 0; k < 2 && b[this.p] >= 48 && b[this.p] <= 55; k++) v = v * 8 + b[this.p++] - 48;
          c = v & 255;
        }
      } else if (c === 13) { if (b[this.p] === 10) this.p++; c = 10; }
      out.push(c);
    }
    return new PStr(latin1(Uint8Array.from(out)));
  }

  hex() {
    const { b, end } = this, out = [];
    let hi = -1;
    this.p++;
    while (this.p < end && b[this.p] !== 62) {
      const v = hexv(b[this.p++]);
      if (v < 0) continue;
      if (hi < 0) hi = v; else { out.push(hi * 16 + v); hi = -1; }
    }
    this.p++;
    if (hi >= 0) out.push(hi * 16);
    return new PStr(latin1(Uint8Array.from(out)), true);
  }

  dict(depth) {
    const d = new Map(), { b, end } = this;
    let key = null, stack = [];
    const flush = () => { if (key) d.set(key, stack.length ? stack[stack.length - 1] : null); stack = []; };
    for (;;) {
      this.ws();
      if (this.p >= end) break;
      if (b[this.p] === 62) { this.p += b[this.p + 1] === 62 ? 2 : 1; break; }
      const v = depth > 60 ? EOF : this.obj(depth + 1);
      if (v === EOF) break;
      if (v instanceof Name && (!key || stack.length)) { flush(); key = v.name; continue; }
      if (v instanceof Op) {
        if (v.op === 'R' && stack.length >= 2) { const g = stack.pop(), n = stack.pop(); stack.push(new Ref(n, g)); }
        else if (v.op === 'endobj' || v.op === 'stream') { this.p -= v.op.length; break; }
        continue;
      }
      stack.push(v);
    }
    flush();
    return d;
  }
}

const isDict = (x) => x instanceof Map;

export class Doc {
  constructor(bytes) {
    const at = indexOf(bytes, '%PDF-', 0, Math.min(bytes.length, 2048));
    this.b = at > 0 ? bytes.subarray(at) : bytes;
    this.xref = new Map();
    this.cache = new Map();
    this.objStm = new Map();
    this.trailer = null;
    this.rebuilt = false;
    try {
      this.loadChain();
      if (!isDict(this.resolve(this.root()?.get('Pages')))) throw new Error('no pages');
    } catch (e) { if (e instanceof TooBig) throw e; this.rebuild(); }
    if (this.trailer.get('Encrypt')) throw new Locked('locked');
  }

  /** Add a new object and get a reference to it. */
  add(obj) { this.next ??= [...this.xref.keys()].reduce((a, b) => Math.max(a, b), 0) + 1; const n = this.next++; this.cache.set(n, obj); return new Ref(n, 0); }

  root() { const r = this.resolve(this.trailer?.get('Root')); return isDict(r) ? r : null; }

  loadChain() {
    const at = lastIndexOf(this.b, 'startxref');
    if (at < 0) throw new Error('no startxref');
    let next = [new Lexer(this.b, at + 9).obj()];
    const seen = new Set();
    this.sections = 0;
    while (next.length) {
      const pos = next.shift();
      if (typeof pos !== 'number' || seen.has(pos)) continue;
      if (pos <= 0 && seen.size) continue;
      seen.add(pos);
      const t = this.section(pos);
      this.sections++;
      if (!this.trailer) this.trailer = t;
      else for (const k of ['Root', 'Info', 'Encrypt', 'ID']) if (!this.trailer.has(k) && t.has(k)) this.trailer.set(k, t.get(k));
      next = [t.get('XRefStm'), t.get('Prev'), ...next].filter((x) => typeof x === 'number');
    }
  }

  section(pos) {
    const lx = new Lexer(this.b, pos);
    lx.ws();
    if (startsWith(this.b, 'xref', lx.p)) {
      lx.p += 4;
      for (;;) {
        let first = lx.obj();
        if (first instanceof Op) { if (first.op === 'trailer') break; throw new Error('bad xref'); }
        const n = lx.obj();
        if (typeof first !== 'number' || typeof n !== 'number') throw new Error('bad xref');
        for (let i = 0; i < n; i++) {
          const save = lx.p, off = lx.obj();
          if (off === EOF) break;
          if (off instanceof Op) { lx.p = save; break; }
          const gen = lx.obj(), t = lx.obj();
          if (i === 0 && first === 1 && off === 0 && gen === 65535) first = 0; // common off-by-one
          if (t instanceof Op && t.op === 'n' && !this.xref.has(first + i)) this.xref.set(first + i, { off, gen });
          else if (!this.xref.has(first + i)) this.xref.set(first + i, null);
        }
      }
      const t = lx.obj();
      if (!isDict(t)) throw new Error('bad trailer');
      return t;
    }
    const s = this.readObj(pos);
    if (!(s instanceof Stream)) throw new Error('bad xref stream');
    const d = this.streamData(s).data, W = this.resolve(s.dict.get('W'));
    const index = this.resolve(s.dict.get('Index')) ?? [0, this.resolve(s.dict.get('Size'))];
    if (!Array.isArray(W) || !(W[0] + W[1] + W[2] > 0) || W.some((w) => !(w >= 0 && w <= 8))) throw new Error('bad xref stream');
    let p = 0;
    const field = (w, def) => { if (!w) return def; let v = 0; while (w--) v = v * 256 + d[p++]; return v; };
    for (let k = 0; k + 1 < index.length; k += 2) {
      for (let i = 0; i < index[k + 1] && p < d.length; i++) {
        const type = field(W[0], 1), a = field(W[1], 0), g = field(W[2], 0), num = index[k] + i;
        if (this.xref.has(num)) continue;
        this.xref.set(num, type === 1 ? { off: a, gen: g } : type === 2 ? { stm: a, idx: g } : null);
      }
    }
    return s.dict;
  }

  /** The index is broken or lies: find every object by hand. */
  rebuild() {
    const { b } = this;
    this.rebuilt = true;
    this.xref = new Map(); this.cache.clear(); this.objStm.clear();
    let trailer = null;
    const stms = [];
    for (let i = indexOf(b, 'obj'); i >= 0; i = indexOf(b, 'obj', i + 3)) {
      if (b[i - 1] === 100) continue; // endobj
      let p = i - 1;
      const back = () => { while (p >= 0 && WS[b[p]]) p--; const e = p + 1; while (p >= 0 && b[p] >= 48 && b[p] <= 57) p--; return e > p + 1 ? parseInt(latin1(b, p + 1, e), 10) : NaN; };
      const gen = back(), num = back();
      if (Number.isNaN(num) || Number.isNaN(gen)) continue;
      this.xref.set(num, { off: p + 1, gen });
      const head = latin1(b, i, Math.min(b.length, i + 400));
      if (/\/Type\s*\/ObjStm/.test(head)) stms.push(num);
      if (/\/Type\s*\/XRef/.test(head)) { const o = this.tryRead(p + 1); if (o instanceof Stream && o.dict.has('Root')) trailer = o.dict; }
    }
    for (const num of stms) {
      const list = this.objStream(num);
      if (list) list.nums.forEach((n, idx) => { if (!this.xref.has(n)) this.xref.set(n, { stm: num, idx }); });
    }
    for (let i = indexOf(b, 'trailer'); i >= 0; i = indexOf(b, 'trailer', i + 7)) {
      const t = new Lexer(b, i + 7).obj();
      if (isDict(t) && t.has('Root')) trailer = trailer && !trailer.has('XRefStm') && trailer.has('Encrypt') && !t.has('Encrypt') ? new Map([...trailer, ...t]) : t;
    }
    const usable = (r) => { const o = this.resolve(r); return isDict(o) && isDict(this.resolve(o.get('Pages'))); };
    if (!trailer || !usable(trailer.get('Root'))) {
      for (const num of this.xref.keys()) {
        const o = this.get(num), ref = new Ref(num, 0);
        if (isDict(o) && o.get('Type')?.name === 'Catalog' && (usable(ref) || !trailer)) trailer = new Map([...(trailer ?? []), ['Root', ref]]);
      }
    }
    if (!trailer) throw new Error('This PDF is too damaged to read');
    this.trailer = trailer;
  }

  tryRead(pos) { try { return this.readObj(pos); } catch { return null; } }

  readObj(pos, want) {
    const lx = new Lexer(this.b, pos), num = lx.obj();
    lx.obj();
    const kw = lx.obj();
    if (!(kw instanceof Op) || !kw.op.startsWith('obj') || (want !== undefined && num !== want)) throw new Error('bad object');
    if (kw.op.length > 3) lx.p -= kw.op.length - 3;
    const v = lx.obj();
    if (!isDict(v)) return v instanceof Op || v === EOF ? null : v;
    lx.ws();
    if (!startsWith(this.b, 'stream', lx.p)) return v;
    let s = lx.p + 6;
    if (this.b[s] === 13) s++;
    if (this.b[s] === 10) s++;
    let len = v.get('Length');
    if (len instanceof Ref) { try { len = this.resolve(len); } catch { len = null; } }
    let e = typeof len === 'number' ? s + len : -1;
    if (e < s || e > this.b.length || indexOf(this.b, 'endstream', e, Math.min(this.b.length, e + 24)) < 0) {
      e = indexOf(this.b, 'endstream', s);
      if (e < 0) e = this.b.length;
      else if (this.b[e - 1] === 10) e -= this.b[e - 2] === 13 ? 2 : 1;
      else if (this.b[e - 1] === 13) e--;
    }
    return new Stream(v, this.b.subarray(s, Math.max(s, e)));
  }

  objStream(num) {
    if (this.objStm.has(num)) return this.objStm.get(num);
    this.objStm.set(num, null); // guards against a stream that contains itself
    const s = this.get(num);
    if (!(s instanceof Stream)) return null;
    const { data } = this.streamData(s), n = this.resolve(s.dict.get('N')), first = this.resolve(s.dict.get('First'));
    const lx = new Lexer(data), nums = [], offs = [];
    for (let i = 0; i < n; i++) { const a = lx.obj(), o = lx.obj(); if (typeof a !== 'number' || typeof o !== 'number') break; nums.push(a); offs.push(first + o); }
    const rec = { nums, offs, data };
    this.objStm.set(num, rec);
    return rec;
  }

  get(num) {
    if (this.cache.has(num)) return this.cache.get(num);
    const e = this.xref.get(num);
    let v = null;
    if (e) {
      this.cache.set(num, null);
      if (e.stm !== undefined) {
        const s = this.objStream(e.stm);
        if (s) {
          const i = s.nums[e.idx] === num ? e.idx : s.nums.indexOf(num);
          if (i >= 0) { v = new Lexer(s.data, s.offs[i]).obj(); if (v === EOF || v instanceof Op) v = null; }
        }
      } else {
        try { v = this.readObj(e.off, num); } catch (err) { if (err instanceof TooBig) throw err; if (!this.rebuilt) { this.cache.clear(); this.rebuild(); return this.get(num); } }
      }
    }
    this.cache.set(num, v);
    return v;
  }

  resolve(x) {
    for (let i = 0; x instanceof Ref && i < 20; i++) x = this.get(x.num);
    return x instanceof Ref ? null : x;
  }
  dict(x) { const v = this.resolve(x); return v instanceof Stream ? v.dict : isDict(v) ? v : null; }
  num(x, def = 0) { const v = this.resolve(x); return typeof v === 'number' ? v : def; }
  array(x) { const v = this.resolve(x); return Array.isArray(v) ? v : null; }

  /** Decode filters. Image codecs are left alone and reported in `codec`. */
  streamData(s) {
    let data = s.raw;
    let f = this.resolve(s.dict.get('Filter') ?? s.dict.get('F')), parms = this.resolve(s.dict.get('DecodeParms') ?? s.dict.get('DP'));
    f = f instanceof Name ? [f] : Array.isArray(f) ? f : [];
    parms = Array.isArray(parms) ? parms : [parms];
    for (let i = 0; i < f.length; i++) {
      const name = this.resolve(f[i])?.name, p = this.dict(parms[i]);
      if (name === 'FlateDecode' || name === 'Fl') data = predict(this, inflate(data, 0, 1 << 28), p);
      else if (name === 'LZWDecode' || name === 'LZW') data = predict(this, lzw(data, this.num(p?.get('EarlyChange'), 1)), p);
      else if (name === 'ASCIIHexDecode' || name === 'AHx') { const lx = new Lexer(data, -1); lx.p = -1; data = fromLatin1(lx.hex().value); }
      else if (name === 'ASCII85Decode' || name === 'A85') data = a85(data);
      else if (name === 'RunLengthDecode' || name === 'RL') data = rl(data);
      else if (name === 'Crypt') continue;
      else return { data, codec: name };
    }
    return { data, codec: null };
  }

  /** Every page with its inherited attributes. */
  pages(limit = Infinity) {
    const out = [], seen = new Set();
    const go = (ref, inh, depth) => {
      if (out.length >= limit || depth > 60) return;
      const key = ref instanceof Ref ? ref.num : ref;
      if (seen.has(key)) return;
      seen.add(key);
      const d = this.dict(ref);
      if (!d) return;
      const here = { ...inh };
      for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) if (d.has(k)) here[k] = d.get(k);
      const kids = this.array(d.get('Kids'));
      if (kids && d.get('Type')?.name !== 'Page') for (const k of kids) go(k, here, depth + 1);
      else out.push({ dict: d, ref: ref instanceof Ref ? ref : null, ...here });
    };
    go(this.root()?.get('Pages'), {}, 0);
    return out;
  }
}

function predict(doc, d, p) {
  const pred = doc.num(p?.get('Predictor'), 1);
  if (pred < 2) return d;
  const colors = doc.num(p.get('Colors'), 1), bpc = doc.num(p.get('BitsPerComponent'), 8), cols = doc.num(p.get('Columns'), 1);
  const bpp = Math.max(1, (colors * bpc) >> 3), row = (colors * bpc * cols + 7) >> 3;
  if (pred === 2) {
    if (bpc === 8) for (let r = 0; r + row <= d.length; r += row) for (let i = bpp; i < row; i++) d[r + i] = (d[r + i] + d[r + i - bpp]) & 255;
    return d;
  }
  const rows = Math.ceil(d.length / (row + 1)), out = new Uint8Array(rows * row);
  for (let r = 0; r < rows; r++) {
    const t = d[r * (row + 1)], s = r * (row + 1) + 1, o = r * row;
    for (let i = 0; i < row && s + i < d.length; i++) {
      const a = i >= bpp ? out[o + i - bpp] : 0, b = r ? out[o + i - row] : 0, c = r && i >= bpp ? out[o + i - row - bpp] : 0;
      let v = d[s + i];
      if (t === 1) v += a;
      else if (t === 2) v += b;
      else if (t === 3) v += (a + b) >> 1;
      else if (t === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[o + i] = v;
    }
  }
  return out;
}

const MAX_LIST = 6e7; // LZW and run length data can grow a thousandfold
function lzw(src, early) {
  const out = [];
  let dict = [], size = 9, buf = 0, cnt = 0, prev = null;
  const reset = () => { dict = []; for (let i = 0; i < 256; i++) dict[i] = [i]; dict[256] = dict[257] = []; size = 9; prev = null; };
  reset();
  for (const byte of src) {
    buf = ((buf << 8) | byte) & 0xffffff; cnt += 8;
    if (cnt < size) continue;
    cnt -= size;
    const code = (buf >> cnt) & ((1 << size) - 1);
    if (code === 256) { reset(); continue; }
    if (code === 257) break;
    let e;
    if (code < dict.length) e = dict[code];
    else if (prev) e = [...prev, prev[0]];
    else break;
    for (const v of e) out.push(v);
    if (out.length > MAX_LIST) throw new TooBig('This PDF unpacks to too much');
    if (prev && dict.length < 4096) dict.push([...prev, e[0]]);
    prev = e;
    const n = dict.length + early;
    size = n >= 2048 ? 12 : n >= 1024 ? 11 : n >= 512 ? 10 : 9;
  }
  return Uint8Array.from(out);
}

function a85(src) {
  const out = [];
  let t = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (WS[c]) continue;
    if (c === 126) break;
    if (c === 122 && !t.length) { out.push(0, 0, 0, 0); continue; }
    if (c < 33 || c > 117) continue;
    t.push(c - 33);
    if (t.length === 5) { const v = t.reduce((a, x) => a * 85 + x, 0); out.push((v / 16777216) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255); t = []; }
  }
  if (t.length > 1) {
    const n = t.length - 1;
    while (t.length < 5) t.push(84);
    const v = t.reduce((a, x) => a * 85 + x, 0);
    out.push(...[(v / 16777216) & 255, (v >> 16) & 255, (v >> 8) & 255].slice(0, n));
  }
  return Uint8Array.from(out);
}

function rl(src) {
  const out = [];
  for (let i = 0; i < src.length;) {
    const n = src[i++];
    if (n === 128) break;
    if (n < 128) { for (let k = 0; k <= n && i < src.length; k++) out.push(src[i++]); }
    else { const v = src[i++]; for (let k = 0; k < 257 - n; k++) out.push(v); }
    if (out.length > MAX_LIST) throw new TooBig('This PDF unpacks to too much');
  }
  return Uint8Array.from(out);
}

/** Text strings in PDF dictionaries: UTF-16 with a mark, UTF-8 with a mark, or roughly Latin-1. */
export const pdfText = (x) => {
  if (!(x instanceof PStr)) return x instanceof Name ? x.name : '';
  const v = x.value;
  if (v.startsWith('\xfe\xff')) return new TextDecoder('utf-16be').decode(fromLatin1(v.slice(2)));
  if (v.startsWith('\xff\xfe')) return new TextDecoder('utf-16le').decode(fromLatin1(v.slice(2)));
  if (v.startsWith('\xef\xbb\xbf')) return new TextDecoder().decode(fromLatin1(v.slice(3)));
  return new TextDecoder('windows-1252').decode(fromLatin1(v));
};
