import { host } from './host.js';

// Tolerant inflate. Broken files are common, so on a bad block we keep what was already decoded
// instead of throwing everything away. That is why this is not DecompressionStream.

const LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LEXT = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DEXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

export class TooBig extends Error { code = 'too-big'; }

// How much one file may unpack in total. A small file can hold thousands of parts that each stay under
// the limit for a single part, so the sum counts too.
const NONE = { bytes: Infinity, nodes: Infinity }, ONE_CHECK = { bytes: 3 * (1 << 30), nodes: 1e7 };
let left = { ...NONE };
export const limited = (fn) => { const old = left; left = { ...ONE_CHECK }; try { return fn(); } finally { left = old; } };
export const spend = (kind, n) => { if ((left[kind] -= n) < 0) throw new TooBig('This file unpacks to too much'); };

const build = (lens) => {
  // Flat lookup table: code (bit-reversed) -> (symbol << 4) | length
  let max = 0;
  for (const l of lens) if (l > max) max = l;
  if (!max) return { table: new Uint32Array(1), bits: 0 };
  const count = new Uint16Array(16), next = new Uint16Array(16);
  for (const l of lens) if (l) count[l]++;
  for (let c = 0, i = 1; i < 16; i++) { c = (c + count[i - 1]) << 1; next[i] = c; }
  const table = new Uint32Array(1 << max);
  for (let s = 0; s < lens.length; s++) {
    const l = lens[s];
    if (!l) continue;
    let c = next[l]++, r = 0;
    for (let i = 0; i < l; i++) { r = (r << 1) | (c & 1); c >>= 1; }
    for (let i = r; i < table.length; i += 1 << l) table[i] = (s << 4) | l;
  }
  return { table, bits: max };
};

let fixed;
const fixedTables = () => {
  if (!fixed) {
    const l = new Uint8Array(288);
    l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
    fixed = [build(l), build(new Uint8Array(30).fill(5))];
  }
  return fixed;
};

export function inflateRaw(src, sizeHint = 0, limit = 1 << 30) {
  const quick = host.inflateRaw?.(src, limit);
  if (quick) { spend('bytes', quick.length); return quick; }
  let out = new Uint8Array(Math.min(limit, Math.max(sizeHint, src.length * 3, 1024)));
  let op = 0, ip = 0, bitBuf = 0, bitCnt = 0, bad = false;
  const need = (n) => {
    if (op + n <= out.length) return;
    if (op + n > limit) throw new TooBig('Decompressed data is too large');
    const bigger = new Uint8Array(Math.min(limit, Math.max(out.length * 2, op + n)));
    bigger.set(out.subarray(0, op));
    out = bigger;
  };
  const bits = (n) => {
    while (bitCnt < n) {
      if (ip >= src.length) { bad = true; return 0; }
      bitBuf |= src[ip++] << bitCnt; bitCnt += 8;
    }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n; bitCnt -= n;
    return v;
  };
  const sym = (t) => {
    while (bitCnt < t.bits && ip < src.length) { bitBuf |= src[ip++] << bitCnt; bitCnt += 8; }
    const e = t.table[bitBuf & ((1 << t.bits) - 1)], l = e & 15;
    if (!l || l > bitCnt) { bad = true; return -1; }
    bitBuf >>>= l; bitCnt -= l;
    return e >> 4;
  };
  for (let final = 0; !final && !bad;) {
    final = bits(1);
    const type = bits(2);
    if (bad) break;
    if (type === 0) {
      bitBuf = 0; bitCnt = 0;
      if (ip + 4 > src.length) { bad = true; break; }
      let len = src[ip] | (src[ip + 1] << 8);
      ip += 4;
      if (ip + len > src.length) { len = src.length - ip; bad = true; }
      need(len);
      out.set(src.subarray(ip, ip + len), op);
      op += len; ip += len;
      continue;
    }
    if (type === 3) { bad = true; break; }
    let lt, dt;
    if (type === 1) [lt, dt] = fixedTables();
    else {
      const hl = bits(5) + 257, hd = bits(5) + 1, hc = bits(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < hc; i++) cl[ORDER[i]] = bits(3);
      const ct = build(cl), lens = new Uint8Array(hl + hd);
      for (let i = 0; i < hl + hd && !bad;) {
        const s = sym(ct);
        if (s < 0) break;
        if (s < 16) { lens[i++] = s; continue; }
        const prev = s === 16 ? lens[i - 1] : 0;
        let rep = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7);
        while (rep-- && i < hl + hd) lens[i++] = prev;
      }
      if (bad) break;
      lt = build(lens.subarray(0, hl)); dt = build(lens.subarray(hl));
    }
    for (;;) {
      const s = sym(lt);
      if (s < 0) break;
      if (s < 256) { if (op >= out.length) need(1); out[op++] = s; continue; }
      if (s === 256) break;
      const li = s - 257;
      if (li > 28) { bad = true; break; }
      const len = LBASE[li] + (LEXT[li] ? bits(LEXT[li]) : 0);
      const di = sym(dt);
      if (di < 0 || di > 29) { bad = true; break; }
      const dist = DBASE[di] + (DEXT[di] ? bits(DEXT[di]) : 0);
      if (dist > op || bad) { bad = true; break; }
      need(len);
      for (let i = 0; i < len; i++, op++) out[op] = out[op - dist];
    }
  }
  spend('bytes', op);
  const res = out.subarray(0, op);
  res.damaged = bad;
  return res;
}

/** zlib wrapper as used by PDF and PNG. Falls back to raw data when the header is wrong. */
export function inflate(src, sizeHint, limit) {
  let i = 0;
  while (i < 4 && (src[i] === 10 || src[i] === 13)) i++;
  const quick = host.inflate?.(src, limit);
  if (quick) { spend('bytes', quick.length); return quick; }
  const zlib = (src[i] & 15) === 8 && ((src[i] << 8) | src[i + 1]) % 31 === 0;
  return inflateRaw(src.subarray(zlib || (src[i] & 15) === 8 ? i + 2 : i), sizeHint, limit);
}
