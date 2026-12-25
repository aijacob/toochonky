// Reduces a picture to a small palette. Splits colour space where the spread is widest, then lets
// k-means settle the palette, then spreads the rounding error so gradients do not show bands.

/** Exact palette when the picture has few enough colours, otherwise null. */
export function exactPalette({ d, n }, max = 256) {
  const map = new Map(), idx = new Uint8Array(d.length / n);
  let last = -1, li = 0;
  for (let i = 0, p = 0; i < idx.length; i++, p += n) {
    const key = n === 1 ? d[p] : n === 3 ? (d[p] << 16) | (d[p + 1] << 8) | d[p + 2] : d[p + 3] === 0 ? 0 : ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
    if (key !== last) {
      last = key;
      li = map.get(key);
      if (li === undefined) { if (map.size >= max) return null; map.set(key, li = map.size); }
    }
    idx[i] = li;
  }
  const pal = new Uint8Array(map.size * n);
  for (const [k, i] of map) for (let c = 0; c < n; c++) pal[i * n + c] = (k / 2 ** (8 * (n - 1 - c))) & 255;
  return { pal, idx, count: map.size };
}

/** Nearest colour lookup. Colours are sorted by their channel sum, so most of them never need checking. */
function finder(cent, n) {
  const K = cent.length, sum = cent.map((q) => { let s = 0; for (let c = 0; c < n; c++) s += q[c]; return s; }), order = [...Array(K).keys()].sort((a, b) => sum[a] - sum[b]);
  const S = Float32Array.from(order, (i) => sum[i]), C = new Float32Array(K * 4);
  order.forEach((i, k) => { for (let c = 0; c < n; c++) C[k * 4 + c] = cent[i][c]; });
  return (a, b, c, e) => {
    const s = a + b + c + e;
    let lo = 0, hi = K;
    while (lo < hi) { const m = (lo + hi) >> 1; if (S[m] < s) lo = m + 1; else hi = m; }
    let up = lo, down = lo - 1, best = 0, bd = Infinity;
    for (;;) {
      const du = up < K ? S[up] - s : Infinity, dd = down >= 0 ? s - S[down] : Infinity, near = du < dd ? du : dd;
      if (near * near >= bd * n || near === Infinity) break;
      const k = du < dd ? up++ : down--, o = k * 4, x = a - C[o], y = b - C[o + 1], z = c - C[o + 2], w = e - C[o + 3], q = x * x + y * y + z * z + w * w;
      if (q < bd) { bd = q; best = k; }
    }
    return order[best];
  };
}

export function quantize(img, max, { dither = 0.75 } = {}) {
  const exact = exactPalette(img, max);
  if (exact) return { ...exact, exact: true };
  const { w, h, n, d } = img, total = w * h, bitsPer = n === 4 ? 5 : n === 3 ? 6 : 8, shift = 8 - bitsPer;
  // Histogram on 5 or 6 bits per channel, with averages kept in full precision
  const slot = new Int32Array(1 << (bitsPer * n)).fill(-1);
  let acc = new Float64Array(4096 * 5), used = 0;
  for (let i = 0, p = 0; i < total; i++, p += n) {
    let key = 0;
    if (!(n === 4 && d[p + 3] === 0)) for (let c = 0; c < n; c++) key = (key << bitsPer) | (d[p + c] >> shift);
    let s = slot[key];
    if (s < 0) { s = slot[key] = used++ * 5; if (used * 5 > acc.length) { const b = new Float64Array(acc.length * 2); b.set(acc); acc = b; } }
    if (n === 4 && d[p + 3] === 0) { acc[s + 4]++; continue; }
    for (let c = 0; c < n; c++) acc[s + c] += d[p + c];
    acc[s + 4]++;
  }
  const pts = [];
  for (let s = 0; s < used * 5; s += 5) { const t = acc[s + 4], a = n === 4 ? acc[s + 3] / t / 255 : 1, o = [0, 0, 0, 0, t]; for (let c = 0; c < n; c++) o[c] = (acc[s + c] / t) * (c < 3 ? a : 1); pts.push(o); }
  const box = (list) => {
    let weight = 0;
    const m = [0, 0, 0, 0], v = [0, 0, 0, 0];
    for (const p of list) { weight += p[4]; for (let c = 0; c < n; c++) m[c] += p[c] * p[4]; }
    for (let c = 0; c < n; c++) m[c] /= weight;
    for (const p of list) for (let c = 0; c < n; c++) v[c] += (p[c] - m[c]) ** 2 * p[4];
    let axis = 0;
    for (let c = 1; c < n; c++) if (v[c] > v[axis]) axis = c;
    return { list, m, axis, err: v[axis], weight };
  };
  const boxes = [box(pts)];
  while (boxes.length < max) {
    let k = -1;
    for (let i = 0; i < boxes.length; i++) if (boxes[i].list.length > 1 && (k < 0 || boxes[i].err > boxes[k].err)) k = i;
    if (k < 0 || !boxes[k].err) break;
    const { list, axis, m } = boxes[k], lo = list.filter((p) => p[axis] <= m[axis]), hi = list.filter((p) => p[axis] > m[axis]);
    if (!lo.length || !hi.length) { boxes[k].err = 0; continue; }
    boxes.splice(k, 1, box(lo), box(hi));
  }
  let cent = boxes.map((b) => b.m), near = finder(cent, n);
  for (let round = 0; round < (pts.length > 30000 ? 2 : 4); round++) {
    const sum = cent.map(() => [0, 0, 0, 0, 0]);
    for (const p of pts) { const s = sum[near(p[0], p[1], p[2], p[3])], t = p[4]; s[0] += p[0] * t; s[1] += p[1] * t; s[2] += p[2] * t; s[3] += p[3] * t; s[4] += t; }
    cent = cent.map((c, i) => (sum[i][4] ? sum[i].slice(0, 4).map((x) => x / sum[i][4]) : c));
    near = finder(cent, n);
  }
  const pal = new Uint8Array(cent.length * n);
  cent.forEach((q, i) => { const a = n === 4 ? q[3] / 255 : 1; for (let c = 0; c < n; c++) pal[i * n + c] = Math.max(0, Math.min(255, Math.round(c < 3 && a > 0 ? q[c] / a : q[c]))); });
  // Map pixels, spreading the error to the neighbours, one row left to right and the next one back
  const idx = new Uint8Array(total), cache = new Int16Array(1 << (bitsPer * n)).fill(-1), line = [new Float32Array((w + 2) * n), new Float32Array((w + 2) * n)], pm = new Float32Array(cent.length * n);
  cent.forEach((q, i) => { for (let c = 0; c < n; c++) pm[i * n + c] = q[c]; });
  const px = new Float32Array(4);
  for (let y = 0; y < h; y++) {
    const cur = line[y & 1], nxt = line[(y + 1) & 1], dir = y & 1 ? -1 : 1;
    nxt.fill(0);
    for (let k = 0, x = dir > 0 ? 0 : w - 1; k < w; k++, x += dir) {
      const p = (y * w + x) * n, a = n === 4 ? d[p + 3] / 255 : 1, e = (x + 1) * n;
      let key = 0;
      for (let c = 0; c < n; c++) { let v = (c < 3 ? d[p + c] * a : d[p + c]) + cur[e + c]; v = v < 0 ? 0 : v > 255 ? 255 : v; px[c] = v; key = (key << bitsPer) | (v >> shift); }
      let i = cache[key];
      if (i < 0) i = cache[key] = near(px[0], px[1], px[2], px[3]);
      idx[y * w + x] = i;
      if (dither && a > 0) for (let c = 0; c < n; c++) {
        const er = (px[c] - pm[i * n + c]) * dither;
        cur[e + dir * n + c] += er * 0.4375; nxt[e - dir * n + c] += er * 0.1875; nxt[e + c] += er * 0.3125; nxt[e + dir * n + c] += er * 0.0625;
      }
    }
  }
  return { pal, idx, count: cent.length, exact: false };
}
