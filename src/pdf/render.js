// Draws PDF pages with PDFium, the engine inside Chrome. Used to check every result against the original,
// for previews, and to read the few picture formats we do not decode ourselves.
import { init } from '@embedpdf/pdfium';
import { host } from '../host.js';
import { raster } from '../raster/resample.js';

let lib;
const pdfium = () => (lib ??= host.wasm('pdfium').then((wasm) => init({
  print() {}, printErr() {},
  instantiateWasm: (imports, done) => { WebAssembly.instantiate(wasm, imports).then((i) => done(i, wasm)); return {}; },
})).then((m) => { m.PDFiumExt_Init(); return m.pdfium; }));

export class View {
  static async open(bytes, password) {
    const P = await pdfium(), v = new View();
    v.P = P;
    v.mem = P.wasmExports.malloc(bytes.length);
    if (!v.mem) throw new Error('Not enough memory to open this PDF');
    P.HEAPU8.set(bytes, v.mem);
    const word = password ? new TextEncoder().encode(`${password}\0`) : null, at = word ? P.wasmExports.malloc(word.length) : 0;
    if (word) P.HEAPU8.set(word, at);
    v.doc = P._FPDF_LoadMemDocument(v.mem, bytes.length, at);
    if (at) { P.HEAPU8.fill(0, at, at + word.length); P.wasmExports.free(at); }
    if (!v.doc) { const code = P._FPDF_GetLastError(); P.wasmExports.free(v.mem); const e = new Error(code === 4 ? 'locked' : 'unreadable'); e.code = code; throw e; }
    v.count = P._FPDF_GetPageCount(v.doc);
    return v;
  }

  page(i, fn) {
    const { P } = this;
    try {
      const page = P._FPDF_LoadPage(this.doc, i);
      if (!page) return null;
      const r = fn(page, P._FPDF_GetPageWidthF(page), P._FPDF_GetPageHeightF(page));
      P._FPDF_ClosePage(page);
      return r;
    } catch (e) { // a crash inside the engine poisons it, so the next file gets a fresh one
      if (e instanceof WebAssembly.RuntimeError) { lib = null; this.dead = true; }
      throw e;
    }
  }

  size(i) { return this.page(i, (_, w, h) => [w, h]); }

  /** RGB pixels of one page. `scale` 1 means 72 dots per inch. */
  render(i, scale, { maxSide = 12000, annots = true, gray = false } = {}) {
    const { P } = this;
    return this.page(i, (page, pw, ph) => {
      const k = Math.min(scale, maxSide / Math.max(pw, ph, 1)), w = Math.max(1, Math.round(pw * k)), h = Math.max(1, Math.round(ph * k));
      const buf = P.wasmExports.malloc(w * h * 4);
      if (!buf) throw new Error('Not enough memory to draw this page');
      const bmp = P._FPDFBitmap_CreateEx(w, h, 4, buf, w * 4);
      P._FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
      P._FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, 0, (annots ? 1 : 0) | 0x10 /* red first */ | (gray ? 8 : 0));
      const src = P.HEAPU8.subarray(buf, buf + w * h * 4), out = new Uint8Array(w * h * 3);
      for (let p = 0, o = 0; p < src.length; p += 4, o += 3) { out[o] = src[p]; out[o + 1] = src[p + 1]; out[o + 2] = src[p + 2]; }
      P._FPDFBitmap_Destroy(bmp); P.wasmExports.free(buf);
      return raster(w, h, 3, out);
    });
  }

  /** The same PDF without its lock, and whether its author allows changes. */
  unlocked() {
    const { P } = this, free = (P._FPDF_GetDocPermissions(this.doc) & 8) !== 0, w = P._PDFiumExt_OpenFileWriter();
    try {
      P._EPDF_RemoveEncryption(this.doc);
      if (!P._FPDF_SaveAsCopy(this.doc, w, 3)) throw new Error('unreadable');
      const n = P._PDFiumExt_GetFileWriterSize(w), at = P.wasmExports.malloc(n);
      P._PDFiumExt_GetFileWriterData(w, at, n);
      const bytes = P.HEAPU8.slice(at, at + n);
      P.wasmExports.free(at);
      return { bytes, free };
    } finally { P._PDFiumExt_CloseFileWriter(w); }
  }

  /** Number of characters a reader can select on a page. */
  chars(i) {
    const { P } = this;
    return this.page(i, (page) => { const t = P._FPDFText_LoadPage(page); if (!t) return 0; const n = P._FPDFText_CountChars(t); P._FPDFText_ClosePage(t); return n; }) ?? 0;
  }

  close() { if (this.dead || !this.doc) return; this.P._FPDF_CloseDocument(this.doc); this.P.wasmExports.free(this.mem); this.doc = 0; }
}
