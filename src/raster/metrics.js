import { toGray, resize, fitWithin } from './resample.js';

/** Structural similarity of two pictures of the same size, 0 to 1, on 8x8 blocks of brightness. */
export function ssim(a, b) {
  const A = toGray(a), B = toGray(b), { w, h } = A;
  if (B.w !== w || B.h !== h) return ssim(A, resize(B, w, h));
  const s = 8;
  let sum = 0, n = 0;
  for (let y = 0; y + s <= h; y += 4) for (let x = 0; x + s <= w; x += 4) {
    let ma = 0, mb = 0, aa = 0, bb = 0, ab = 0;
    for (let j = 0; j < s; j++) for (let i = 0, p = (y + j) * w + x; i < s; i++, p++) { const u = A.d[p], v = B.d[p]; ma += u; mb += v; aa += u * u; bb += v * v; ab += u * v; }
    ma /= 64; mb /= 64;
    const va = aa / 64 - ma * ma, vb = bb / 64 - mb * mb, c = ab / 64 - ma * mb;
    sum += ((2 * ma * mb + 6.5025) * (2 * c + 58.5225)) / ((ma * ma + mb * mb + 6.5025) * (va + vb + 58.5225));
    n++;
  }
  return n ? sum / n : 1;
}

/** Compare at the size people look at things, so a smaller picture is judged fairly against a bigger one. */
export function likeness(original, result, side = 900) {
  const k = Math.min(1, side / Math.max(original.w, original.h)), [w, h] = fitWithin(original.w, original.h, k, 8);
  return ssim(resize(toGray(original), w, h), resize(toGray(result), w, h));
}
