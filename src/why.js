// "Why is this file so big?" for every kind of file, in words a person can act on.
import { host } from './host.js';
import { sniff } from './sniff.js';
import { formatSize } from './size.js';
import { openPdf } from './pdf/shrink.js';
import { weighPdf } from './pdf/why.js';
import { openOffice } from './office/open.js';
import { imageInfo } from './image/shrink.js';
import { gifInfo } from './image/gif.js';
import { jpegInfo } from './raster/jpeg.js';
import { pngInfo } from './raster/png.js';

const LABEL = { pdf: 'PDF', docx: 'Word document', pptx: 'PowerPoint deck', xlsx: 'Excel workbook', odf: 'OpenDocument file', epub: 'e-book', zip: 'zip file', gif: 'GIF', jpg: 'JPG picture', png: 'PNG picture', webp: 'WebP picture', heic: 'HEIC photo', avif: 'AVIF picture', bmp: 'BMP picture', video: 'video', audio: 'sound file', text: 'text file', other: 'file' };
export const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
export const clock = (s) => { const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = String(t % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const share = (a, b) => { const p = (a / b) * 100; return p >= 99 ? 'Almost all' : p >= 10 ? `${Math.round(p)}%` : p >= 1 ? `${Math.round(p)}%` : 'Under 1%'; };
const times = (n) => (n >= 10 ? Math.round(n / 5) * 5 : Math.round(n));
/** Screens and office printers top out near 200 dots an inch. Anything above that is weight without benefit. */
const extra = (dpi) => (dpi > 283 && dpi < 1e5 ? times((dpi / 200) ** 2) : 0);
const pixels = (w, h) => `${w.toLocaleString('en', { useGrouping: false })} × ${h.toLocaleString('en', { useGrouping: false })}`;

/** Width and height the way the picture is seen, not the way it is stored. */
function upright(i, b) {
  if (i.orientation > 4) return { ...i, w: i.h, h: i.w };
  if (i.w || !['heic', 'avif'].includes(i.type)) return i;
  const v = new DataView(b.buffer, b.byteOffset, b.length), out = { ...i };
  for (let p = 4; p < Math.min(b.length - 16, 200000); p++) if (b[p] === 105 && b[p + 1] === 115 && b[p + 2] === 112 && b[p + 3] === 101) { const w = v.getUint32(p + 8), h = v.getUint32(p + 12); if (w * h > out.w * out.h && w < 1e5 && h < 1e5) { out.w = w; out.h = h; } }
  return out;
}

/** Returns { label, size, parts: [{ name, size, note }], big: [{ name, size, note }], facts: [text], headline } */
export async function explain(bytes, { name = '', path, blob, password, size = bytes.length } = {}) {
  const s = sniff(bytes, name), end = (type, x) => { const parts = x.parts.filter((p) => p.size > size * 0.004).sort((a, b) => b.size - a.size), big = (x.big ?? []).filter((b) => b.size > size * 0.01); return { kind: s.kind, type, label: LABEL[type] ?? type, size, facts: [], ...x, parts, big, headline: x.headline ?? head(parts, size) }; };
  const head = (parts, total) => (parts.length ? `${share(parts[0].size, total)} of it is ${lower(parts[0].name)}.` : '');

  if (s.kind === 'pdf') {
    const open = await openPdf(bytes, { password, anyway: true }), w = weighPdf(open.bytes, open), pics = open.pics.map((p) => ({ size: p.s.raw.length, page: open.pages.length ? p.use?.pages[0] : 0, w: p.w, h: p.h, dpi: p.dpi, known: !!p.use })).sort((a, b) => b.size - a.size);
    const waste = pics.filter((p) => p.known && extra(p.dpi) >= 2), parts = w.groups.map((g) => ({ name: g.name, size: g.size, note: g.key === 'pictures' ? count(pics.length, 'picture') : g.key === 'fonts' ? count(w.fonts.length, 'font') : g.key === 'leftovers' ? (w.dead > g.size * 0.5 ? 'old versions still stored in the file' : 'app data and unused parts') : '' }));
    const top = parts.sort((a, b) => b.size - a.size)[0], heavy = waste.reduce((a, p) => a + p.size, 0);
    let headline = head(parts, size);
    if (top?.name === 'Pictures' && heavy > size * 0.3) headline = `${share(heavy, size)} of it is ${waste.length === 1 ? 'a picture' : `${waste.length} pictures`} with ${waste[0] && extra(waste[0].dpi) >= 4 ? 'far more detail than the page can show' : 'more detail than the page needs'}.`;
    return end('pdf', { parts, headline, facts: [count(w.pages, 'page')], big: [...pics.slice(0, 12).map((p) => ({ name: p.known ? `Picture on page ${p.page + 1}` : 'Picture', size: p.size, note: `${pixels(p.w, p.h)}${p.known && extra(p.dpi) >= 2 ? `, ${extra(p.dpi)} times more detail than it needs` : ''}` })), ...w.fonts.slice(0, 5).map((f) => ({ name: `Font ${f.name.replace(/^[A-Z]{6}\+/, '')}`, size: f.bytes, note: '' }))].sort((a, b) => b.size - a.size).slice(0, 10) });
  }
  if (s.kind === 'zip' || s.kind === 'old') {
    const o = openOffice(bytes), entries = [...o.zip.entries.values()].filter((e) => !e.name.endsWith('/'));
    if (!o.kind) {
      const by = new Map();
      for (const e of entries) { const k = /\.([a-z0-9]{1,6})$/i.exec(e.name)?.[1].toLowerCase() ?? 'other'; const g = by.get(k) ?? { name: k === 'other' ? 'Other files' : `${k.toUpperCase()} files`, size: 0, n: 0 }; g.size += e.csize; g.n++; by.set(k, g); }
      return end('zip', { parts: [...by.values()].map((g) => ({ name: g.name, size: g.size, note: count(g.n, 'file') })), facts: [count(entries.length, 'file')], big: entries.sort((a, b) => b.csize - a.csize).slice(0, 10).map((e) => ({ name: e.name, size: e.csize, note: '' })) });
    }
    const G = { pics: ['Pictures'], film: ['Video and sound'], fonts: ['Fonts'], files: ['Files inside the file'], data: ['Cells and formulas'], left: ['Leftovers'], rest: [o.kind === 'xlsx' ? 'Everything else' : 'Text and layout'] }, sum = {}, n = {}, big = [];
    for (const e of entries) {
      const k = !o.used.has(e.name) || /^docProps\/thumbnail/i.test(e.name) || /changesInfos\//.test(e.name) ? 'left' : /\.(mp4|mov|m4v|wmv|avi|mkv|mp3|wav|m4a|wma|aac)$/i.test(e.name) ? 'film' : /\.(png|jpe?g|jfif|gif|bmp|tiff?|emf|wmf|emz|wmz|svg|webp|wdp|heic)$/i.test(e.name) ? 'pics' : /\.(fntdata|odttf|ttf|otf)$/i.test(e.name) ? 'fonts' : /embeddings\/|\/ObjectReplacements|\.(bin|docx|xlsx|pptx|pdf)$/i.test(e.name) && !/printerSettings|vbaProject/i.test(e.name) ? 'files' : /xl\/(worksheets\/|sharedStrings|calcChain|pivot)/.test(e.name) ? 'data' : 'rest';
      sum[k] = (sum[k] ?? 0) + e.csize; n[k] = (n[k] ?? 0) + 1;
      if (k !== 'rest') big.push({ e, k });
    }
    big.sort((a, b) => b.e.csize - a.e.csize);
    let heavy = 0, heavyN = 0, most = 0;
    const list = big.slice(0, 60).map(({ e, k }) => {
      const place = o.where.get(e.name)?.[0], cap = (t) => t[0].toUpperCase() + t.slice(1);
      let note = '', what = { pics: 'Picture', film: 'Clip', fonts: 'Font', files: 'File', data: 'Sheet', left: 'Leftover' }[k];
      if (k === 'pics') { let d; try { d = o.zip.get(e.name); } catch { d = null; } const i = d && (jpegInfo(d) ?? pngInfo(d)), at = o.shown.get(e.name); if (i) { const more = at ? extra(Math.max(i.w / at.w, i.h / at.h)) : 0; note = `${pixels(i.w, i.h)}${more >= 2 ? `, ${more} times more detail than it needs` : ''}`; if (more >= 2) { heavy += e.csize; heavyN++; most = Math.max(most, more); } } }
      if (k === 'data') { const t = o.sheetName?.(e.name); what = /worksheets\/sheet/.test(e.name) && t ? cap(t) : /sharedStrings/.test(e.name) ? 'All the text in the cells' : /pivot/.test(e.name) ? 'Pivot table data' : 'Formula data'; return { name: what, size: e.csize, note }; }
      return { name: place ? `${what} on ${place}`.replace(/ on the (document|page)/, ' in the $1') : k === 'left' || k === 'files' ? e.name.slice(e.name.lastIndexOf('/') + 1) : what, size: e.csize, note };
    });
    const parts = Object.keys(sum).map((k) => ({ name: G[k][0], size: sum[k], note: k === 'pics' ? count(n[k], 'picture') : k === 'film' ? count(n[k], 'clip') : k === 'fonts' ? count(n[k], 'font') : k === 'files' ? count(n[k], 'file') : k === 'left' ? 'nothing in the file uses these' : '' }));
    const known = parts.reduce((a, p) => a + p.size, 0);
    if (size - known > size * 0.05) parts.push({ name: 'Packaging', size: size - known, note: '' });
    const top = [...parts].sort((a, b) => b.size - a.size)[0];
    return end(o.kind, { parts, facts: o.kind === 'pptx' ? [count(o.slides.length, 'slide')] : [], big: list.slice(0, 10), headline: top?.name === 'Pictures' && heavy > size * 0.3 ? `${share(heavy, size)} of it is ${heavyN === 1 ? 'a picture' : `${heavyN} pictures`} with ${most >= 4 ? 'far more detail than' : 'more detail than'} ${o.kind === 'pptx' ? 'the slide' : 'the page'} ${most >= 4 ? 'can show' : 'needs'}.` : undefined });
  }
  if (s.kind === 'image') {
    const i = upright(imageInfo(bytes), bytes), type = i.type, icc = Math.min(i.icc ?? 0, size), meta = Math.min((i.extra ?? 0) - icc, size - icc), mp = (i.w * i.h) / 1e6, bpp = i.w ? ((size - meta - icc) * 8) / (i.w * i.h) : 0;
    const headline = !i.w ? '' : type === 'bmp' ? 'BMP files are not packed at all.' : type === 'png' && bpp > 8 ? 'It is a photo saved as a PNG, which is made for screenshots.' : meta > size * 0.3 ? `${share(meta, size)} of it is hidden camera data, not picture.` : icc > size * 0.3 ? `${share(icc, size)} of it is a colour profile, not picture.` : mp > 8.4 ? `It is ${pixels(i.w, i.h)} pixels, more than a 4K screen can show.` : bpp > 4 && type === 'jpg' ? 'It was saved at a higher quality than eyes can tell.' : `It is ${pixels(i.w, i.h)} pixels.`;
    return end(type, { headline, facts: i.w ? [`${pixels(i.w, i.h)} pixels`] : [], parts: [{ name: 'Picture', size: size - meta - icc, note: '' }, { name: 'Hidden data', size: meta, note: 'camera details, previews, edit history' }, { name: 'Colour profile', size: icc, note: 'says how the colours should look' }] });
  }
  if (s.kind === 'gif') {
    const g = gifInfo(bytes), n = g.frames.length;
    return end('gif', { headline: n > 1 ? `GIF stores its ${n} frames as separate pictures, ${formatSize(Math.round(size / n))} each. As a video it would be a fraction of this.` : `It is ${pixels(g.w, g.h)} pixels.`, facts: [`${pixels(g.w, g.h)} pixels`, count(n, 'frame')], parts: [{ name: 'Frames', size, note: '' }] });
  }
  if ((s.kind === 'video' || s.kind === 'audio') && host.measure) {
    const m = await host.measure(bytes, { path, blob, type: s.type }), sound = m.audio ? Math.min(size, Math.round((m.audio.kbps * m.duration * 1000) / 8)) : 0, per = formatSize(Math.round(size / Math.max(1, m.duration)));
    if (!m.video) return end('audio', { headline: `Every second takes ${per}.`, facts: [clock(m.duration), m.audio.codec.replace(/^pcm.*/, 'not packed at all')], parts: [{ name: 'Sound', size, note: '' }] });
    return end('video', { headline: `Every second takes ${per}.`, facts: [clock(m.duration), `${pixels(m.video.w, m.video.h)}`, `${Math.round(m.video.fps)} frames a second`], parts: [{ name: 'Picture', size: size - sound, note: '' }, { name: 'Sound', size: sound, note: '' }] });
  }
  return end(s.kind === 'text' ? 'text' : 'other', { parts: [{ name: 'Contents', size, note: '' }], headline: s.kind === 'text' ? 'Plain text packs down very well.' : '' });
}
const lower = (t) => (/^[A-Z]{2}/.test(t) ? t : t[0].toLowerCase() + t.slice(1));
