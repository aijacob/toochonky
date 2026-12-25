// Windows bitmaps, in every variant that is still around: palettes, 16 to 32 bits, colour masks, run-length packing.
import { view } from '../bytes.js';
import { raster } from '../raster/resample.js';
import { opaque } from '../raster/png.js';

export function bmpInfo(b) {
  if (b[0] !== 0x42 || b[1] !== 0x4d || b.length < 30) return null;
  const v = view(b), head = v.getUint32(14, true), tiny = head === 12;
  if (!tiny && (head < 16 || head > 200 || b.length < 54)) return null;
  const w = tiny ? v.getUint16(18, true) : v.getInt32(18, true), h = tiny ? v.getInt16(20, true) : v.getInt32(22, true), bits = v.getUint16(tiny ? 24 : 28, true), pack = head < 20 ? 0 : v.getUint32(30, true);
  const ok = pack === 0 || (pack === 1 && bits === 8) || (pack === 2 && bits === 4) || ((pack === 3 || pack === 6) && (bits === 16 || bits === 32));
  if (!(w > 0) || !h || ![1, 2, 4, 8, 16, 24, 32].includes(bits) || !ok) return null;
  // Masks sit in the same place whether they belong to the header or follow it
  const masks = pack === 3 || pack === 6 ? [54, 58, 62, 66].map((p, i) => (i < 3 || head >= 56 || pack === 6 ? v.getUint32(p, true) : 0)) : bits === 16 ? [0x7c00, 0x3e0, 0x1f, 0] : null;
  return { w, h: Math.abs(h), up: h > 0, bits, pack, at: v.getUint32(10, true), pal: 14 + head + (head === 40 && pack === 3 ? 12 : head === 40 && pack === 6 ? 16 : 0), size: tiny ? 3 : 4, colours: (head >= 40 && v.getUint32(46, true)) || 1 << Math.min(8, bits), masks };
}

/** Colour numbers packed as "5 times this one". Pixels that are never mentioned get a number that is not on the list. */
function unpack(b, { w, h, bits, at }) {
  const out = new Uint16Array(w * h).fill(0xffff), four = bits === 4;
  let x = 0, y = 0;
  for (let p = at; p + 1 < b.length && y < h;) {
    const n = b[p++], c = b[p++];
    if (n) { for (let i = 0; i < n; i++, x++) if (x < w) out[y * w + x] = four ? (i & 1 ? c & 15 : c >> 4) : c; } else if (c === 0) { x = 0; y++; } else if (c === 1) break; else if (c === 2) { x += b[p++]; y += b[p++]; } else {
      for (let i = 0; i < c; i++, x++) if (x < w) out[y * w + x] = four ? (i & 1 ? b[p + (i >> 1)] & 15 : b[p + (i >> 1)] >> 4) : b[p + i];
      const used = four ? (c + 1) >> 1 : c; p += used + (used & 1);
    }
  }
  return out;
}

export function decodeBmp(b) {
  const info = bmpInfo(b), { w, h, up, bits, pack, at, pal, size, colours, masks } = info, last = Math.min(b.length, pal + colours * size), row = Math.ceil((w * bits) / 32) * 4, v = view(b), runs = pack === 1 || pack === 2, bytes = bits >> 3;
  if (w * h > 3e8 || (!runs && at + row * h > b.length + 4)) throw new Error('This BMP picture is damaged');
  const list = runs ? unpack(b, info) : null, part = masks?.map((m) => { const low = m ? 31 - Math.clz32(m & -m) : 0, top = m ? m >>> low : 0; return { m, low, top }; }), clear = !!part?.[3].m, n = clear ? 4 : 3, out = new Uint8Array(w * h * n);
  let seen = false;
  for (let y = 0, o = 0; y < h; y++) {
    const line = up ? h - 1 - y : y, r = at + line * row;
    for (let x = 0; x < w; x++, o += n) {
      if (part) {
        const c = bytes === 2 ? b[r + x * 2] | (b[r + x * 2 + 1] << 8) : v.getUint32(Math.min(b.length - 4, r + x * 4), true);
        for (let i = 0; i < n; i++) out[o + i] = part[i].m ? Math.round((((c & part[i].m) >>> part[i].low) * 255) / part[i].top) : 0;
        if (clear && out[o + 3]) seen = true;
      } else {
        const p = bits >= 24 ? r + x * bytes : pal + (runs ? list[line * w + x] : (b[r + ((x * bits) >> 3)] >> (8 - bits - ((x * bits) & 7))) & ((1 << bits) - 1)) * size, inside = bits >= 24 || p + 2 < last; // colour numbers beyond the list are black
        out[o] = inside ? b[p + 2] : 0; out[o + 1] = inside ? b[p + 1] : 0; out[o + 2] = inside ? b[p] : 0;
      }
    }
  }
  if (clear && !seen) for (let p = 3; p < out.length; p += 4) out[p] = 255; // programs that never filled in the see-through part
  return opaque(raster(w, h, n, out));
}
