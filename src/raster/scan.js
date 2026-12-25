// Scanned pages are mostly paper. Squeezing them like a photo turns letters to mush, so a page is taken
// apart instead: the letters go into a sharp black-and-white layer, the paper and any pictures into a small
// soft one. Put back together it reads like the original at a fraction of the size.
import { raster, resize, toGray } from './resample.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Brightness of the paper and of the ink around each block of the page. */
function light(Y, b) {
  const { w, h, d } = Y, bw = Math.ceil(w / b), bh = Math.ceil(h / b), paper = new Float32Array(bw * bh), ink = new Float32Array(bw * bh), hist = new Uint16Array(64);
  for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) {
    hist.fill(0);
    let n = 0;
    for (let y = j * b, ye = Math.min(h, y + b); y < ye; y++) for (let p = y * w + i * b, e = y * w + Math.min(w, i * b + b); p < e; p++) { hist[d[p] >> 2]++; n++; }
    let c = 0, k = 63;
    while (k > 0 && (c += hist[k]) < n * 0.12) k--;
    paper[j * bw + i] = k * 4 + 2;
    c = 0; k = 0;
    while (k < 63 && (c += hist[k]) < Math.max(2, n * 0.02)) k++;
    ink[j * bw + i] = k * 4 + 2;
  }
  const spread = (src, r, pick) => { const o = new Float32Array(src.length); for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) { let v = src[j * bw + i]; for (let y = Math.max(0, j - r); y <= Math.min(bh - 1, j + r); y++) for (let x = Math.max(0, i - r); x <= Math.min(bw - 1, i + r); x++) v = pick(v, src[y * bw + x]); o[j * bw + i] = v; } return o; };
  const smooth = (src) => { const o = new Float32Array(src.length); for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) { let s = 0, n = 0; for (let y = Math.max(0, j - 1); y <= Math.min(bh - 1, j + 1); y++) for (let x = Math.max(0, i - 1); x <= Math.min(bw - 1, i + 1); x++) { s += src[y * bw + x]; n++; } o[j * bw + i] = s / n; } return o; };
  return { bw, bh, paper: smooth(spread(paper, 2, Math.max)), ink: spread(ink, 1, Math.min) };
}

/** Quick look at a small copy of the page: is this paper with writing on it? */
export function looksWritten(img) {
  const k = Math.min(1, 1100 / Math.max(img.w, img.h)), Y = resize(toGray(img), Math.max(8, Math.round(img.w * k)), Math.max(8, Math.round(img.h * k)));
  const b = 12, L = light(Y, b);
  let paper = 0, ink = 0, mid = 0;
  for (let y = 0; y < Y.h; y++) for (let x = 0; x < Y.w; x++) {
    const c = Math.floor(y / b) * L.bw + Math.floor(x / b), P = L.paper[c], v = Y.d[y * Y.w + x];
    if (v > P - 26 || v > P * 0.86) paper++; else if (v < P * 0.55) ink++; else mid++;
  }
  const n = Y.w * Y.h;
  return { paper: paper / n, ink: ink / n, mid: mid / n, written: paper / n > 0.62 && ink + mid > n * 0.002 && L.paper.reduce((a, v) => a + (v > 110), 0) > L.paper.length * 0.6 };
}

/** Group touching ink pixels and report each group's box and size. */
function groups(bits, w, h) {
  const label = new Int32Array(w * h), up = [0], area = [0], x0 = [0], x1 = [0], y0 = [0], y1 = [0];
  const root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  for (let y = 0; y < h; y++) for (let x = 0, p = y * w; x < w; x++, p++) {
    if (!bits[p]) continue;
    let l = 0;
    const join = (q) => { const k = label[q]; if (!k) return; const r = root(k); if (!l) l = r; else if (r !== l) { const a = Math.min(l, r), b = Math.max(l, r); up[b] = a; area[a] += area[b]; x0[a] = Math.min(x0[a], x0[b]); x1[a] = Math.max(x1[a], x1[b]); y0[a] = Math.min(y0[a], y0[b]); y1[a] = Math.max(y1[a], y1[b]); l = a; } };
    if (x) join(p - 1);
    if (y) { join(p - w); if (x) join(p - w - 1); if (x < w - 1) join(p - w + 1); }
    if (!l) { l = up.length; up.push(l); area.push(0); x0.push(x); x1.push(x); y0.push(y); y1.push(y); }
    label[p] = l; area[l]++;
    if (x < x0[l]) x0[l] = x; if (x > x1[l]) x1[l] = x; if (y > y1[l]) y1[l] = y;
  }
  return { label, root, area, x0, x1, y0, y1 };
}

/**
 * Split a page. `dpi` is the resolution of `img`; `ink` the resolution to keep letters at; `paper` the
 * resolution for everything else (0 = plain colour).
 * Returns { mask: { w, h, bits }, tint: [r,g,b] | null, colour: { w, h, pal, idx, count } | null, back: raster }.
 */
export function layers(img, dpi, { ink, paper, tone = 25 }) {
  const s = Math.min(1, ink / dpi), src = s < 0.93 ? resize(img, Math.max(8, Math.round(img.w * s)), Math.max(8, Math.round(img.h * s))) : img;
  const D = dpi * (src.w / img.w), { w, h, n, d } = src, Y = s < 0.93 ? toGray(src) : soften(toGray(src)), b = Math.max(6, Math.round(D / 12)), L = light(Y, b), bits = new Uint8Array(w * h);
  // A block with little clean paper and lots of in-between tones is a picture, a stamp or a shadow, not writing
  const tonal = new Uint8Array(L.bw * L.bh);
  for (let j = 0; j < L.bh; j++) for (let i = 0; i < L.bw; i++) {
    const P = L.paper[j * L.bw + i], I = L.ink[j * L.bw + i], hi = P - Math.max(18, (P - I) * 0.22), lo = I + (P - I) * 0.38;
    let clean = 0, mid = 0, c = 0;
    for (let y = j * b, ye = Math.min(h, y + b); y < ye; y++) for (let p = y * w + i * b, e = y * w + Math.min(w, i * b + b); p < e; p++) { const v = Y.d[p]; if (v >= hi) clean++; else if (v > lo) mid++; c++; }
    tonal[j * L.bw + i] = clean < c * 0.3 && mid > c * 0.3 ? 1 : 0;
  }
  // Keep only solid patches of such blocks, so a bold heading does not count as a picture. Pictures are
  // nearly always rectangles, so a patch that fills most of its box takes the whole box.
  const patch = groups(tonal, L.bw, L.bh), need = Math.max(6, Math.round((D / b) ** 2 * 0.12)), picture = new Uint8Array(tonal.length);
  const paint = (x0, y0, x1, y1) => { for (let v = Math.max(0, y0 - 1); v <= Math.min(L.bh - 1, y1 + 1); v++) for (let u = Math.max(0, x0 - 1); u <= Math.min(L.bw - 1, x1 + 1); u++) picture[v * L.bw + u] = 1; };
  for (let r = 1; r < patch.area.length; r++) if (patch.root(r) === r && patch.area[r] >= need) {
    const { x0, x1, y0, y1 } = patch, box = (x1[r] - x0[r] + 1) * (y1[r] - y0[r] + 1);
    if (patch.area[r] >= box * 0.42) paint(x0[r], y0[r], x1[r], y1[r]);
    else for (let i = 0; i < tonal.length; i++) if (patch.label[i] && patch.root(patch.label[i]) === r) paint(i % L.bw, Math.floor(i / L.bw), i % L.bw, Math.floor(i / L.bw));
  }
  for (let y = 0; y < h; y++) {
    const fy = clamp((y + 0.5) / b - 0.5, 0, L.bh - 1), j = Math.min(L.bh - 2, Math.floor(fy)), ty = L.bh > 1 ? fy - Math.max(0, j) : 0, cy = Math.floor(y / b) * L.bw;
    for (let x = 0; x < w; x++) {
      if (picture[cy + Math.floor(x / b)]) continue;
      const fx = clamp((x + 0.5) / b - 0.5, 0, L.bw - 1), i = Math.max(0, Math.min(L.bw - 2, Math.floor(fx))), tx = L.bw > 1 ? fx - i : 0, a = Math.max(0, j) * L.bw + i, r = L.bw > 1 ? 1 : 0, u = L.bh > 1 ? L.bw : 0;
      const mix = (m) => (m[a] * (1 - tx) + m[a + r] * tx) * (1 - ty) + (m[a + u] * (1 - tx) + m[a + u + r] * tx) * ty;
      const P = mix(L.paper), I = L.ink[cy + Math.floor(x / b)], gap = P - I;
      if (gap > 36 && Y.d[y * w + x] < P - gap * 0.46) bits[y * w + x] = 1;
    }
  }
  const G = groups(bits, w, h), speck = Math.max(2, Math.round((D / 300) ** 2 * 7)), big = D * 1.2;
  const verdict = new Int8Array(G.area.length);
  const bad = (r) => { if (!verdict[r]) { const gw = G.x1[r] - G.x0[r] + 1, gh = G.y1[r] - G.y0[r] + 1; verdict[r] = G.area[r] < speck || (gw > big && gh > big && G.area[r] > gw * gh * 0.4) ? 1 : -1; } return verdict[r] > 0; };
  let count = 0;
  for (let p = 0; p < bits.length; p++) if (bits[p]) { if (bad(G.root(G.label[p]))) bits[p] = 0; else count++; }

  // Colour of the writing, on a coarse grid. A page rarely has more than a few inks, so the grid only says which.
  const c = Math.max(4, Math.round(D / tone)), cw = Math.ceil(w / c), ch = Math.ceil(h / c), sum = new Float32Array(cw * ch * (n + 1));
  for (let y = 1; y < h - 1; y++) for (let x = 1, p = y * w + 1; x < w - 1; x++, p++) {
    if (!bits[p] || !(bits[p - 1] && bits[p + 1] && bits[p - w] && bits[p + w])) continue; // only the heart of a stroke has its true colour
    const o = (Math.floor(y / c) * cw + Math.floor(x / c)) * (n + 1);
    for (let k = 0; k < n; k++) sum[o + k] += d[p * n + k];
    sum[o + n]++;
  }
  const inks = pots(sum, n), colour = inks.list.length > 1 ? { w: cw, h: ch, pal: Uint8Array.from(inks.list.flat()), count: inks.list.length, idx: inks.spread(cw, ch) } : null, tint = colour ? null : inks.list[0];

  // Paper and pictures, with the holes left by the writing filled in from around them
  let back;
  if (!paper) back = raster(1, 1, n, Uint8Array.from({ length: n }, (_, k) => { let a = 0, t = 0; for (let p = 0; p < w * h; p += 97) if (!bits[p]) { a += d[p * n + k]; t++; } return t ? Math.round(a / t) : 255; }));
  else {
    const f = Math.min(1, paper / D), pw = Math.max(1, Math.round(w * f)), ph = Math.max(1, Math.round(h * f)), v = new Float32Array(pw * ph * n), m = new Float32Array(pw * ph);
    for (let y = 0; y < h; y++) { const oy = Math.min(ph - 1, Math.floor(((y + 0.5) * ph) / h)) * pw; for (let x = 0, p = y * w; x < w; x++, p++) {
      if (bits[p] || (x && bits[p - 1]) || (x < w - 1 && bits[p + 1]) || (y && bits[p - w]) || (y < h - 1 && bits[p + w])) continue;
      const o = oy + Math.min(pw - 1, Math.floor(((x + 0.5) * pw) / w));
      m[o]++; for (let k = 0; k < n; k++) v[o * n + k] += d[p * n + k];
    } }
    for (let i = 0; i < pw * ph; i++) if (m[i]) for (let k = 0; k < n; k++) v[i * n + k] /= m[i];
    back = fill(v, m, pw, ph, n);
  }
  return { mask: { w, h, bits, count }, tint, colour, back, pictures: picture.reduce((a, v) => a + v, 0) / picture.length };
}

/** Sort the ink samples into at most eight colours. */
function pots(sum, n) {
  const m = n + 1, cells = [];
  for (let o = 0; o < sum.length; o += m) if (sum[o + n] >= 2) cells.push([o / m, ...Array.from({ length: n }, (_, k) => sum[o + k] / sum[o + n]), sum[o + n]]);
  if (!cells.length) return { list: [new Array(n).fill(24)] };
  const mean = (l) => { const t = l.reduce((a, x) => a + x[n + 1], 0); return Array.from({ length: n }, (_, k) => l.reduce((a, x) => a + x[k + 1] * x[n + 1], 0) / t); };
  const gap = (x, q) => { let e = 0; for (let k = 0; k < n; k++) e = Math.max(e, Math.abs(x[k + 1] - q[k])); return e; };
  let list = [mean(cells)];
  const sort = () => { const g = list.map(() => []); for (const x of cells) { let b = 0; for (let i = 1; i < list.length; i++) if (gap(x, list[i]) < gap(x, list[b])) b = i; g[b].push(x); } return g; };
  while (list.length < 8) {
    const g = sort();
    let far = null;
    g.forEach((l, i) => { const odd = l.filter((x) => gap(x, list[i]) > 28); if (odd.length > Math.max(3, cells.length * 0.002) && (!far || odd.length > far.length)) far = odd; });
    if (!far) break;
    far.sort((a, b) => b[n + 1] - a[n + 1]);
    list.push(far[0].slice(1, n + 1));
    for (let r = 0; r < 4; r++) list = sort().map((l, i) => (l.length ? mean(l) : list[i]));
  }
  const g = sort(), of = new Map();
  g.forEach((l, i) => l.forEach((x) => of.set(x[0], i)));
  return {
    list: list.map((q) => q.map(Math.round)),
    spread(w, h) { // cells without ink take the colour of the closest inked cell
      const idx = new Int8Array(w * h).fill(-1);
      let edge = [];
      for (const [i, v] of of) { idx[i] = v; edge.push(i); }
      while (edge.length) { const nx = []; for (const i of edge) { const x = i % w; for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < idx.length && idx[j] < 0) { idx[j] = idx[i]; nx.push(j); } } edge = nx; }
      return Uint8Array.from(idx, (v) => Math.max(0, v));
    },
  };
}

/** A one-pixel blur. Scanner noise makes letter edges ragged, and ragged edges cost space. */
function soften({ w, h, d }) {
  const t = new Uint8Array(d.length), o = new Uint8Array(d.length);
  for (let y = 0; y < h; y++) for (let x = 0, p = y * w; x < w; x++, p++) t[p] = (d[x ? p - 1 : p] + 2 * d[p] + d[x < w - 1 ? p + 1 : p] + 2) >> 2;
  for (let y = 0; y < h; y++) { const u = y ? -w : 0, v = y < h - 1 ? w : 0; for (let x = 0, p = y * w; x < w; x++, p++) o[p] = (t[p + u] + 2 * t[p] + t[p + v] + 2) >> 2; }
  return raster(w, h, 1, o);
}

/** Fill cells that have no value from their neighbours, coarse to fine. */
function fill(v, m, w, h, n) {
  const levels = [{ v, m, w, h }];
  for (let L = levels[0]; L.w > 1 || L.h > 1; L = levels[levels.length - 1]) {
    const w2 = Math.ceil(L.w / 2), h2 = Math.ceil(L.h / 2), v2 = new Float32Array(w2 * h2 * n), m2 = new Float32Array(w2 * h2);
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) { const i = y * L.w + x; if (!L.m[i]) continue; const o = (y >> 1) * w2 + (x >> 1); m2[o]++; for (let k = 0; k < n; k++) v2[o * n + k] += L.v[i * n + k]; }
    for (let i = 0; i < w2 * h2; i++) if (m2[i]) for (let k = 0; k < n; k++) v2[i * n + k] /= m2[i];
    levels.push({ v: v2, m: m2, w: w2, h: h2 });
  }
  for (let l = levels.length - 2; l >= 0; l--) { const A = levels[l], B = levels[l + 1]; for (let y = 0; y < A.h; y++) for (let x = 0; x < A.w; x++) { const i = y * A.w + x; if (A.m[i]) continue; const o = (y >> 1) * B.w + (x >> 1); for (let k = 0; k < n; k++) A.v[i * n + k] = B.v[o * n + k]; } }
  const out = new Uint8Array(w * h * n);
  for (let i = 0; i < out.length; i++) out[i] = clamp(Math.round(v[i]), 0, 255);
  return raster(w, h, n, out);
}

/** Put the layers back together, to compare with the original. */
export function compose({ mask, tint, colour, back }) {
  const { w, h, bits } = mask, n = back.n, B = resize(back, w, h), out = new Uint8Array(B.d);
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) if (bits[p]) { const i = colour ? colour.idx[Math.floor((y * colour.h) / h) * colour.w + Math.floor((x * colour.w) / w)] * n : 0; for (let k = 0; k < n; k++) out[p * n + k] = colour ? colour.pal[i + k] : tint[k]; }
  return raster(w, h, n, out);
}
