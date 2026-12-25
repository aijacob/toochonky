// What kind of file is this? Goes by the content, because names lie.
import { indexOf, latin1, startsWith } from './bytes.js';
import { imageInfo } from './image/shrink.js';
import { isGif } from './image/gif.js';

const EXT = { pdf: 'PDF', docx: 'Word document', pptx: 'PowerPoint deck', xlsx: 'Excel workbook', odf: 'OpenDocument file', epub: 'e-book', zip: 'zip file', gif: 'GIF', jpg: 'JPG picture', png: 'PNG picture', webp: 'WebP picture', heic: 'HEIC photo', avif: 'AVIF picture', bmp: 'BMP picture' };
export const labelOf = (k) => EXT[k] ?? k;
export const extOf = (name = '') => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toLowerCase() ?? '';

/** Returns { kind, type }: kind is one of pdf, office, zip, image, gif, video, audio, old, text, other. */
export function sniff(b, name = '') {
  const ext = extOf(name), head = latin1(b, 0, Math.min(b.length, 1100));
  if (indexOf(b, '%PDF-', 0, Math.min(b.length, 1100)) >= 0) return { kind: 'pdf', type: 'pdf' };
  if (isGif(b)) return { kind: 'gif', type: 'gif' };
  if (startsWith(b, 'PK\x03\x04') || startsWith(b, 'PK\x05\x06')) return { kind: 'zip', type: 'zip' }; // Office files are zips too; the opener tells them apart
  if (startsWith(b, '\xd0\xcf\x11\xe0')) return { kind: 'old', type: ext || 'doc' };
  const img = imageInfo(b);
  if (img) return { kind: 'image', type: img.type };
  if (head.slice(4, 8) === 'ftyp') return /M4A |M4B /.test(head.slice(8, 12)) || ext === 'm4a' ? { kind: 'audio', type: 'm4a' } : { kind: 'video', type: /qt {2}/.test(head.slice(8, 12)) ? 'mov' : 'mp4' };
  if (/^(moov|mdat|wide|free|skip|pnot)$/.test(head.slice(4, 8))) return { kind: 'video', type: 'mov' };
  if (startsWith(b, '\x1a\x45\xdf\xa3')) return { kind: ext === 'mka' || ext === 'weba' ? 'audio' : 'video', type: ext === 'mkv' ? 'mkv' : 'webm' };
  if (startsWith(b, 'RIFF')) { const t = head.slice(8, 12); if (t === 'WAVE') return { kind: 'audio', type: 'wav' }; if (t === 'AVI ') return { kind: 'video', type: 'avi' }; }
  if (startsWith(b, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 6) !== 0 && ['mp3', 'mp2'].includes(ext))) return { kind: 'audio', type: 'mp3' };
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return { kind: 'audio', type: 'aac' };
  if (startsWith(b, 'OggS')) return { kind: ext === 'ogv' ? 'video' : 'audio', type: ext || 'ogg' };
  if (startsWith(b, 'fLaC')) return { kind: 'audio', type: 'flac' };
  if (startsWith(b, 'FLV') || startsWith(b, '\x30\x26\xb2\x75') || startsWith(b, '\x00\x00\x01\xba') || startsWith(b, '\x00\x00\x01\xb3') || (b[0] === 0x47 && b[188] === 0x47 && b[376] === 0x47)) return { kind: ext === 'wma' ? 'audio' : 'video', type: ext || 'video' };
  if (startsWith(b, '#!AMR')) return { kind: 'audio', type: 'amr' };
  let odd = 0;
  const n = Math.min(b.length, 8000);
  for (let i = 0; i < n; i++) if (b[i] < 9 || (b[i] > 13 && b[i] < 32 && b[i] !== 27)) odd++;
  return odd > n * 0.01 && !(b[0] === 0xff && b[1] === 0xfe) ? { kind: 'other', type: ext || 'file' } : { kind: 'text', type: ext || 'txt' };
}
