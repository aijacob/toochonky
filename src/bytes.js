// Small byte helpers shared by every reader. No dependencies, works in Node and the browser.

export const latin1 = (b, s = 0, e = b.length) => {
  let out = '';
  for (let i = s; i < e; i += 8192) out += String.fromCharCode.apply(null, b.subarray(i, Math.min(e, i + 8192)));
  return out;
};
export const fromLatin1 = (str) => {
  const b = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) b[i] = str.charCodeAt(i) & 255;
  return b;
};
export const utf8 = (b) => new TextDecoder('utf-8').decode(b);
export const toUtf8 = (s) => new TextEncoder().encode(s);

/** Decode an XML part, honouring a UTF-16 byte order mark. */
export const decodeXml = (b) => {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  return utf8(b);
};

export const concat = (parts) => {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  n = 0;
  for (const p of parts) { out.set(p, n); n += p.length; }
  return out;
};

export const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export const indexOf = (hay, needle, from = 0, to = hay.length) => {
  const n = typeof needle === 'string' ? fromLatin1(needle) : needle;
  const last = to - n.length;
  outer: for (let i = hay.indexOf(n[0], from); i !== -1 && i <= last; i = hay.indexOf(n[0], i + 1)) {
    for (let j = 1; j < n.length; j++) if (hay[i + j] !== n[j]) continue outer;
    return i;
  }
  return -1;
};
export const lastIndexOf = (hay, needle, from = hay.length) => {
  const n = fromLatin1(needle);
  outer: for (let i = Math.min(from, hay.length - n.length); i >= 0; i--) {
    for (let j = 0; j < n.length; j++) if (hay[i + j] !== n[j]) continue outer;
    return i;
  }
  return -1;
};
export const startsWith = (b, s, at = 0) => {
  if (b.length < at + s.length) return false;
  for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
  return true;
};

let crcTable;
export const crc32 = (b) => {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** One line of readable text, trimmed to a sensible length. */
export const snippet = (s, max = 160) => {
  const t = String(s).replace(/[\u0000-\u001f\u007f\u00a0\s]+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '\u2026' : t;
};
