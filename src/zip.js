import { view, latin1, utf8, toUtf8, concat, crc32, lastIndexOf } from './bytes.js';
import { inflateRaw, TooBig } from './inflate.js';
import { host } from './host.js';

const MAX_TOTAL = 2 ** 31; // 2 GB unpacked. Past that it is a zip bomb or not something to open in a browser.

export class Zip {
  constructor() { this.entries = new Map(); this.index = null; }

  /** Part names inside Office files are not case sensitive. */
  key(name) {
    if (this.entries.has(name)) return name;
    if (!this.index) { this.index = new Map(); for (const n of this.entries.keys()) this.index.set(n.toLowerCase(), n); }
    return this.index.get(name.toLowerCase());
  }

  static read(bytes) {
    const v = view(bytes), zip = new Zip(), end = lastIndexOf(bytes, 'PK\x05\x06');
    if (end < 0 || end + 22 > bytes.length) throw Object.assign(new Error('This file is damaged: its index is missing'), { code: 'damaged' });
    let count = v.getUint16(end + 10, true), at = v.getUint32(end + 16, true);
    const size = v.getUint32(end + 12, true);
    if (at === 0xffffffff || count === 0xffff) throw new Error('Zip files over 4 GB are not supported');
    // Some files have junk in front of the archive, which shifts every offset.
    const shift = end - size - at, base = shift > 0 && v.getUint32(at, true) !== 0x02014b50 ? shift : 0;
    at += base;
    let total = 0;
    while (count-- > 0 && at + 46 <= bytes.length && v.getUint32(at, true) === 0x02014b50) {
      const flags = v.getUint16(at + 8, true), nlen = v.getUint16(at + 28, true), raw = bytes.subarray(at + 46, at + 46 + nlen);
      const name = (flags & 0x800 ? utf8(raw) : /[^\x00-\x7f]/.test(latin1(raw)) ? utf8(raw) : latin1(raw)).replace(/\\/g, '/');
      const e = { name, method: v.getUint16(at + 10, true), locked: !!(flags & 1), time: v.getUint32(at + 12, true), csize: v.getUint32(at + 20, true), size: v.getUint32(at + 24, true), offset: v.getUint32(at + 42, true) + base, src: bytes, data: null };
      total += e.size;
      if (total > MAX_TOTAL) throw new TooBig('This archive unpacks to more than 2 GB');
      zip.entries.set(name, e);
      at += 46 + nlen + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    }
    return zip;
  }

  names() { return [...this.entries.keys()]; }
  has(name) { return this.key(name) !== undefined; }

  /** The packed bytes exactly as stored. */
  packed(e) {
    const v = view(e.src);
    if (v.getUint32(e.offset, true) !== 0x04034b50) throw new Error(`Damaged zip entry: ${e.name}`);
    const s = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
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
      if (e.data.length !== e.size) throw new Error(`Damaged zip entry: ${name}`);
    }
    return e.data;
  }

  /** Bytes an entry takes up inside the archive, index included. */
  weight(name) { const e = this.entries.get(this.key(name)); return (e.csize ?? this.pack(e).body.length) + 76 + 2 * toUtf8(e.name).length; }

  set(name, data) {
    name = this.key(name) ?? name;
    this.index = null;
    const old = this.entries.get(name);
    this.entries.set(name, { name, data: typeof data === 'string' ? toUtf8(data) : data, method: old ? old.method : 8, time: old?.time, fresh: true });
  }
  remove(name) { this.entries.delete(this.key(name)); this.index = null; }
  rename(from, to) { // keeps the position in the archive
    const k = this.key(from);
    this.entries = new Map([...this.entries].map(([n, e]) => (n === k ? [to, Object.assign(e, { name: to })] : [n, e])));
    this.index = null;
  }

  pack(e) {
    if (e.done) return e.done;
    const data = this.get(e.name);
    let body = data, method = 0;
    // The first entry of some formats must stay unpacked, so readers can recognise the file
    if (data.length > 32 && !(e.name === 'mimetype' && e.method === 0)) {
      const z = host.deflateRaw(data, 9);
      if (z.length < body.length) { body = z; method = 8; }
      if (!e.fresh && e.method === 8 && e.csize <= body.length) { body = this.packed(e); method = 8; }
    }
    return (e.done = { body, method, crc: crc32(data), size: data.length });
  }

  /** Write a fresh archive, packed as tightly as deflate allows. */
  write() {
    const parts = [], dir = [];
    let at = 0;
    for (const e of this.entries.values()) {
      if (e.name.endsWith('/')) continue;
      const { body, method, crc, size } = this.pack(e), name = toUtf8(e.name), head = new Uint8Array(30 + name.length), h = view(head);
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true); h.setUint16(8, method, true); h.setUint32(10, e.time ?? 0x210000, true);
      h.setUint32(14, crc, true); h.setUint32(18, body.length, true); h.setUint32(22, size, true); h.setUint16(26, name.length, true); head.set(name, 30);
      const c = new Uint8Array(46 + name.length), d = view(c);
      d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); c.set(head.subarray(4, 30), 6); d.setUint32(42, at, true); c.set(name, 46);
      parts.push(head, body); dir.push(c);
      at += head.length + body.length;
    }
    const cd = concat(dir), tail = new Uint8Array(22), t = view(tail);
    t.setUint32(0, 0x06054b50, true); t.setUint16(8, dir.length, true); t.setUint16(10, dir.length, true); t.setUint32(12, cd.length, true); t.setUint32(16, at, true);
    return concat([...parts, cd, tail]);
  }
}
