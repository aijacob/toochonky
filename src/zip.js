import { view, latin1, toUtf8, concat, crc32, lastIndexOf } from './bytes.js';
import { inflateRaw, TooBig } from './inflate.js';
import { host } from './host.js';

const MAX_TOTAL = 2 ** 31; // 2 GB unpacked. Past that it is a zip bomb or not something to open in a browser.
const damaged = (text) => Object.assign(new Error(text), { code: 'damaged' }), broken = (name) => Object.assign(damaged('This file is damaged. Part of it cannot be read.'), { entry: name });

// Names are UTF-8 today. Older programs, Windows among them, used the code page of the computer without saying which.
// 437 is a guess that keeps every name different. The original bytes are what gets written back, so nothing is lost.
const OLD = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';
const strict = (raw) => { try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw); } catch { return null; } };
const old = (raw) => Array.from(raw, (c) => (c < 128 ? String.fromCharCode(c) : OLD[c - 128])).join('');

/** The extra fields of an entry, by number. */
function extras(b) {
  const v = view(b), out = new Map();
  for (let i = 0; i + 4 <= b.length;) { const n = v.getUint16(i + 2, true); if (i + 4 + n > b.length) break; out.set(v.getUint16(i, true), b.subarray(i + 4, i + 4 + n)); i += 4 + n; }
  return out;
}
const big = (v, at) => v.getUint32(at, true) + v.getUint32(at + 4, true) * 2 ** 32;

export class Zip {
  constructor() { this.entries = new Map(); this.index = null; this.folders = false; }

  /** Part names inside Office files are not case sensitive. */
  key(name) {
    if (this.entries.has(name)) return name;
    if (!this.index) { this.index = new Map(); for (const n of this.entries.keys()) this.index.set(n.toLowerCase(), n); }
    return this.index.get(name.toLowerCase());
  }

  static read(bytes) {
    const v = view(bytes), zip = new Zip(), tail = lastIndexOf(bytes, 'PK\x05\x06');
    if (tail < 0 || tail + 22 > bytes.length) throw damaged('This file is damaged: its index is missing');
    let end = tail, count = v.getUint16(end + 10, true), size = v.getUint32(end + 12, true), at = v.getUint32(end + 16, true);
    if (tail >= 76 && latin1(bytes, tail - 20, tail - 16) === 'PK\x06\x07') { // Zip64, made for huge archives but written for small ones too
      end = lastIndexOf(bytes, 'PK\x06\x06', tail - 76);
      if (end < 0) throw damaged('This file is damaged: its index is missing');
      count = big(v, end + 32); size = big(v, end + 40); at = big(v, end + 48);
    }
    // Some files have junk in front of the archive, which shifts every offset.
    const shift = end - size - at, base = shift > 0 && (at + 4 > bytes.length || v.getUint32(at, true) !== 0x02014b50) ? shift : 0;
    at += base;
    let total = 0, seen = 0;
    while (at >= 0 && at + 46 <= end && v.getUint32(at, true) === 0x02014b50) {
      const flags = v.getUint16(at + 8, true), nlen = v.getUint16(at + 28, true), xlen = v.getUint16(at + 30, true), raw = bytes.subarray(at + 46, at + 46 + nlen), more = extras(bytes.subarray(at + 46 + nlen, at + 46 + nlen + xlen));
      const e = { name: '', raw, flags, needs: v.getUint16(at + 6, true), made: v.getUint16(at + 4, true), inner: v.getUint16(at + 36, true), outer: v.getUint32(at + 38, true), method: v.getUint16(at + 10, true), locked: !!(flags & 1), time: v.getUint32(at + 12, true), crc: v.getUint32(at + 16, true), csize: v.getUint32(at + 20, true), size: v.getUint32(at + 24, true), offset: v.getUint32(at + 42, true), src: bytes, data: null };
      const wide = more.get(0x0001), real = more.get(0x7075);
      if (wide) { const w = view(wide); let i = 0; for (const k of ['size', 'csize', 'offset']) if (e[k] === 0xffffffff && i + 8 <= wide.length) { e[k] = big(w, i); i += 8; } }
      if (real?.length > 5 && real[0] === 1 && view(real).getUint32(1, true) === crc32(raw) && strict(real.subarray(5)) !== null) { e.raw = real.subarray(5); e.flags |= 0x800; } // the name in Unicode, kept next to the old one
      e.offset += base;
      const text = strict(e.raw);
      e.name = text === null ? old(e.raw) : text.replace(/\\/g, '/'); // for looking things up. What gets written is `raw`
      total += e.size; seen++;
      if (total > MAX_TOTAL) throw new TooBig('This archive unpacks to more than 2 GB');
      zip.entries.set(e.name, e);
      at += 46 + nlen + xlen + v.getUint16(at + 32, true);
    }
    if (seen < count) throw damaged('This file is damaged: part of its index is missing');
    return zip;
  }

  names() { return [...this.entries.keys()]; }
  has(name) { return this.key(name) !== undefined; }
  /** False for the rare packing methods that only some programs know. Those entries are passed on as they are. */
  opens(name) { return [0, 8].includes(this.entries.get(this.key(name))?.method); }

  /** The packed bytes exactly as stored. */
  packed(e) {
    const v = view(e.src);
    if (e.offset + 30 > e.src.length || v.getUint32(e.offset, true) !== 0x04034b50) throw broken(e.name);
    const s = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
    if (s + e.csize > e.src.length) throw broken(e.name);
    return e.src.subarray(s, s + e.csize);
  }

  get(name) {
    const e = this.entries.get(this.key(name));
    if (!e) return null;
    if (!e.data) {
      if (e.locked) throw new Error('This archive is password protected');
      const raw = this.packed(e);
      if (e.method === 0) e.data = raw;
      else if (e.method === 8) e.data = inflateRaw(raw, e.size, Math.max(e.size, 1024));
      else throw new Error(`Unsupported zip compression in ${name}`);
      // Writing it again gives it a new checksum. Without this check a broken file would come out looking healthy
      if (e.data.length !== e.size || crc32(e.data) !== e.crc) { e.data = null; throw broken(name); }
    }
    return e.data;
  }

  /** Bytes an entry takes up inside the archive, index included. */
  weight(name) { const e = this.entries.get(this.key(name)); return (e.csize ?? this.pack(e).body.length) + 76 + 2 * toUtf8(e.name).length; }

  set(name, data) {
    name = this.key(name) ?? name;
    this.index = null;
    const { raw, flags, made, inner, outer, time, method = 8 } = this.entries.get(name) ?? {};
    this.entries.set(name, { name, raw, flags, made, inner, outer, time, method, data: typeof data === 'string' ? toUtf8(data) : data, fresh: true });
  }
  remove(name) { this.entries.delete(this.key(name)); this.index = null; }
  rename(from, to) { // keeps the position in the archive
    const k = this.key(from);
    this.entries = new Map([...this.entries].map(([n, e]) => (n === k ? [to, Object.assign(e, { name: to, raw: null })] : [n, e])));
    this.index = null;
  }

  pack(e) {
    if (e.done) return e.done;
    if (!e.fresh && !this.opens(e.name)) return (e.done = { body: this.packed(e), method: e.method, crc: e.crc, size: e.size, flags: e.flags & ~0x808, needs: e.needs });
    const data = this.get(e.name);
    let body = data, method = 0;
    // The first entry of some formats must stay unpacked, so readers can recognise the file
    if (data.length > 32 && !(e.name === 'mimetype' && e.method === 0)) {
      const z = host.deflateRaw(data, 9);
      if (z.length < body.length) { body = z; method = 8; }
      if (!e.fresh && e.method === 8 && e.csize <= body.length) { body = this.packed(e); method = 8; }
    }
    return (e.done = { body, method, crc: e.fresh ? crc32(data) : e.crc, size: data.length, flags: 0, needs: 20 });
  }

  /** Write a fresh archive, packed as tightly as deflate allows. Names, dates and file permissions stay as they were. */
  write() {
    const parts = [], dir = [];
    let at = 0;
    for (const e of this.entries.values()) {
      const folder = e.name.endsWith('/');
      if (folder && !this.folders) continue;
      const { body, method, crc, size, flags, needs } = folder ? { body: new Uint8Array(0), method: 0, crc: 0, size: 0, flags: 0, needs: 20 } : this.pack(e), name = e.raw ?? toUtf8(e.name), head = new Uint8Array(30 + name.length), h = view(head);
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, needs, true); h.setUint16(6, flags | (e.raw ? e.flags & 0x800 : 0x800), true); h.setUint16(8, method, true); h.setUint32(10, e.time ?? 0x210000, true);
      h.setUint32(14, crc, true); h.setUint32(18, body.length, true); h.setUint32(22, size, true); h.setUint16(26, name.length, true); head.set(name, 30);
      const c = new Uint8Array(46 + name.length), d = view(c);
      d.setUint32(0, 0x02014b50, true); d.setUint16(4, e.made ?? 20, true); c.set(head.subarray(4, 30), 6); d.setUint16(36, e.inner ?? 0, true); d.setUint32(38, e.outer ?? 0, true); d.setUint32(42, at, true); c.set(name, 46);
      parts.push(head, body); dir.push(c);
      at += head.length + body.length;
    }
    if (dir.length > 65535 || at > 0xfffffffe) throw Object.assign(new Error('Zip files with more than 65,535 files or 4 GB are too big for this.'), { code: 'too-big' });
    const cd = concat(dir), tail = new Uint8Array(22), t = view(tail);
    t.setUint32(0, 0x06054b50, true); t.setUint16(8, dir.length, true); t.setUint16(10, dir.length, true); t.setUint32(12, cd.length, true); t.setUint32(16, at, true);
    return concat([...parts, cd, tail]);
  }
}
