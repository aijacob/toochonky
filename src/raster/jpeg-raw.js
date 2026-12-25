// A plain JPEG reader (baseline and progressive) that returns the stored samples of every channel.
// The fast decoder only speaks RGB, so print files with CMYK pictures come through here.
import { raster } from './resample.js';

const ZZ = new Uint8Array([0,1,8,16,9,2,3,10,17,24,32,25,18,11,4,5,12,19,26,33,40,48,41,34,27,20,13,6,7,14,21,28,35,42,49,56,57,50,43,36,29,22,15,23,30,37,44,51,58,59,52,45,38,31,39,46,53,60,61,54,47,55,62,63]);

const table = (lens, vals) => {
  const max = new Int32Array(18).fill(-1), min = new Int32Array(17), ptr = new Int32Array(17);
  let code = 0, k = 0;
  for (let l = 1; l <= 16; l++) {
    ptr[l] = k; min[l] = code;
    code += lens[l - 1]; k += lens[l - 1];
    max[l] = lens[l - 1] ? code - 1 : -1;
    code <<= 1;
  }
  return { max, min, ptr, vals };
};

const COS = new Float32Array(64);
for (let x = 0; x < 8; x++) for (let u = 0; u < 8; u++) COS[x * 8 + u] = (u ? 0.5 : Math.SQRT1_2 / 2) * Math.cos(((2 * x + 1) * u * Math.PI) / 16);

function idct(coef, at, q, out, o, stride) {
  const t = new Float32Array(64);
  for (let v = 0; v < 8; v++) {
    const r = v * 8;
    for (let x = 0; x < 8; x++) { let s = 0; for (let u = 0; u < 8; u++) { const c = coef[at + r + u]; if (c) s += c * q[r + u] * COS[x * 8 + u]; } t[r + x] = s; }
  }
  for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
    let s = 128.5;
    for (let v = 0; v < 8; v++) s += t[v * 8 + x] * COS[y * 8 + v];
    out[o + y * stride + x] = s < 0 ? 0 : s > 255 ? 255 : s;
  }
}

export function decodeRaw(b) {
  const qt = [], dc = [], ac = [], comps = [];
  let w = 0, h = 0, progressive = false, restart = 0, adobe = null, mh = 1, mv = 1, mx = 0, my = 0, done = false;
  const u16 = (p) => (b[p] << 8) | b[p + 1];

  function scan(p, list, ss, se, ah, al) {
    let buf = 0, cnt = 0, eob = 0, marker = false;
    const bit = () => {
      if (!cnt) {
        let c = p < b.length ? b[p] : 0;
        if (marker) c = 0;
        else if (c === 0xff) { const n = b[p + 1]; if (n === 0) p += 2; else if (n === 0xff) { p++; return bit(); } else { marker = true; c = 0; } }
        else p++;
        buf = c; cnt = 8;
      }
      return (buf >> --cnt) & 1;
    };
    const bits = (n) => { let v = 0; while (n--) v = (v << 1) | bit(); return v; };
    const ext = (n) => { if (!n) return 0; const v = bits(n); return v < 1 << (n - 1) ? v - (1 << n) + 1 : v; };
    const sym = (t) => { let c = 0; for (let l = 1; l <= 16; l++) { c = (c << 1) | bit(); if (t.max[l] >= 0 && c <= t.max[l] && c >= t.min[l]) return t.vals[t.ptr[l] + c - t.min[l]]; } return 0; };
    const block = (c, at) => {
      const z = c.coef;
      if (!progressive) {
        c.pred += ext(sym(dc[c.td])); z[at] = c.pred;
        for (let k = 1; k < 64;) { const s = sym(ac[c.ta]), r = s >> 4, n = s & 15; if (!n) { if (r < 15) break; k += 16; continue; } k += r; if (k > 63) break; z[at + ZZ[k++]] = ext(n); }
      } else if (!ss) {
        if (!ah) { c.pred += ext(sym(dc[c.td])); z[at] = c.pred * (1 << al); }
        else if (bit()) z[at] |= 1 << al;
      } else if (!ah) {
        if (eob) { eob--; return; }
        for (let k = ss; k <= se;) { const s = sym(ac[c.ta]), r = s >> 4, n = s & 15; if (!n) { if (r < 15) { eob = (1 << r) - 1 + (r ? bits(r) : 0); break; } k += 16; continue; } k += r; if (k > 63) break; z[at + ZZ[k++]] = ext(n) * (1 << al); }
      } else {
        const one = 1 << al;
        const refine = (i) => { if (bit() && !(z[i] & one)) z[i] += z[i] > 0 ? one : -one; };
        let k = ss;
        if (!eob) for (; k <= se; k++) {
          const s = sym(ac[c.ta]);
          let r = s >> 4, v = 0;
          if (s & 15) v = bit() ? one : -one;
          else if (r < 15) { eob = (1 << r) + (r ? bits(r) : 0); break; }
          for (; k <= se; k++) { const i = at + ZZ[k]; if (z[i]) refine(i); else if (!r--) { if (v) z[i] = v; break; } }
        }
        if (eob) { for (; k <= se; k++) { const i = at + ZZ[k]; if (z[i]) refine(i); } eob--; }
      }
    };
    const single = list.length === 1, c0 = list[0];
    const cols = single ? Math.ceil(Math.ceil((w * c0.h) / mh) / 8) : mx, rows = single ? Math.ceil(Math.ceil((h * c0.v) / mv) / 8) : my, total = cols * rows;
    for (const c of list) c.pred = 0;
    for (let i = 0; i < total; i++) {
      if (restart && i && i % restart === 0) {
        cnt = 0; eob = 0; marker = false;
        while (p < b.length - 1 && !(b[p] === 0xff && b[p + 1] >= 0xd0 && b[p + 1] <= 0xd7)) { if (b[p] === 0xff && b[p + 1] && b[p + 1] !== 0xff) return p; p++; }
        p += 2;
        for (const c of list) c.pred = 0;
      }
      const y = Math.floor(i / cols), x = i % cols;
      if (single) block(c0, (y * c0.bw + x) * 64);
      else for (const c of list) for (let v = 0; v < c.v; v++) for (let u = 0; u < c.h; u++) block(c, ((y * c.v + v) * c.bw + x * c.h + u) * 64);
    }
    while (p < b.length - 1 && !(b[p] === 0xff && b[p + 1] && b[p + 1] !== 0xff && !(b[p + 1] >= 0xd0 && b[p + 1] <= 0xd7))) p++;
    return p;
  }

  for (let p = 2; p < b.length - 1 && !done;) {
    if (b[p] !== 0xff) { p++; continue; }
    const m = b[p + 1];
    if (m === 0xff || m === 0) { p++; continue; }
    if (m === 0xd9) break;
    if (m === 1 || (m >= 0xd0 && m <= 0xd8)) { p += 2; continue; }
    const e = p + 2 + u16(p + 2);
    let s = p + 4;
    if (m === 0xdb) while (s < e) { const wide = b[s] >> 4, id = b[s] & 15, t = qt[id] = new Uint16Array(64); s++; for (let i = 0; i < 64; i++) { t[ZZ[i]] = wide ? u16(s) : b[s]; s += wide ? 2 : 1; } }
    else if (m === 0xc4) while (s < e) { const cls = b[s] >> 4, id = b[s] & 15, lens = b.subarray(s + 1, s + 17); let n = 0; for (const l of lens) n += l; (cls ? ac : dc)[id] = table(lens, b.subarray(s + 17, s + 17 + n)); s += 17 + n; }
    else if (m === 0xdd) restart = u16(s);
    else if (m === 0xee && b[s] === 0x41 && b[s + 1] === 0x64) adobe = b[s + 11];
    else if (m >= 0xc0 && m <= 0xc2) {
      progressive = m === 0xc2; h = u16(s + 1); w = u16(s + 3);
      if (!w || !h || w * h > 6e8) throw new Error('Unusable JPEG size');
      for (let i = 0; i < b[s + 5]; i++) { const q = s + 6 + i * 3; comps.push({ id: b[q], h: b[q + 1] >> 4 || 1, v: b[q + 1] & 15 || 1, tq: b[q + 2] }); }
      mh = Math.max(...comps.map((c) => c.h)); mv = Math.max(...comps.map((c) => c.v));
      mx = Math.ceil(w / (8 * mh)); my = Math.ceil(h / (8 * mv));
      for (const c of comps) { c.bw = mx * c.h; c.bh = my * c.v; c.coef = new Int16Array(c.bw * c.bh * 64); }
    } else if (m === 0xda) {
      const n = b[s], list = [];
      for (let i = 0; i < n; i++) { const c = comps.find((x) => x.id === b[s + 1 + i * 2]) ?? comps[i]; c.td = b[s + 2 + i * 2] >> 4; c.ta = b[s + 2 + i * 2] & 15; list.push(c); }
      const o = s + 1 + n * 2;
      p = scan(e, list, b[o], progressive ? b[o + 1] : 63, b[o + 2] >> 4, b[o + 2] & 15);
      continue;
    } else if (m > 0xc2 && m < 0xd0 && m !== 0xc8 && m !== 0xcc) throw new Error('Unusual JPEG');
    p = e;
  }
  if (!comps.length) throw new Error('This JPEG is damaged');
  const n = comps.length, out = new Uint8Array(w * h * n);
  comps.forEach((c, ci) => {
    const stride = c.bw * 8, plane = new Uint8Array(stride * c.bh * 8), q = qt[c.tq] ?? new Uint16Array(64).fill(1);
    for (let y = 0; y < c.bh; y++) for (let x = 0; x < c.bw; x++) idct(c.coef, (y * c.bw + x) * 64, q, plane, y * 8 * stride + x * 8, stride);
    c.coef = null;
    const sx = c.h / mh, sy = c.v / mv;
    for (let y = 0; y < h; y++) { const r = Math.floor(y * sy) * stride; for (let x = 0, o = y * w * n + ci; x < w; x++, o += n) out[o] = plane[r + (sx === 1 ? x : (x * sx) | 0)]; }
  });
  if (n === 4 && adobe === 2) for (let i = 0; i < out.length; i += 4) {
    const y = out[i], cb = out[i + 1] - 128, cr = out[i + 2] - 128, k = (v) => (v < 0 ? 255 : v > 255 ? 0 : 255 - Math.round(v));
    out[i] = k(y + 1.402 * cr); out[i + 1] = k(y - 0.344136 * cb - 0.714136 * cr); out[i + 2] = k(y + 1.772 * cb);
  }
  return raster(w, h, n, out);
}
