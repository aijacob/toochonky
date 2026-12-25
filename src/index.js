// toochonky: make a file fit a size limit, and say honestly what that cost.
import { host } from './host.js';
import { Zip } from './zip.js';
import { extOf, labelOf, sniff } from './sniff.js';
import { formatSize, parseSize } from './size.js';
import { Refusal, openPdf, shrinkPdf } from './pdf/shrink.js';
import { openOffice } from './office/open.js';
import { shrinkOffice, signed } from './office/shrink.js';
import { pad, shrinkImage } from './image/shrink.js';
import { shrinkGif } from './image/gif.js';

export { explain } from './why.js';
export { formatSize, parseSize, sniff, openPdf, host };

const plural = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const swap = (name, ext) => (name ? name.replace(/\.[a-z0-9]{1,8}$/i, '') : 'file') + '.' + ext;
const refuse = (code, text) => { throw new Refusal(code, text); };

/** How the result compares, in words a person would use. */
export function verdict(r) {
  if (r.status === 'already') return 'It already fits. Nothing was changed.';
  if (r.kind === 'video') return r.rough ? 'Watchable, but clearly softer. A shorter clip would look better.' : r.softer ? 'A little softer than the original.' : 'Looks close to the original.';
  if (r.kind === 'audio') return r.rough ? 'Fine for speech, thin for music.' : 'Sounds close to the original.';
  if (!r.level) return 'Looks exactly the same.';
  const l = r.like ?? 1;
  if (r.kind === 'gif') return r.level <= 3 ? 'Looks nearly the same.' : r.level <= 8 ? 'Smaller on screen, still smooth.' : 'Small and simple. A video would look better.';
  if (r.kind === 'image') return l >= 0.985 ? (r.resized ? 'Looks the same unless you zoom in.' : 'You will not see a difference.') : l >= 0.96 ? 'A touch softer than the original.' : l >= 0.9 ? 'Visibly softer than the original.' : 'Rough. This is as good as it gets at this size.';
  if (l >= 0.98 && r.level <= 6) return 'You will not see a difference.';
  if (r.scanned) return l >= 0.965 && r.level <= 10 ? 'Looks the same until you zoom in.' : 'Softer than the original. Check the small print before you send it.'; // here the text is part of the picture
  return l >= 0.965 && r.level <= 10 ? 'Looks the same until you zoom in.' : l >= 0.93 ? 'Pictures are visibly softer. Text is untouched.' : 'Pictures are rough at this size. Text is untouched.';
}

/**
 * Shrink one file.
 * opts: name, max, min (bytes), to ('jpg' | 'png' | 'webp'), keep (never change the file type),
 *       anyway (go ahead with a PDF that is signed, or whose author has blocked changes), password, onProgress
 * Returns { status: 'done' | 'already' | 'closest', bytes, name, kind, type, before, after, notes: [text], like, level, ... }
 */
export async function shrink(bytes, opts = {}) {
  try {
    const r = await work(bytes, opts);
    // Never hand back something bigger than what came in
    if (r.after >= r.before && r.status !== 'already' && !opts.to && !(opts.min > r.before)) return { ...r, status: !opts.max ? 'already' : 'closest', bytes, name: opts.name ?? '', type: sniff(bytes, opts.name).type, after: r.before, like: 1, level: 0, notes: ['There is nothing left in this file that could be taken out.'], untouched: true };
    return r;
  } catch (e) {
    if (e.code && !(e instanceof RangeError)) throw e;
    if (/allocation|memory|Array buffer/i.test(e.message)) refuse('too-big', 'This file needs more memory than there is here. Try the command line version.');
    throw e;
  }
}

async function work(bytes, opts) {
  // Clips are read straight from disk. For those, `bytes` is only the start of the file and `size` its real length.
  const { name = '', max, min = 0, onProgress = () => {}, size = bytes.length } = opts, s = sniff(bytes, name), clip = s.kind === 'video' || s.kind === 'audio';
  if (!size) refuse('empty', 'This file is empty.');
  const fits = max && size <= max && !opts.to;
  if (fits && (size >= min || clip)) return { status: 'already', kind: s.kind, type: s.type, bytes, name, before: size, after: size, notes: [], like: 1, level: 0 };
  if (fits) { const p = pad(bytes, s.type, min); return { status: p.length >= min ? 'done' : 'closest', kind: s.kind, type: s.type, bytes: p, name, before: bytes.length, after: p.length, notes: [p.length >= min ? `It was under the smallest size allowed, so it was padded up to ${formatSize(min)}. The picture itself is unchanged.` : 'It is under the smallest size allowed, and this kind of file cannot be padded.'], like: 1, level: 0 }; }
  const end = (r, extra = {}) => ({ status: !max || r.fits ? 'done' : 'closest', kind: r.kind, type: r.type ?? r.kind, bytes: r.bytes, name, before: size, after: r.bytes.length, like: r.like ?? 1, level: r.level ?? 0, notes: [], raw: r, ...extra });

  if (s.kind === 'pdf') return end(...(await pdf(bytes, opts)));
  if (s.kind === 'old') openOffice(bytes); // explains what to do and stops
  if (s.kind === 'zip') {
    let o;
    try { o = openOffice(bytes); } catch (e) { throw e.code ? new Refusal(e.code, e.message) : new Refusal('damaged', e.message); }
    if (o.kind) return end(...(await office(bytes, opts, o)));
    // Apps, plugins and 3D models are zips too, but signed or laid out in a way that repacking would break
    if (!['', 'zip', 'cbz'].includes(extOf(name))) refuse('unsupported', `I do not know how to shrink .${extOf(name)} files safely. Repacking one could break it.`);
    return zip(bytes, opts, o.zip);
  }
  if (s.kind === 'image') {
    const r = await shrinkImage(bytes, { ...opts, foreign: host.picture }), notes = [];
    if (r.notes.includes('png-to-jpg')) notes.push('Saved as a JPG. As a PNG it would have lost far more detail.');
    if (r.notes.includes('print')) notes.push('Its colours were made for print (CMYK). They are now made for screens (RGB), which is what websites expect.');
    if (r.notes.includes('flattened')) notes.push('The see-through background is now white, because a JPG cannot be see-through.');
    if (s.type !== 'jpg' && r.type === 'jpg' && !r.notes.includes('png-to-jpg')) notes.push('Saved as a JPG, which opens everywhere.');
    if (r.w !== r.was.w) notes.push(`${r.was.w} × ${r.was.h} is now ${r.w} × ${r.h} pixels.`);
    if (r.extra > 3000 && !notes.some((n) => /camera/.test(n)) && r.bytes !== bytes) notes.push('Camera details, such as where a photo was taken, are not in the new file.');
    return end({ ...r, fits: r.fits && !r.short }, { type: r.type, name: r.type === s.type || (r.type === 'jpg' && extOf(name) === 'jpeg') ? name : swap(name, r.type), notes, resized: r.w !== r.was.w });
  }
  if (s.kind === 'gif') {
    const r = await shrinkGif(bytes, opts), notes = [];
    if (r.w !== r.was.w) notes.push(`${r.was.w} × ${r.was.h} is now ${r.w} × ${r.h} pixels.`);
    if (r.frames < r.was.frames) notes.push(`${plural(r.was.frames, 'frame')} became ${r.frames}. It plays at the same speed.`);
    return end(r, { notes });
  }
  if (clip) {
    if (!host.media) refuse('unsupported', 'Video and sound are not available here.');
    const r = await host.media(bytes, { ...opts, type: s.type, kind: s.kind });
    if (!r.bytes) refuse('too-long', `This clip is too long for ${formatSize(max)}. Trim it, or pick a bigger limit.`);
    const notes = [], p = r.plan, v = r.info.video;
    if (v && (p.w !== v.w || p.h !== v.h)) notes.push(`${v.w} × ${v.h} is now ${p.w} × ${p.h} pixels.`);
    if (v && v.fps - p.fps > 3) notes.push(`${Math.round(v.fps)} frames a second became ${Math.round(p.fps)}.`);
    if (r.type !== s.type && !(r.type === 'mp4' && s.type === 'mov' && opts.keep)) notes.push(`Saved as ${r.type.toUpperCase()}.`);
    if (r.bytes.length >= size && !max) return { status: 'already', kind: s.kind, type: s.type, bytes, name, before: size, after: size, notes: [], like: 1, level: 0 };
    return end(r, { type: r.type, name: extOf(name) === r.type ? name : swap(name, r.type), notes, rough: p.rough, softer: v ? p.w < v.w : false });
  }
  // Nothing to squeeze inside, but a zip may be all it takes
  const z = new Zip();
  z.set(name || 'file', bytes);
  const packed = z.write();
  if (packed.length > bytes.length * 0.97) refuse('unsupported', `I do not know how to shrink ${extOf(name) ? `.${extOf(name)}` : 'this kind of'} files, and zipping does not help either.`);
  return end({ kind: 'zip', bytes: packed, fits: !max || packed.length <= max }, { type: 'zip', name: swap(name, 'zip'), notes: [`Packed into a zip. ${s.kind === 'text' ? 'Plain text packs very well.' : 'The file inside is unchanged.'}`] });
}

async function pdf(bytes, opts) {
  const r = await shrinkPdf(bytes, { ...opts, guard: !opts.anyway }), notes = [], c = r.check ?? {};
  const fonts = r.fonts.reduce((a, f) => a + f.before - f.after, 0), left = r.freed.app + r.freed.thumbs + r.freed.notes, layered = r.pics.filter((p) => p.usedKind === 'layers').length;
  if (layered) notes.push(`${plural(layered, 'scanned page')} split into sharp writing and soft paper, so the text stays crisp.`);
  if (fonts > 20000) notes.push(`Fonts cut down to the letters in use, which saved ${formatSize(fonts)}.`);
  if (left > 20000) notes.push(`${formatSize(left)} of leftovers from other programs removed.`);
  if (r.unlocked) notes.push(opts.password ? 'The new file has no password, so be careful who gets it.' : 'The block on changes is gone from the new file.');
  if (r.signed) notes.push('The digital signature in this PDF no longer counts, because the file has changed. Keep the original.');
  if (c.chars && !c.lost) notes.push(c.looked < c.pages ? `All the text on the ${c.looked} pages checked can still be selected and searched.` : 'All the text can still be selected and searched.');
  if (c.bad?.size) notes.push(`Please look at page ${[...c.bad].slice(0, 5).map((x) => x + 1).join(', ')} before you send it. It came out different from the original.`);
  if (c.failed) notes.push('Its pages could not be compared with the original here, so look through it before you send it.');
  const moved = r.pics.some((p) => p.used), scanned = layered > 0 || (!c.chars && r.pics.filter((p) => p.used && p.page > 0.7).length > 0);
  return [{ ...r, kind: 'pdf', like: moved ? c.worst ?? 1 : Math.max(0.999, c.worst ?? 1), level: moved ? r.level : 0 }, { notes, type: 'pdf', scanned }];
}

async function office(bytes, opts, o) {
  const sealed = signed(o);
  if (sealed && !opts.anyway) refuse('signed', 'This file has a digital signature. Making it smaller would break the signature.');
  const r = await shrinkOffice(bytes, opts), notes = sealed ? ['The digital signature is gone from the new file, because the file has changed. Keep the original.'] : [], left = r.gone.reduce((a, [, n]) => a + n, 0), used = r.pics.filter((p) => p.used);
  const like = used.length ? used.reduce((a, p) => a + (p.result.like ?? 0.99 - Math.max(0, p.used - 4) * 0.006) * p.page, 0) / (used.reduce((a, p) => a + p.page, 0) || 1) : 1;
  if (used.length) notes.push(`${plural(used.length, 'picture')} resized to match how large ${used.length === 1 ? 'it is' : 'they are'} shown.`);
  if (r.merged > 20000) notes.push(`Copies of the same picture are now stored once, which saved ${formatSize(r.merged)}.`);
  if (left > 20000) notes.push(`${formatSize(left)} of unused leftovers removed.`);
  const media = [...r.office.zip.entries.values()].filter((e) => /\/media\/.*\.(mp4|mov|m4v|wmv|avi|mp3|wav|m4a)$/i.test(e.name)).reduce((a, e) => a + (e.done?.body.length ?? 0), 0);
  if (!r.fits && media > bytes.length * 0.2) notes.push(`${formatSize(media)} of it is video or sound inside the file, which stays as it is. Shrink the clip on its own and insert it again.`);
  const fonts = [...r.office.zip.entries.values()].filter((e) => /\.(fntdata|odttf|ttf|otf)$/i.test(e.name)).reduce((a, e) => a + (e.done?.body.length ?? 0), 0);
  if (!r.fits && fonts > r.after * 0.2) notes.push(`${formatSize(fonts)} of it is fonts packed into the file. To leave them out, open it and untick "Embed fonts in the file" in the Save options.`);
  const inner = [...r.office.zip.entries.values()].filter((e) => /\/embeddings\//.test(e.name)).reduce((a, e) => a + (e.done?.body.length ?? 0), 0);
  if (!r.fits && inner > r.after * 0.2) notes.push(`${formatSize(inner)} of it is other files placed inside this one, such as the workbook behind a chart. Those stay as they are.`);
  notes.push('Everything in it can still be edited.');
  return [{ ...r, like }, { notes, type: extOf(opts.name) || (o.kind === 'odf' ? 'odt' : o.kind) }];
}

/** Everything inside gets smaller, and the names stay the same. */
async function zip(bytes, opts, z) {
  const { max, onProgress = () => {} } = opts, names = z.names().filter((n) => !n.endsWith('/'));
  if ([...z.entries.values()].some((e) => e.locked)) refuse('locked', 'This zip is locked with a password.');
  z.folders = true; // empty ones too
  for (const n of names) z.pack(z.entries.get(n));
  let out = z.write(), changed = 0, like = 1, level = 0;
  const result = (fits) => ({ status: !max || fits ? 'done' : 'closest', kind: 'zip', type: 'zip', bytes: out, name: opts.name, before: bytes.length, after: out.length, like, level, notes: [changed ? `${plural(changed, 'file')} inside made smaller. Names and folders are the same.` : 'Packed more tightly. The files inside are unchanged.'] });
  if (max && out.length <= max) return result(true);
  const files = names.filter((n) => z.opens(n)).map((n) => ({ name: n, bytes: z.get(n) })), inner = max ? max - (out.length - files.reduce((a, f) => a + z.entries.get(f.name).done.body.length, 0)) - 400 : undefined;
  const all = await shrinkAll(files, { total: inner, keep: true, onProgress, weigh: (f) => z.entries.get(f.name).done.body.length });
  for (const f of all.files) if (f.result && f.result.type !== 'zip' && f.result.bytes.length < z.entries.get(f.name).done.body.length) { z.set(f.name, f.result.bytes); changed++; like = Math.min(like, f.result.like); level = Math.max(level, f.result.level); }
  out = z.write();
  return result(!max || out.length <= max);
}

/**
 * Several files under one total. Each gets a share of the room in line with its size; whatever a file
 * does not need goes back into the pot for the rest.
 * files: [{ name, bytes, opts }]. Returns { files: [{ name, bytes, result | error }], before, after, fits }.
 */
export async function shrinkAll(files, { total, onProgress = () => {}, weigh = (f) => f.size ?? f.bytes.length, ...opts } = {}) {
  const list = files.map((f) => ({ ...f, full: f.size, size: weigh(f), result: null, error: null })), sum = () => list.reduce((a, f) => a + Math.min(f.size, f.result?.after ?? f.size), 0), before = list.reduce((a, f) => a + f.size, 0);
  const attempt = async (f, max, i) => { try { f.result = await shrink(f.bytes, { ...opts, ...f.opts, name: f.name, path: f.path, blob: f.blob, size: f.full, max, onProgress: (p) => onProgress({ ...p, file: i, name: f.name }) }); f.error = null; } catch (e) { f.error = e; } };
  if (!total) { for (const [i, f] of list.entries()) await attempt(f, undefined, i); return { files: list, before, after: sum(), fits: true }; }
  if (before <= total) return { files: list, before, after: before, fits: true };
  // Small files keep all their bytes as long as the big ones can carry the load
  let open = [...list].sort((a, b) => a.size - b.size), room = total;
  for (const f of [...open]) { if (f.size <= (room / open.length) * 0.5 && open.length > 1) { room -= f.size; open = open.filter((x) => x !== f); } else break; }
  for (let round = 0; round < 3 && open.length; round++) {
    const weight = open.reduce((a, f) => a + f.size, 0), next = [];
    let spent = 0;
    for (const f of open) {
      const share = Math.floor((room * f.size) / weight);
      await attempt(f, share, list.indexOf(f));
      const got = Math.min(f.size, f.result?.after ?? f.size);
      if (f.error || f.result.status === 'closest' || got < share * 0.8) spent += got; else next.push(f);
    }
    const now = sum(), done = open.filter((f) => !next.includes(f));
    if (now <= total && (now > total * 0.9 || !done.length || !next.length)) break;
    if (!done.length) break;
    room -= spent; open = next;
    if (room <= 0) break;
  }
  return { files: list, before, after: sum(), fits: sum() <= total };
}

export { labelOf, plural };
