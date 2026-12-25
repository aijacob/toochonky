// The one place where the platform plugs in. Node swaps in its own zlib and reads codecs from disk;
// the browser uses fflate and either fetches the codecs or finds them inlined in the page.
import { zlibSync, deflateSync } from 'fflate';

export const host = {
  /** zlib stream, as used by PDF and PNG */
  deflate: (data, level = 9) => zlibSync(data, { level, mem: 9 }),
  /** bare deflate, as used by zip */
  deflateRaw: (data, level = 9) => deflateSync(data, { level, mem: 9 }),
  /** fast path only: returns null when the data is damaged, and the tolerant reader takes over */
  inflate: null,
  inflateRaw: null,
  /** compiled codec by name: 'mozjpeg_enc', 'mozjpeg_dec', 'webp_enc', 'webp_dec', 'pdfium', 'libheif' */
  wasm: async (name) => { throw new Error(`No codec loader for ${name}`); },
  /** compare two PDFs in a worker with a time limit, or null to do it right here */
  compare: null,
  /** video and sound: media(bytes, opts) shrinks, measure(bytes, opts) looks */
  media: null,
  measure: null,
  /** decode a picture format we have no codec for (AVIF in browsers), or null */
  picture: null,
};
