import { openOffice, dirOf, readRels, relsPath } from './open.js';
import { decodeXml } from '../bytes.js';
import { attr, entries, setAttr } from '../xml.js';
import { Budget } from '../budget.js';
import { TOP } from '../raster/picture.js';
import { jpegInfo, stripJpeg, withIcc, iccOf } from '../raster/jpeg.js';
import { dressPng, pngExtras, pngFile, pngInfo } from '../raster/png.js';
import { spaceOf } from '../raster/icc.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const ext = (n) => /\.([a-z0-9]+)$/i.exec(n)?.[1].toLowerCase() ?? '';

/** Pictures inside the package that we know how to rewrite. */
export function picturesOf(o) {
  const list = [];
  for (const name of o.zip.names()) {
    if (!/\.(jpe?g|png)$/i.test(name) || !o.used.has(name) || /^docProps\//.test(name)) continue;
    let data;
    try { data = o.zip.get(name); } catch { continue; }
    const j = jpegInfo(data), p = j ? null : pngInfo(data);
    if (!j && !p) continue;
    const { w, h } = j ?? p, seen = o.shown.get(name), size = seen ?? { w: Math.min(6.5, w / 96), h: (Math.min(6.5, w / 96) * h) / w };
    const page = o.page ?? { w: 8.27, h: 11.69 };
    list.push({ name, w, h, data, type: j ? 'jpeg' : 'png', info: j ?? p, now: data.length, shown: seen, dpi: Math.max(w / size.w, h / size.h), page: Math.min(1, (size.w * size.h) / (page.w * page.h)), at: new Map(), where: o.where.get(name) ?? [], fixed: o.tiled.has(name), least: o.kind === 'epub' ? 1000 : 0, skip: (j && (j.odd || j.bits !== 8 || j.n === 4)) || p?.animated || w * h > 3e8 ? 'format' : null });
  }
  return list;
}

/** A signature belongs to one exact file. It cannot survive any change, and a broken one only makes people worry. */
const SIGNATURE = /^_xmlsignatures\/|^META-INF\/(documentsignatures|signatures)\.xml$/i;
export const signed = (o) => o.zip.names().some((n) => SIGNATURE.test(n) && n.endsWith('.xml'));

/** Remove what no reader needs: the file thumbnail, parts nothing points to, co-authoring change logs. */
function tidy(o) {
  const { zip } = o, gone = [], same = new Map();
  for (const n of zip.names()) same.set(n.toLowerCase(), (same.get(n.toLowerCase()) ?? 0) + 1);
  const drop = (n) => { gone.push([n, zip.entries.get(n)?.csize ?? 0]); zip.remove(n); };
  for (const n of zip.names()) {
    if (n.endsWith('/') || same.get(n.toLowerCase()) > 1) continue; // two names that differ only in case: leave both alone
    if (/^docProps\/thumbnail\./i.test(n) || /^Thumbnails\/thumbnail\.png$/.test(n) || SIGNATURE.test(n)) drop(n);
    else if (/^ppt\/changesInfos\//.test(n)) drop(n);
    else if (o.kind !== 'odf' && o.kind !== 'epub' && !o.used.has(n)) drop(n);
  }
  if (gone.length) unlink(o, new Set(gone.map(([n]) => n)));
  return gone;
}

const plain = (t = '') => { try { return decodeURIComponent(t); } catch { return t; } };
const TYPES = '[Content_Types].xml', partName = (m) => plain(attr(m, 'PartName')).replace(/^\//, '').toLowerCase();

function unlink(o, names) {
  const { zip } = o, lower = new Set([...names].map((n) => n.toLowerCase()));
  for (const n of zip.names().filter((x) => x.endsWith('.rels'))) {
    const src = decodeXml(zip.get(n)), base = n.replace(/_rels\/([^/]*)\.rels$/, '$1'), r = readRels(zip, base), hit = (x) => x?.part && lower.has(x.part.toLowerCase());
    if ([...r.values()].some(hit)) zip.set(n, entries(src, 'Relationship', (m) => (hit(r.get(attr(m, 'Id'))) ? '' : m)));
  }
  const ct = zip.get(TYPES), mf = zip.get('META-INF/manifest.xml');
  if (ct) zip.set(TYPES, entries(decodeXml(ct), 'Override', (m) => (lower.has(partName(m)) ? '' : m)));
  if (mf) zip.set('META-INF/manifest.xml', entries(decodeXml(mf), 'file-entry', (m) => (lower.has((attr(m, 'manifest:full-path') ?? '').toLowerCase()) ? '' : m)));
}

/** Every relationship that led to one part now leads to its neighbour in the same folder. */
function redirect(o, from, to) {
  for (const part of o.parents?.get(from) ?? []) {
    const n = o.zip.key(relsPath(part)), r = readRels(o.zip, part), name = to.slice(to.lastIndexOf('/') + 1);
    o.zip.set(n, entries(decodeXml(o.zip.get(n)), 'Relationship', (m) => {
      if (r.get(attr(m, 'Id'))?.part?.toLowerCase() !== from.toLowerCase()) return m;
      const t = attr(m, 'Target'), cut = t.lastIndexOf('/') + 1, old = t.slice(cut);
      return setAttr(m, 'Target', t.slice(0, cut) + (plain(old) === old ? name : encodeURI(name)));
    }));
  }
}

/** Give a part a new name and point everything at it. Only for Word, PowerPoint and Excel packages. */
function renamePart(o, from, to, type) {
  const { zip } = o;
  redirect(o, from, to);
  zip.rename(from, to);
  const e = ext(to), ct = decodeXml(zip.get(TYPES));
  let next = entries(ct, 'Override', (m) => (partName(m) === from.toLowerCase() ? '' : m)), known = false;
  entries(next, 'Default', (m) => { known ||= (attr(m, 'Extension') ?? '').toLowerCase() === e; return m; });
  if (!known) next = next.replace(/<((?:\w+:)?)Types(?:\s[^<>]*)?>/, (m, p) => `${m}<${p}Default Extension="${e}" ContentType="${type}"/>`); // twice the same kind would make Office call the file damaged
  if (next !== ct) zip.set(TYPES, next);
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Colour profile and the like, as far as they are worth their weight in a small picture. */
function extras(p) {
  const e = (p.extras ??= p.type === 'jpeg' ? { icc: iccOf(p.data) } : pngExtras(p.data, p.info));
  return e.icc && (e.icc.length > 6000 || spaceOf(e.icc) !== 'RGB') ? { ...e, icc: null } : e;
}

/** Identical pictures stored more than once become one. */
function mergeCopies(o, pics) {
  if (!o.parents) return 0;
  const seen = new Map();
  let saved = 0;
  for (const p of pics) {
    const key = `${p.data.length}:${p.w}x${p.h}:${ext(p.name)}`, twin = (seen.get(key) ?? []).find((q) => same(q.data, p.data));
    if (!twin) { seen.set(key, [...(seen.get(key) ?? []), p]); continue; }
    if (dirOf(twin.name) !== dirOf(p.name)) continue;
    redirect(o, p.name, twin.name);
    for (const part of o.parents.get(p.name) ?? []) if (!o.parents.get(twin.name)?.includes(part)) (o.parents.get(twin.name) ?? o.parents.set(twin.name, []).get(twin.name)).push(part);
    o.zip.remove(p.name); p.gone = true; saved += p.data.length;
    twin.dpi = Math.min(twin.dpi, p.dpi); twin.fixed ||= p.fixed; twin.page = Math.max(twin.page, p.page); twin.where = [...new Set([...twin.where, ...p.where])];
  }
  return saved;
}

export async function shrinkOffice(input, { max, top = TOP, onProgress = () => {} } = {}) {
  const o = openOffice(input);
  if (!o.kind) return null;
  onProgress({ step: 'open', done: 0, total: 1 });
  await tick();
  const gone = tidy(o);
  let pics = picturesOf(o);
  const merged = mergeCopies(o, pics), twins = pics.filter((p) => p.gone);
  if (twins.length) unlink(o, new Set(twins.map((p) => p.name)));
  pics = pics.filter((p) => !p.gone);
  for (const p of pics) if (p.type === 'jpeg') { const s = stripJpeg(p.data, { keepIcc: true, orientation: p.info.orientation }); if (s.length < p.data.length) { p.data = s; o.zip.set(p.name, s); } p.now = p.data.length; }
  let i = 0;
  for (const e of o.zip.entries.values()) if (!e.name.endsWith('/')) { o.zip.pack(e); if (++i % 20 === 0) { onProgress({ step: 'tidy', done: i, total: o.zip.entries.size }); await tick(); } }
  let bytes = o.zip.write();
  const result = (x) => ({ kind: o.kind, before: input.length, after: bytes.length, bytes, gone, merged, pics, office: o, ...x });
  if (max && bytes.length <= max) return result({ fits: true, level: 0 });

  const inZip = (p) => { const e = o.zip.entries.get(p.name); return e.done.body.length; };
  for (const p of pics) p.now = Math.min(p.now, inZip(p));
  const movable = pics.filter((p) => !p.skip && p.now > 1500), base = bytes.length - movable.reduce((a, p) => a + p.now, 0);
  const source = async (p) => {
    if (p.src) return p.src;
    const b = { id: `${o.tag ??= Math.random()}:${p.name}`, w: p.w, h: p.h, dpi: p.dpi, page: p.page, fixed: p.fixed, least: p.least, layers: false };
    if (p.type === 'jpeg') return (p.src = { ...b, n: p.info.n, jpeg: p.data, quality: p.info.quality });
    return (p.src = { ...b, png: p.data });
  };
  const budget = new Budget({ pics: movable, fixed: base, room: Math.floor((max ?? 1e15) * 0.998) - 200, top, source, onProgress });
  let s = max ? await budget.solve() : { level: 4, sum: await budget.total(4), fits: true, plain: true }; // no limit: stop before anyone could tell
  const original = new Map(movable.map((p) => [p, { name: p.name, data: p.data }]));
  const rename = o.kind !== 'odf' && o.kind !== 'epub';
  const apply = () => {
    for (const [p, level] of s.plain ? movable.map((p) => [p, 4]) : budget.share(s)) {
      const v = p.skip || !level ? null : p.at.get(level) ?? null, was = original.get(p);
      p.used = v ? level : 0; p.result = v;
      let name = was.name, data = was.data;
      if (v?.kind === 'jpeg') { data = withIcc(v.raw, v.n === 1 ? null : extras(p).icc, p.type === 'jpeg' ? p.info.orientation : 1); if (p.type === 'png') { if (!rename) { data = was.data; } else { name = was.name.replace(/\.[a-z0-9]+$/i, '.jpeg'); if (name !== p.name && o.zip.has(name)) name = was.name.replace(/\.[a-z0-9]+$/i, `-${movable.indexOf(p)}.jpeg`); } } } else if (v) { data = dressPng(pngFile(v), p.type === 'png' ? extras(p) : {}); if (p.type === 'jpeg') { if (!rename) data = was.data; else { name = was.name.replace(/\.[a-z0-9]+$/i, '.png'); if (name !== p.name && o.zip.has(name)) name = was.name.replace(/\.[a-z0-9]+$/i, `-${movable.indexOf(p)}.png`); } } }
      if (name !== p.name) { const old = p.name; renamePart(o, old, name, name.endsWith('png') ? 'image/png' : 'image/jpeg'); o.parents.set(name, o.parents.get(old) ?? []); p.name = name; }
      o.zip.set(p.name, data);
    }
    bytes = o.zip.write();
  };
  apply();
  for (let k = 0; max && s.fits && bytes.length > max && k < 6; k++) { s = { ...s, level: Math.min(top, s.level + 0.5) }; s.sum = await budget.total(s.level); apply(); }
  return result({ fits: !max || bytes.length <= max, level: s.level });
}
