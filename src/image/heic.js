// iPhone photos. Decoding only: the result is always saved as something every website accepts.
import libheif from 'libheif-js/libheif-wasm/libheif.js';
import { host } from '../host.js';
import { indexOf, view } from '../bytes.js';
import { raster } from '../raster/resample.js';
import { opaque } from '../raster/png.js';

let mod;
// This build expects its engine the moment it starts, so it is compiled first and then plugged in
const lib = () => (mod ??= host.wasm('libheif').then((wasm) => libheif({ print() {}, printErr() {}, instantiateWasm: (imports, done) => done(new WebAssembly.Instance(wasm, imports)) })));

/** The library reports damaged photos with console.log, which would end up in the output of the command line. */
async function hushed(fn) {
  const { log } = console, own = (...a) => { if (!/^(Could not parse HEIF|Decoding image failed)/.test(a[0])) log(...a); };
  console.log = own;
  try { return await fn(); } finally { if (console.log === own) console.log = log; }
}

export const decodeHeic = (bytes) => hushed(() => decode(bytes));
async function decode(bytes) {
  const m = await lib(), dec = new m.HeifDecoder(), all = dec.decode(bytes), img = all.find((x) => x.is_primary()) ?? all[0]; // one file can hold several, such as both halves of a 3D photo
  if (!img) throw new Error('This HEIC photo is damaged');
  const w = img.get_width(), h = img.get_height();
  const out = await new Promise((ok, fail) => img.display({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }, (r) => (r ? ok(r) : fail(new Error('This HEIC photo is damaged')))));
  for (const x of all) x.free?.();
  return opaque(raster(w, h, 4, new Uint8Array(out.data.buffer)));
}

/** The colour profile, so Display P3 photos keep their colours once they are a JPG. */
export function heicIcc(b) {
  const at = indexOf(b, 'colrprof', 0, Math.min(b.length, 200000));
  if (at < 4) return null;
  const size = view(b).getUint32(at - 4);
  return size > 12 && size < 100000 ? b.slice(at + 8, at - 4 + size) : null;
}
