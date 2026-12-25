// Writes four-channel (CMYK) JPEG files, which the usual web encoders cannot do. Print colours stay print colours.
import { concat } from '../bytes.js';

const ZZ = [0,1,8,16,9,2,3,10,17,24,32,25,18,11,4,5,12,19,26,33,40,48,41,34,27,20,13,6,7,14,21,28,35,42,49,56,57,50,43,36,29,22,15,23,30,37,44,51,58,59,52,45,38,31,39,46,53,60,61,54,47,55,62,63];
const LUMA = [16,11,10,16,24,40,51,61,12,12,14,19,26,58,60,55,14,13,16,24,40,57,69,56,14,17,22,29,51,87,80,62,18,22,37,56,68,109,103,77,24,35,55,64,81,104,113,92,49,64,78,87,103,121,120,101,72,92,95,98,112,100,103,99];
const CHROMA = [17,18,24,47,99,99,99,99,18,21,26,66,99,99,99,99,24,26,56,99,99,99,99,99,47,66,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99,99];

const C = new Float32Array(64);
for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) C[u * 8 + x] = (u ? 0.5 : Math.SQRT1_2 / 2) * Math.cos(((2 * x + 1) * u * Math.PI) / 16);

const scaled = (t, q) => { const s = q < 50 ? 5000 / q : 200 - 2 * q; return Uint8Array.from(t, (v) => Math.max(1, Math.min(255, Math.floor((v * s + 50) / 100)))); };

/** Shortest Huffman code for these counts, at most 16 bits long, in the layout JPEG wants. */
export function huffman(freq) {
  const f = Float64Array.from([...freq, 1]), n = f.length, size = new Int32Array(n), next = new Int32Array(n).fill(-1);
  for (;;) {
    let a = -1, b = -1;
    for (let i = 0; i < n; i++) if (f[i] && (a < 0 || f[i] <= f[a])) a = i;
    for (let i = 0; i < n; i++) if (f[i] && i !== a && (b < 0 || f[i] <= f[b])) b = i;
    if (b < 0) break;
    f[a] += f[b]; f[b] = 0;
    for (size[a]++; next[a] >= 0;) { a = next[a]; size[a]++; }
    next[a] = b;
    for (size[b]++; next[b] >= 0;) { b = next[b]; size[b]++; }
  }
  const bits = new Int32Array(64);
  for (let i = 0; i < n; i++) if (size[i]) bits[size[i]]++;
  for (let i = 63; i > 16; i--) while (bits[i] > 0) { let j = i - 2; while (!bits[j]) j--; bits[i] -= 2; bits[i - 1]++; bits[j + 1] += 2; bits[j]--; }
  let i = 16;
  while (i > 0 && !bits[i]) i--;
  if (i) bits[i]--; // the reserved all-ones code
  const vals = [];
  for (let l = 1; l < 64; l++) for (let s = 0; s < n - 1; s++) if (size[s] === l) vals.push(s);
  const code = new Uint32Array(n), len = new Uint8Array(n);
  let c = 0, k = 0;
  for (let l = 1; l <= 16; l++) { for (let j = 0; j < bits[l]; j++) { code[vals[k]] = c++; len[vals[k++]] = l; } c <<= 1; }
  return { bits: bits.slice(1, 17), vals: vals.slice(0, k), code, len };
}

const width = (v) => 32 - Math.clz32(Math.abs(v));

export function encodeCmyk({ w, h, d }, q) {
  const mw = Math.ceil(w / 16), mh = Math.ceil(h / 16), W = mw * 16, H = mh * 16;
  const Y = new Float32Array(W * H), K = new Float32Array(W * H), Cb = new Float32Array((W * H) / 4), Cr = new Float32Array((W * H) / 4);
  for (let y = 0; y < H; y++) for (let x = 0, sy = Math.min(y, h - 1) * w; x < W; x++) {
    const p = (sy + Math.min(x, w - 1)) * 4, r = 255 - d[p], g = 255 - d[p + 1], b = 255 - d[p + 2], o = y * W + x, c = (y >> 1) * (W >> 1) + (x >> 1);
    Y[o] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
    Cb[c] += (-0.168736 * r - 0.331264 * g + 0.5 * b) / 4;
    Cr[c] += (0.5 * r - 0.418688 * g - 0.081312 * b) / 4;
    K[o] = d[p + 3] - 128;
  }
  const qt = [scaled(LUMA, q), scaled(CHROMA, q)], t = new Float32Array(64);
  const plane = (src, stride, bw, bh, table) => {
    const out = new Int16Array(bw * bh * 64);
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      const s = by * 8 * stride + bx * 8, o = (by * bw + bx) * 64;
      for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let a = 0; for (let x = 0; x < 8; x++) a += src[s + y * stride + x] * C[u * 8 + x]; t[y * 8 + u] = a; }
      for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) { let a = 0; for (let y = 0; y < 8; y++) a += t[y * 8 + u] * C[v * 8 + y]; const z = v * 8 + u, x = a / table[z]; out[o + z] = x < 0 ? -Math.floor(0.42 - x) : Math.floor(x + 0.42); }
    }
    return out;
  };
  const comps = [
    { z: plane(Y, W, mw * 2, mh * 2, qt[0]), bw: mw * 2, s: 2, t: 0 }, { z: plane(Cb, W >> 1, mw, mh, qt[1]), bw: mw, s: 1, t: 1 },
    { z: plane(Cr, W >> 1, mw, mh, qt[1]), bw: mw, s: 1, t: 1 }, { z: plane(K, W, mw * 2, mh * 2, qt[0]), bw: mw * 2, s: 2, t: 0 },
  ];
  const walk = (dcf, acf) => {
    const pred = [0, 0, 0, 0];
    for (let my = 0; my < mh; my++) for (let mx = 0; mx < mw; mx++) comps.forEach((c, i) => {
      for (let v = 0; v < c.s; v++) for (let u = 0; u < c.s; u++) {
        const at = ((my * c.s + v) * c.bw + mx * c.s + u) * 64, diff = c.z[at] - pred[i];
        pred[i] = c.z[at];
        dcf(c.t, width(diff), diff);
        let run = 0;
        for (let k = 1; k < 64; k++) { const x = c.z[at + ZZ[k]]; if (!x) { run++; continue; } while (run > 15) { acf(c.t, 0xf0, 0, 0); run -= 16; } const n = width(x); acf(c.t, (run << 4) | n, n, x); run = 0; }
        if (run) acf(c.t, 0, 0, 0);
      }
    });
  };
  const fd = [new Float64Array(12), new Float64Array(12)], fa = [new Float64Array(256), new Float64Array(256)];
  walk((i, n) => fd[i][n]++, (i, s) => fa[i][s]++);
  const hd = fd.map(huffman), ha = fa.map(huffman);
  let out = new Uint8Array(Math.max(4096, (W * H) >> 2)), op = 0, buf = 0, cnt = 0;
  const put = (v, n) => {
    if (!n) return;
    buf = ((buf << n) | (v & ((1 << n) - 1))) >>> 0; cnt += n;
    while (cnt >= 8) { const c = (buf >>> (cnt - 8)) & 255; if (op + 2 > out.length) { const x = new Uint8Array(out.length * 2); x.set(out); out = x; } out[op++] = c; if (c === 255) out[op++] = 0; cnt -= 8; }
    buf &= (1 << cnt) - 1;
  };
  walk((i, n, v) => { put(hd[i].code[n], hd[i].len[n]); put(v < 0 ? v - 1 : v, n); }, (i, s, n, v) => { put(ha[i].code[s], ha[i].len[s]); put(v < 0 ? v - 1 : v, n); });
  if (cnt) put((1 << (8 - cnt)) - 1, 8 - cnt);
  const seg = (m, body) => Uint8Array.from([0xff, m, (body.length + 2) >> 8, (body.length + 2) & 255, ...body]);
  const dht = (cls, id, x) => [(cls << 4) | id, ...x.bits, ...x.vals];
  return concat([
    Uint8Array.of(0xff, 0xd8), seg(0xee, [0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 2]),
    seg(0xdb, [0, ...ZZ.map((i) => qt[0][i]), 1, ...ZZ.map((i) => qt[1][i])]),
    seg(0xc0, [8, h >> 8, h & 255, w >> 8, w & 255, 4, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 4, 0x22, 0]),
    seg(0xc4, [...dht(0, 0, hd[0]), ...dht(1, 0, ha[0]), ...dht(0, 1, hd[1]), ...dht(1, 1, ha[1])]),
    seg(0xda, [4, 1, 0x00, 2, 0x11, 3, 0x11, 4, 0x00, 0, 63, 0]), out.subarray(0, op), Uint8Array.of(0xff, 0xd9),
  ]);
}
