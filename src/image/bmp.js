import { view } from '../bytes.js';
import { raster } from '../raster/resample.js';

export function bmpInfo(b) {
  if (b[0] !== 0x42 || b[1] !== 0x4d || b.length < 54) return null;
  const v = view(b), h = v.getInt32(22, true), w = v.getInt32(18, true), bits = v.getUint16(28, true), pack = v.getUint32(30, true);
  return w > 0 && h && [1, 4, 8, 24, 32].includes(bits) && (pack === 0 || (pack === 3 && bits === 32)) ? { w, h: Math.abs(h), up: h > 0, bits, at: v.getUint32(10, true), pal: 14 + v.getUint32(14, true) } : null;
}

export function decodeBmp(b) {
  const { w, h, up, bits, at, pal } = bmpInfo(b), row = Math.ceil((w * bits) / 32) * 4, out = new Uint8Array(w * h * 3), step = bits >> 3;
  if (at + row * h > b.length + 4 || w * h > 3e8) throw new Error('This BMP picture is damaged');
  for (let y = 0, o = 0; y < h; y++) {
    const r = at + (up ? h - 1 - y : y) * row;
    for (let x = 0; x < w; x++, o += 3) {
      const p = bits >= 24 ? r + x * step : pal + ((b[r + ((x * bits) >> 3)] >> (8 - bits - ((x * bits) & 7))) & ((1 << bits) - 1)) * 4;
      out[o] = b[p + 2]; out[o + 1] = b[p + 1]; out[o + 2] = b[p];
    }
  }
  return raster(w, h, 3, out);
}
