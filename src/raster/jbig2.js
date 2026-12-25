// Black and white pages, packed without losing a dot. This is the JBIG2 "generic region": every pixel is
// predicted from its neighbours. It never swaps one letter for a similar one, which is the trap that made
// some scanners change numbers in documents.

const QE = [0x5601,0x3401,0x1801,0x0ac1,0x0521,0x0221,0x5601,0x5401,0x4801,0x3801,0x3001,0x2401,0x1c01,0x1601,0x5601,0x5401,0x5101,0x4801,0x3801,0x3401,0x3001,0x2801,0x2401,0x2201,0x1c01,0x1801,0x1601,0x1401,0x1201,0x1101,0x0ac1,0x09c1,0x08a1,0x0521,0x0441,0x02a1,0x0221,0x0141,0x0111,0x0085,0x0049,0x0025,0x0015,0x0009,0x0005,0x0001,0x5601];
const NMPS = [1,2,3,4,5,38,7,8,9,10,11,12,13,29,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,45,46];
const NLPS = [1,6,9,12,29,33,6,14,14,14,17,18,20,21,14,14,15,16,17,18,19,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,46];
const SWITCH = new Set([0, 6, 14]);

class Coder {
  constructor() { this.a = 0x8000; this.c = 0; this.ct = 12; this.out = new Uint8Array(65536); this.p = 0; this.st = new Uint8Array(65536); this.mps = new Uint8Array(65536); }
  // out[0] is a scratch byte: the first real byte lands at index 1
  byteOut() {
    if (this.p + 2 >= this.out.length) { const b = new Uint8Array(this.out.length * 2); b.set(this.out); this.out = b; }
    const { out } = this;
    if (out[this.p] === 0xff) { out[++this.p] = this.c >>> 20; this.c &= 0xfffff; this.ct = 7; return; }
    if (this.c >= 0x8000000) {
      out[this.p]++;
      if (out[this.p] === 0xff) { this.c &= 0x7ffffff; out[++this.p] = this.c >>> 20; this.c &= 0xfffff; this.ct = 7; return; }
      this.c &= 0x7ffffff;
    }
    out[++this.p] = this.c >>> 19; this.c &= 0x7ffff; this.ct = 8;
  }
  encode(cx, bit) {
    const i = this.st[cx], q = QE[i];
    this.a -= q;
    if (bit === this.mps[cx]) {
      if (this.a & 0x8000) { this.c += q; return; }
      if (this.a < q) this.a = q; else this.c += q;
      this.st[cx] = NMPS[i];
    } else {
      if (this.a < q) this.c += q; else this.a = q;
      if (SWITCH.has(i)) this.mps[cx] ^= 1;
      this.st[cx] = NLPS[i];
    }
    do { this.a <<= 1; this.c *= 2; if (--this.ct === 0) this.byteOut(); } while (!(this.a & 0x8000));
  }
  finish() {
    const t = this.c + this.a;
    this.c = Math.floor(this.c / 65536) * 65536 + 0xffff;
    if (this.c >= t) this.c -= 0x8000;
    this.c *= 2 ** this.ct; this.byteOut();
    this.c *= 2 ** this.ct; this.byteOut();
    if (this.out[this.p] !== 0xff) this.out[++this.p] = 0xff;
    this.out[++this.p] = 0xac;
    return this.out.slice(1, this.p + 1);
  }
}

/** `bits` holds one byte per pixel, 1 = ink. Returns the body of a PDF JBIG2Decode stream. */
export function encodeJbig2(bits, w, h) {
  const m = new Coder(), zero = new Uint8Array(w + 8);
  let r2 = zero, r1 = zero, ltp = 0;
  for (let y = 0; y < h; y++) {
    const r0 = new Uint8Array(w + 8); // 4 pixels of margin on each side
    r0.set(bits.subarray(y * w, y * w + w), 4);
    let same = 1;
    for (let x = 4; x < w + 4; x++) if (r0[x] !== r1[x]) { same = 0; break; }
    m.encode(0x9b25, same ^ ltp);
    ltp = same;
    if (!same) {
      let a = (r2[4] << 2) | (r2[5] << 1) | r2[6], b = (r1[4] << 3) | (r1[5] << 2) | (r1[6] << 1) | r1[7], c = 0;
      a >>= 1; b >>= 1; // windows hold the pixels up to one before the position we are about to code
      for (let x = 4; x < w + 4; x++) {
        a = ((a << 1) | r2[x + 2]) & 31; b = ((b << 1) | r1[x + 3]) & 127;
        const v = r0[x];
        m.encode((a << 11) | (b << 4) | c, v);
        c = ((c << 1) | v) & 15;
      }
    }
    r2 = r1; r1 = r0;
  }
  const body = m.finish();
  const u32 = (v) => [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255];
  const head = Uint8Array.from([
    0, 0, 0, 0, 48, 0, 1, ...u32(19), ...u32(w), ...u32(h), 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0,
    0, 0, 0, 1, 38, 0, 1, ...u32(18 + 8 + body.length), ...u32(w), ...u32(h), ...u32(0), ...u32(0), 0, 0x08, 3, 255, 253, 255, 2, 254, 254, 254,
  ]);
  const out = new Uint8Array(head.length + body.length);
  out.set(head); out.set(body, head.length);
  return out;
}
