// Pixels are { w, h, n, d }: width, height, channels per pixel, bytes.

export const raster = (w, h, n, d = new Uint8Array(w * h * n)) => ({ w, h, n, d });

const cubic = (x) => { // Catmull-Rom: keeps text crisp without the halos of wider filters
  x = Math.abs(x);
  return x < 1 ? 1.5 * x * x * x - 2.5 * x * x + 1 : x < 2 ? -0.5 * x * x * x + 2.5 * x * x - 4 * x + 2 : 0;
};

function weights(from, to) {
  const scale = from / to, s = Math.max(1, scale), reach = 2 * s, taps = Math.ceil(reach) * 2 + 1;
  const start = new Int32Array(to), count = new Int32Array(to), w = new Float32Array(to * taps);
  for (let i = 0; i < to; i++) {
    const c = (i + 0.5) * scale - 0.5, lo = Math.max(0, Math.ceil(c - reach)), hi = Math.min(from - 1, Math.floor(c + reach));
    let sum = 0;
    for (let j = lo; j <= hi && j - lo < taps; j++) sum += w[i * taps + j - lo] = cubic((j - c) / s);
    const n = Math.min(taps, hi - lo + 1);
    for (let j = 0; j < n; j++) w[i * taps + j] /= sum || 1;
    start[i] = lo; count[i] = n;
  }
  return { start, count, w, taps };
}

/** Resize to exactly w2 x h2. With `alpha`, see-through pixels do not bleed their hidden colour into the edges. */
export function resize(img, w2, h2, alpha = false) {
  const { w, h, n, d } = img;
  if (w2 === w && h2 === h) return img;
  // Very large reductions go through a quick block average first; the filter then does the last step.
  if (!alpha && w >= w2 * 4 && h >= h2 * 4) {
    const k = Math.min(Math.floor(w / w2 / 2), Math.floor(h / h2 / 2));
    if (k > 1) return resize(average(img, k), w2, h2);
  }
  const H = weights(w, w2), V = weights(h, h2), stride = w2 * n, res = new Uint8ClampedArray(stride * h2), acc = new Float32Array(stride);
  // Only the rows the next output row needs are kept, in a small ring
  const depth = V.taps + 1, ring = new Float32Array(depth * stride), held = new Int32Array(depth).fill(-1);
  const line = (y) => {
    const slot = y % depth, out = slot * stride;
    if (held[slot] === y) return out;
    held[slot] = y;
    const row = y * w * n, { start, count, w: W, taps } = H;
    if (n === 1) for (let x = 0; x < w2; x++) { const s = row + start[x], c = count[x], wi = x * taps; let a = 0; for (let k = 0; k < c; k++) a += d[s + k] * W[wi + k]; ring[out + x] = a; }
    else if (n === 3) for (let x = 0, o = out; x < w2; x++, o += 3) {
      const c = count[x], wi = x * taps;
      let a = 0, b = 0, e = 0;
      for (let k = 0, p = row + start[x] * 3; k < c; k++, p += 3) { const f = W[wi + k]; a += d[p] * f; b += d[p + 1] * f; e += d[p + 2] * f; }
      ring[o] = a; ring[o + 1] = b; ring[o + 2] = e;
    } else for (let x = 0, o = out; x < w2; x++, o += 4) {
      const c = count[x], wi = x * taps;
      let a = 0, b = 0, e = 0, g = 0;
      if (alpha) for (let k = 0, p = row + start[x] * 4; k < c; k++, p += 4) { const t = d[p + 3], f = W[wi + k] * t; a += d[p] * f; b += d[p + 1] * f; e += d[p + 2] * f; g += f; }
      else for (let k = 0, p = row + start[x] * 4; k < c; k++, p += 4) { const f = W[wi + k]; a += d[p] * f; b += d[p + 1] * f; e += d[p + 2] * f; g += d[p + 3] * f; }
      ring[o] = a; ring[o + 1] = b; ring[o + 2] = e; ring[o + 3] = g;
    }
    return out;
  };
  for (let y = 0; y < h2; y++) {
    acc.fill(0);
    const s = V.start[y], c = V.count[y], wi = y * V.taps;
    for (let k = 0; k < c; k++) { const f = V.w[wi + k]; if (!f) continue; const p = line(s + k); for (let i = 0; i < stride; i++) acc[i] += ring[p + i] * f; }
    if (alpha) for (let i = 0; i < stride; i += 4) { const g = acc[i + 3]; if (g > 0.5) { acc[i] /= g; acc[i + 1] /= g; acc[i + 2] /= g; } else acc[i] = acc[i + 1] = acc[i + 2] = acc[i + 3] = 0; }
    res.set(acc, y * stride);
  }
  return raster(w2, h2, n, new Uint8Array(res.buffer));
}

function average(img, k) {
  const { w, h, n, d } = img, w2 = Math.floor(w / k), h2 = Math.floor(h / k), o = new Uint8Array(w2 * h2 * n), kk = k * k;
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) for (let c = 0; c < n; c++) {
    let a = 0;
    for (let j = 0; j < k; j++) for (let i = 0, p = ((y * k + j) * w + x * k) * n + c; i < k; i++, p += n) a += d[p];
    o[(y * w2 + x) * n + c] = (a + (kk >> 1)) / kk;
  }
  return raster(w2, h2, n, o);
}

export function fitWithin(w, h, scale, min = 1) {
  return [Math.max(min, Math.round(w * scale)), Math.max(min, Math.round(h * scale))];
}

export function toGray(img) {
  if (img.n === 1) return img;
  const { w, h, n, d } = img, o = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < o.length; i++, p += n) o[i] = (d[p] * 77 + d[p + 1] * 151 + d[p + 2] * 28 + 128) >> 8;
  return raster(w, h, 1, o);
}

export function toRgba(img) {
  const { w, h, n, d } = img;
  if (n === 4) return d instanceof Uint8ClampedArray ? d : new Uint8ClampedArray(d.buffer, d.byteOffset, d.length);
  const o = new Uint8ClampedArray(w * h * 4);
  if (n === 1) for (let i = 0, p = 0; p < o.length; i++, p += 4) { o[p] = o[p + 1] = o[p + 2] = d[i]; o[p + 3] = 255; }
  else for (let i = 0, p = 0; p < o.length; i += 3, p += 4) { o[p] = d[i]; o[p + 1] = d[i + 1]; o[p + 2] = d[i + 2]; o[p + 3] = 255; }
  return o;
}

/** Drop channels: 4 -> 3 (ignoring alpha), 4 or 3 -> 1 by taking the first. */
export function takeChannels(img, n2) {
  const { w, h, n, d } = img;
  if (n === n2) return img;
  const o = new Uint8Array(w * h * n2);
  for (let i = 0, p = 0; i < o.length; i += n2, p += n) for (let c = 0; c < n2; c++) o[i + c] = d[p + c];
  return raster(w, h, n2, o);
}

/** True when an RGB picture has no real colour in it, only shades. */
export function isGrey(img, tolerance = 6) {
  const { n, d } = img;
  if (n === 1) return true;
  if (n < 3) return false;
  const step = Math.max(1, Math.floor(d.length / n / 60000)) * n;
  let off = 0, seen = 0;
  for (let p = 0; p + 2 < d.length; p += step) {
    const r = d[p], g = d[p + 1], b = d[p + 2];
    seen++;
    if (Math.max(r, g, b) - Math.min(r, g, b) > tolerance) off++;
  }
  return off <= seen * 0.0005;
}

/** How a picture behaves when squeezed: number of distinct colours (capped) and how much of it is flat. */
export function character(img) {
  const { w, h, n, d } = img, seen = new Set(), rows = Math.min(h, 400), step = h / rows;
  let flat = 0, total = 0;
  for (let r = 0; r < rows; r++) {
    const y = Math.floor(r * step) * w * n;
    for (let x = 1; x < w; x++) {
      const p = y + x * n;
      let same = true, key = 0;
      for (let c = 0; c < Math.min(n, 4); c++) { if (d[p + c] !== d[p + c - n]) same = false; key = key * 256 + d[p + c]; }
      total++;
      if (same) flat++;
      else if (seen.size <= 4096) seen.add(key);
    }
  }
  const flatness = total ? flat / total : 1;
  return { colours: seen.size, flatness, graphic: flatness > 0.55 || seen.size <= 256 };
}
