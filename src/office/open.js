// Reads a Word, PowerPoint, Excel, OpenDocument or EPUB file far enough to know which picture is shown where, and how large.
import { Zip } from '../zip.js';
import { decodeXml, latin1 } from '../bytes.js';
import { attr, local, parseXml } from '../xml.js';

const EMU = 914400;
export const dirOf = (p) => p.slice(0, p.lastIndexOf('/') + 1);
export const resolvePath = (base, target) => {
  if (/^[a-z]+:/i.test(target)) return null;
  const parts = (target.startsWith('/') ? target.slice(1) : dirOf(base) + target).split('/'), out = [];
  for (const x of parts) { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x); }
  try { return decodeURIComponent(out.join('/')); } catch { return out.join('/'); }
};
export const relsPath = (part) => `${dirOf(part)}_rels/${part.slice(part.lastIndexOf('/') + 1)}.rels`;

export function readRels(zip, part) {
  const raw = zip.get(relsPath(part)), map = new Map();
  if (raw) for (const m of decodeXml(raw).matchAll(/<(?:\w+:)?Relationship\s([^>]*?)\/?>/g)) {
    const id = attr(m[1], 'Id'), target = attr(m[1], 'Target'), type = attr(m[1], 'Type') ?? '';
    if (id && target && attr(m[1], 'TargetMode') !== 'External') map.set(id, { part: resolvePath(part, target), type: type.slice(type.lastIndexOf('/') + 1) });
  }
  return map;
}

export function openOffice(bytes) {
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    const locked = /E\0n\0c\0r\0y\0p\0t\0e\0d\0P\0a\0c\0k\0a\0g\0e/.test(latin1(bytes, 0, Math.min(bytes.length, 200000))) || /E\0n\0c\0r\0y\0p\0t\0e\0d\0P\0a\0c\0k\0a\0g\0e/.test(latin1(bytes, Math.max(0, bytes.length - 200000)));
    throw Object.assign(new Error(locked ? 'This file is locked with a password. Save a copy without the password first.' : 'This is an old Office format (.doc, .xls or .ppt). Open it and save it as .docx, .xlsx or .pptx, then try again.'), { code: locked ? 'locked' : 'old' });
  }
  const zip = Zip.read(bytes), names = zip.names(), has = (n) => zip.has(n);
  if ([...zip.entries.values()].some((e) => e.locked)) throw Object.assign(new Error('This file is locked with a password.'), { code: 'locked' });
  const kind = has('ppt/presentation.xml') ? 'pptx' : has('word/document.xml') || names.some((n) => /^word\/document\d*\.xml$/.test(n)) ? 'docx' : has('xl/workbook.xml') || has('xl/workbook.bin') ? 'xlsx' : has('mimetype') ? (/epub/.test(latin1(zip.get('mimetype') ?? new Uint8Array(0))) ? 'epub' : /opendocument/.test(latin1(zip.get('mimetype'))) ? 'odf' : null) : null;
  if (!kind) return { zip, kind: null };
  const shown = new Map(), where = new Map(), parents = new Map(), tiled = new Set(), used = new Set(['[Content_Types].xml', '_rels/.rels']);
  const show = (part, w, h, place) => { // sizes in inches
    if (!part) return;
    const key = zip.key(part) ?? part;
    if (w > 0 && h > 0) { const o = shown.get(key); if (!o || w * h > o.w * o.h) shown.set(key, { w, h }); }
    if (place) { if (!where.has(key)) where.set(key, []); const l = where.get(key); if (!l.includes(place)) l.push(place); }
  };

  if (kind === 'odf' || kind === 'epub') {
    for (const n of names) used.add(n);
    if (kind === 'odf' && has('content.xml')) for (const f of ['content.xml', 'styles.xml']) {
      const raw = zip.get(f);
      if (!raw) continue;
      const len = (s) => { const m = /^([\d.]+)(cm|mm|in|pt|px)?/.exec(s ?? ''); return m ? parseFloat(m[1]) / { cm: 2.54, mm: 25.4, in: 1, pt: 72, px: 96 }[m[2] ?? 'cm'] : 0; };
      for (const m of decodeXml(raw).matchAll(/<draw:frame\s([^>]*)>\s*(?:<[^>]*>\s*)?<draw:image\s([^>]*)>/g)) show(attr(m[2], 'xlink:href')?.replace(/^\.\//, ''), len(attr(m[1], 'svg:width')), len(attr(m[1], 'svg:height')));
    }
    return { zip, kind, shown, where, used, tiled, rels: new Map(), slides: [] };
  }

  // Everything reachable from the package root. What is left over is dead weight.
  const rels = new Map(), queue = [...readRels(zip, '').values()].map((r) => r.part);
  while (queue.length) {
    const part = zip.key(queue.pop() ?? '');
    if (part === undefined || used.has(part)) continue;
    used.add(part);
    const r = readRels(zip, part);
    if (!r.size) continue;
    used.add(zip.key(relsPath(part)));
    rels.set(part, r);
    for (const { part: p } of r.values()) { const k = zip.key(p ?? ''); if (k === undefined) continue; if (!parents.has(k)) parents.set(k, []); parents.get(k).push(part); queue.push(k); }
  }

  const slides = [];
  let page = { w: 13.333, h: 7.5 };
  if (kind === 'pptx') {
    const src = decodeXml(zip.get('ppt/presentation.xml')), r = rels.get(zip.key('ppt/presentation.xml')) ?? new Map(), size = /<p:sldSz\s([^>]*)>/.exec(src);
    if (size) page = { w: attr(size[1], 'cx') / EMU, h: attr(size[1], 'cy') / EMU };
    for (const m of src.matchAll(/<p:sldId\s([^>]*)>/g)) { const t = r.get(attr(m[1], 'r:id')); if (t) slides.push(zip.key(t.part)); }
  }
  const label = (part) => {
    const i = slides.indexOf(part);
    if (i >= 0) return `slide ${i + 1}`;
    if (/slideLayouts\//.test(part)) return 'a slide layout';
    if (/slideMasters\//.test(part)) return 'the slide master';
    if (/notes/i.test(part)) return 'speaker notes';
    if (/header/.test(part)) return 'the page header';
    if (/footer/.test(part)) return 'the page footer';
    if (/drawings\//.test(part)) { const s = (parents.get(part) ?? []).find((p) => /worksheets\//.test(p)); return s ? sheetName(s) : 'a sheet'; }
    return kind === 'docx' ? 'the document' : '';
  };
  let sheets = null;
  const sheetName = (part) => {
    if (!sheets) { sheets = new Map(); const wb = zip.get('xl/workbook.xml'), r = rels.get(zip.key('xl/workbook.xml') ?? '') ?? new Map(); if (wb) for (const m of decodeXml(wb).matchAll(/<(?:\w+:)?sheet\s([^>]*)>/g)) { const t = r.get(attr(m[1], 'r:id')); if (t) sheets.set(zip.key(t.part), attr(m[1], 'name')); } }
    return sheets.has(part) ? `sheet "${sheets.get(part)}"` : 'a sheet';
  };

  for (const [part, r] of rels) {
    if (!/\.xml$/i.test(part) || ![...r.values()].some((x) => x.type === 'image' || x.type === 'video' || x.type === 'media' || x.type === 'audio' || x.type === 'hdphoto')) continue;
    const raw = zip.get(part);
    if (!raw || raw.length > 6e7) continue;
    const place = label(part), tree = parseXml(decodeXml(raw));
    const at = (id) => r.get(id)?.part;
    const crop = (blip) => { const f = blip.parent?.children.find((c) => local(c) === 'srcRect'); if (!f) return [1, 1]; const n = (k) => (parseInt(attr(f, k) ?? '0', 10) || 0) / 100000; return [Math.max(0.02, 1 - n('l') - n('r')), Math.max(0.02, 1 - n('t') - n('b'))]; };
    const visit = (node, sx, sy, size) => {
      if (node.text !== undefined) return;
      const name = local(node);
      if (name === 'grpSp' || name === 'wgp') {
        const x = find(node, ['grpSpPr', 'xfrm']);
        const e = x?.children.find((c) => local(c) === 'ext'), c = x?.children.find((q) => local(q) === 'chExt');
        if (e && c) { sx *= (+attr(e, 'cx') || 1) / (+attr(c, 'cx') || +attr(e, 'cx') || 1); sy *= (+attr(e, 'cy') || 1) / (+attr(c, 'cy') || +attr(e, 'cy') || 1); }
      } else if (name === 'pic' || name === 'sp' || name === 'wsp' || name === 'cxnSp') {
        const e = find(node, ['spPr', 'xfrm', 'ext']);
        if (e) size = { w: ((+attr(e, 'cx') || 0) * sx) / EMU, h: ((+attr(e, 'cy') || 0) * sy) / EMU };
      } else if (name === 'inline' || name === 'anchor') { const e = node.children.find((c) => local(c) === 'extent'); if (e) size = { w: attr(e, 'cx') / EMU, h: attr(e, 'cy') / EMU }; } else if (name === 'bg') size = page;
      else if (name === 'shape' || name === 'rect') { const st = attr(node, 'style') ?? '', d = (k) => { const m = new RegExp(`(?:^|;)\\s*${k}:\\s*([\\d.]+)(pt|in|px|cm|mm)?`).exec(st); return m ? parseFloat(m[1]) / { pt: 72, in: 1, px: 96, cm: 2.54, mm: 25.4 }[m[2] ?? 'px'] : 0; }; if (d('width')) size = { w: d('width'), h: d('height') }; } else if (name === 'blip') { const [cx, cy] = crop(node), tile = node.parent?.children.some((c) => c.name && local(c) === 'tile'); for (const k of ['r:embed', 'r:link']) { const p = at(attr(node, k)); if (p && tile) tiled.add(zip.key(p) ?? p); if (p) show(p, (size?.w ?? 0) / cx, (size?.h ?? 0) / cy, place); } } else if (name === 'svgBlip' || name === 'imgLayer') { const p = at(attr(node, 'r:embed')); if (p) show(p, size?.w, size?.h, place); } else if (name === 'fill' || name === 'background' || name === 'picture') { const p = at(attr(node, 'r:id') ?? attr(node, 'o:relid')); if (p) tiled.add(zip.key(p) ?? p); } else if (name === 'imagedata') { const p = at(attr(node, 'r:id') ?? attr(node, 'o:relid')); if (p) show(p, size?.w, size?.h, place); }
      for (const c of node.children) visit(c, sx, sy, size);
    };
    visit(tree, 1, 1, null);
    for (const x of r.values()) if (['image', 'video', 'media', 'audio', 'hdphoto'].includes(x.type)) show(x.part, 0, 0, place);
  }
  return { zip, kind, shown, where, used, rels, parents, tiled, slides, page, label, sheetName };
}

const find = (node, path) => { let n = node; for (const p of path) { n = n?.children?.find((c) => c.name && local(c) === p); if (!n) return null; } return n; };
