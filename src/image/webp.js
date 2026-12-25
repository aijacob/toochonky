import initEnc from '@jsquash/webp/codec/enc/webp_enc_simd.js';
import initDec from '@jsquash/webp/codec/dec/webp_dec.js';
import { defaultOptions } from '@jsquash/webp/meta.js';
import { host } from '../host.js';
import { latin1, view } from '../bytes.js';
import { raster, toRgba } from '../raster/resample.js';
import { opaque } from '../raster/png.js';

const start = (factory, name) => {
  let mod;
  return () => (mod ??= host.wasm(name).then((wasm) => factory({ noInitialRun: true, print() {}, printErr() {}, instantiateWasm: (imports, done) => { WebAssembly.instantiate(wasm, imports).then((i) => done(i)); return {}; } })));
};
const encoder = start(initEnc, 'webp_enc'), decoder = start(initDec, 'webp_dec');

export function webpInfo(b) {
  if (latin1(b, 0, 4) !== 'RIFF' || latin1(b, 8, 12) !== 'WEBP') return null;
  const v = view(b), type = latin1(b, 12, 16);
  let w = 0, h = 0, animated = false, extra = 0;
  if (type === 'VP8X') { animated = !!(b[20] & 2); w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16)); h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16)); } else if (type === 'VP8 ') { w = v.getUint16(26, true) & 0x3fff; h = v.getUint16(28, true) & 0x3fff; } else if (type === 'VP8L') { const x = v.getUint32(21, true); w = (x & 0x3fff) + 1; h = ((x >>> 14) & 0x3fff) + 1; }
  for (let p = 12; p + 8 <= b.length;) { const t = latin1(b, p, p + 4), n = v.getUint32(p + 4, true); if (t === 'EXIF' || t === 'XMP ' || t === 'ICCP') extra += n + 8; p += 8 + n + (n & 1); }
  return w && h ? { w, h, animated, extra } : null;
}

export async function decodeWebp(b) {
  const m = await decoder(), r = m.decode(b);
  if (!r) throw new Error('This WebP picture is damaged');
  return opaque(raster(r.width, r.height, 4, new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.length)));
}

export async function encodeWebp(img, { q, quick = false }) {
  const m = await encoder(), r = m.encode(toRgba(img), img.w, img.h, { ...defaultOptions, quality: q, method: quick ? 2 : 5, alpha_quality: q > 80 ? 100 : 90, use_sharp_yuv: quick ? 0 : 1 });
  if (!r) throw new Error('Could not write the picture');
  return new Uint8Array(r);
}
