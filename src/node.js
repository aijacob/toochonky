// Node setup: native zlib, codecs read from disk.
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import zlib from 'node:zlib';
import { host } from './host.js';

const tight = { level: 9, memLevel: 9 };
host.deflate = (data, level = 9) => new Uint8Array(zlib.deflateSync(data, { ...tight, level }));
host.deflateRaw = (data, level = 9) => new Uint8Array(zlib.deflateRawSync(data, { ...tight, level }));
const quick = (fn) => (data, limit) => { try { return new Uint8Array(fn(data, { maxOutputLength: Math.min(limit, 2 ** 31 - 1) })); } catch { return null; } };
host.inflate = quick(zlib.inflateSync);
host.inflateRaw = quick(zlib.inflateRawSync);

const DEV = {
  mozjpeg_enc: '@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm', mozjpeg_dec: '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm',
  webp_enc: '@jsquash/webp/codec/enc/webp_enc_simd.wasm', webp_dec: '@jsquash/webp/codec/dec/webp_dec.wasm',
  pdfium: '@embedpdf/pdfium/dist/pdfium.wasm', libheif: 'libheif-js/libheif-wasm/libheif.wasm',
};
host.media = async (bytes, opts) => { const { shrinkMedia, withFile } = await import('./media/ffmpeg.js'); return opts.path ? shrinkMedia(opts.path, opts) : withFile(bytes, opts.type, (p) => shrinkMedia(p, opts)); };
host.measure = async (bytes, { path, type }) => { const { probe, withFile } = await import('./media/ffmpeg.js'); return path ? probe(path) : withFile(bytes, type, probe); };

const cache = new Map();
host.wasm = (name) => {
  if (!cache.has(name)) cache.set(name, (async () => {
    const shipped = new URL(`./codecs/${name}.gz`, import.meta.url); // next to the built files; in the repo they come from node_modules
    return WebAssembly.compile(existsSync(shipped) ? zlib.gunzipSync(await readFile(shipped)) : await readFile(new URL(`../node_modules/${DEV[name]}`, import.meta.url)));
  })());
  return cache.get(name);
};
