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

/** Distance between two lines of a grid where most gaps are `usual` wide, and the `odd` ones ({ a, b, size }) are not. */
function ruler(usual, odd) {
  const sum = [0];
  odd.sort((x, y) => x.a - y.a); for (const o of odd) sum.push(sum.at(-1) + (o.b - o.a) * (o.size - usual));
  const at = (n) => { let lo = 0, hi = odd.length; while (lo < hi) { const m = (lo + hi) >> 1; if (odd[m].b <= n) lo = m + 1; else hi = m; } const o = odd[lo]; return n * usual + sum[lo] + (o && o.a < n ? (n - o.a) * (o.size - usual) : 0); };
  return (a, b) => at(b) - at(a);
}

export function readRels(zip, part) {
  const raw = zip.get(relsPath(part)), map = new Map();
  if (raw) for (const m of decodeXml(raw).matchAll(/<(?:\w+:)?Relationship\s((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/g)) {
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
  const shown = new Map(), where = new Map(), parents = new Map(), tiled = new Set(), used = new Set(['[Content_Types].xml', '_rels/.rels'].map((n) => zip.key(n)).filter(Boolean));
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
      // Cropping is stored in centimetres of the picture's own size, and patterns repeat at that size. Both would shift with fewer pixels
      const text = decodeXml(raw), href = (t) => attr(t, 'xlink:href')?.replace(/^\.\//, ''), cropped = new Set([...text.matchAll(/<style:style\s([^<>]*)>(?:(?!<\/?style:style\b)[\s\S])*?fo:clip="rect\(([^)]*)\)"/g)].filter((m) => /[1-9]/.test(m[2].replace(/[a-z]+/g, ''))).map((m) => attr(m[1], 'style:name')));
      for (const m of text.matchAll(/<(?:draw:fill-image|style:background-image)\s([^<>]*)>/g)) if (href(m[1])) tiled.add(zip.key(href(m[1])) ?? href(m[1]));
      for (const m of text.matchAll(/<draw:frame\s([^<>]*)>\s*(?:<[^<>]*>\s*)?<draw:image\s([^<>]*)>/g)) if (href(m[2]) && [attr(m[1], 'draw:style-name'), attr(m[1], 'presentation:style-name')].some((n) => cropped.has(n))) tiled.add(zip.key(href(m[2])) ?? href(m[2]));
      const len = (s) => { const m = /^([\d.]+)(cm|mm|in|pt|px)?/.exec(s ?? ''); return m ? parseFloat(m[1]) / { cm: 2.54, mm: 25.4, in: 1, pt: 72, px: 96 }[m[2] ?? 'cm'] : 0; };
      for (const m of text.matchAll(/<draw:frame\s([^<>]*)>\s*(?:<[^<>]*>\s*)?<draw:image\s([^<>]*)>/g)) show(href(m[2]), len(attr(m[1], 'svg:width')), len(attr(m[1], 'svg:height')));
    }
    return { zip, kind, shown, where, used, tiled, rels: new Map(), slides: [] };
  }

  // Everything reachable from the package root. What is left over is dead weight.
  const rels = new Map(), roots = [...readRels(zip, '').values()], queue = roots.map((r) => r.part);
  // Without a way in, everything would count as dead weight
  if (!roots.some((r) => r.type === 'officeDocument' && r.part && zip.has(r.part))) throw Object.assign(new Error('This file is damaged: its table of contents cannot be read.'), { code: 'damaged' });
  while (queue.length) {
    const part = zip.key(queue.pop() ?? '');
    if (part === undefined || used.has(part)) continue;
    used.add(part);
    const list = zip.key(relsPath(part)), r = readRels(zip, part);
    if (list !== undefined) used.add(list); // also when all it holds are links to the web
    if (!r.size) continue;
    rels.set(part, r);
    for (const { part: p } of r.values()) { const k = zip.key(p ?? ''); if (k === undefined) continue; if (!parents.has(k)) parents.set(k, []); parents.get(k).push(part); queue.push(k); }
  }

  const slides = [];
  let page = { w: 13.333, h: 7.5 };
  if (kind === 'pptx') {
    const src = decodeXml(zip.get('ppt/presentation.xml')), r = rels.get(zip.key('ppt/presentation.xml')) ?? new Map(), size = /<p:sldSz\s([^<>]*)>/.exec(src);
    if (size) page = { w: attr(size[1], 'cx') / EMU, h: attr(size[1], 'cy') / EMU };
    for (const m of src.matchAll(/<p:sldId\s([^<>]*)>/g)) { const t = r.get(attr(m[1], 'r:id')); if (t) slides.push(zip.key(t.part)); }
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
    if (!sheets) { sheets = new Map(); const wb = zip.get('xl/workbook.xml'), r = rels.get(zip.key('xl/workbook.xml') ?? '') ?? new Map(); if (wb) for (const m of decodeXml(wb).matchAll(/<(?:\w+:)?sheet\s([^<>]*)>/g)) { const t = r.get(attr(m[1], 'r:id')); if (t) sheets.set(zip.key(t.part), attr(m[1], 'name')); } }
    return sheets.has(part) ? `sheet "${sheets.get(part)}"` : 'a sheet';
  };

  // Excel pins a picture to cells, and Word puts a frame around it. Those decide how large it is shown.
  // The size written in the picture itself can be years out of date, so it only counts when it is the larger one.
  const grids = new Map(), num = (s, k) => parseFloat(attr(s, k) ?? '') || 0;
  const grid = (sheet) => {
    if (!grids.has(sheet)) {
      const raw = zip.get(sheet), src = raw && raw.length < 3e7 ? decodeXml(raw) : '', f = /<(?:\w+:)?sheetFormatPr\s([^<>]*)>/.exec(src)?.[1] ?? '', off = (s) => /^(1|true)$/.test(attr(s, 'hidden') ?? '');
      const wide = (chars) => Math.trunc(((256 * chars + 18) / 256) * 7) / 96, col = num(f, 'defaultColWidth') ? wide(num(f, 'defaultColWidth')) : (Math.ceil(((num(f, 'baseColWidth') || 8) * 7 + 5) / 8) * 8) / 96, row = (num(f, 'defaultRowHeight') || 15) / 72;
      grids.set(sheet, {
        x: ruler(col, [...src.matchAll(/<(?:\w+:)?col\s([^<>]*)>/g)].map(([, c]) => ({ a: num(c, 'min') - 1, b: num(c, 'max'), size: off(c) ? 0 : attr(c, 'width') ? wide(num(c, 'width')) : col }))),
        y: ruler(row, [...src.matchAll(/<(?:\w+:)?row\s([^<>]*\s?(?:ht|hidden)="[^<>]*)>/g)].filter(([, c]) => num(c, 'r')).map(([, c]) => ({ a: num(c, 'r') - 1, b: num(c, 'r'), size: off(c) ? 0 : attr(c, 'ht') ? num(c, 'ht') / 72 : row }))),
      });
    }
    return grids.get(sheet);
  };
  const pinned = (node, drawing) => {
    const e = find(node, ['ext']), a = find(node, ['from']), b = find(node, ['to']), sheet = (parents.get(drawing) ?? []).find((p) => /worksheets\//.test(p));
    if (e) return { w: num(e, 'cx') / EMU, h: num(e, 'cy') / EMU };
    if (!a || !b || !sheet) return null;
    const n = (x, k) => parseInt(find(x, [k])?.children[0]?.text ?? '', 10) || 0, g = grid(sheet);
    return { w: g.x(n(a, 'col'), n(b, 'col')) + (n(b, 'colOff') - n(a, 'colOff')) / EMU, h: g.y(n(a, 'row'), n(b, 'row')) + (n(b, 'rowOff') - n(a, 'rowOff')) / EMU };
  };
  const inside = (node) => { for (const c of node.children) { const n = c.name && local(c); if (/^(pic|sp|wsp|cxnSp|grpSp|wgp)$/.test(n ?? '')) return c; const deep = /^(graphic|graphicData|AlternateContent|Choice)$/.test(n ?? '') && inside(c); if (deep) return deep; } return null; };
  const stretch = (node, frame) => { // how much larger the frame is than what the picture says about itself
    const o = inside(node), x = o && (find(o, ['spPr', 'xfrm']) ?? find(o, ['grpSpPr', 'xfrm'])), e = x && find(x, ['ext']), turn = x ? (Math.abs(num(x, 'rot')) / 60000) % 180 : 0, f = turn > 45 && turn < 135 ? { w: frame.h, h: frame.w } : frame;
    const by = (real, said) => (real > 0 && said > 0 ? Math.min(100, Math.max(1, real / said)) : 1);
    return { size: f, x: e ? by(f.w, num(e, 'cx') / EMU) : 1, y: e ? by(f.h, num(e, 'cy') / EMU) : 1 };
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
        const e = find(node, ['spPr', 'xfrm', 'ext']), w = e ? num(e, 'cx') : 0, h = e ? num(e, 'cy') : 0;
        if (w && h) size = { w: (w * sx) / EMU, h: (h * sy) / EMU };
      } else if (/^(inline|anchor|(twoCell|oneCell|absolute)Anchor)$/.test(name)) {
        const e = find(node, ['extent']), frame = /Anchor$/.test(name) ? pinned(node, part) : e && { w: num(e, 'cx') / EMU, h: num(e, 'cy') / EMU };
        if (frame) { const s = stretch(node, frame); size = s.size; sx *= s.x; sy *= s.y; }
      } else if (name === 'bg') size = page;
      else if (name === 'shape' || name === 'rect') { const st = attr(node, 'style') ?? '', d = (k) => { const m = new RegExp(`(?:^|;)\\s*${k}:\\s*([\\d.]+)(pt|in|px|cm|mm)?`).exec(st); return m ? parseFloat(m[1]) / { pt: 72, in: 1, px: 96, cm: 2.54, mm: 25.4 }[m[2] ?? 'px'] : 0; }; if (d('width')) size = { w: d('width'), h: d('height') }; } else if (name === 'blip') { const [cx, cy] = crop(node), tile = node.parent?.children.some((c) => c.name && local(c) === 'tile'); for (const k of ['r:embed', 'r:link']) { const p = at(attr(node, k)); if (p && tile) tiled.add(zip.key(p) ?? p); if (p) show(p, (size?.w ?? 0) / cx, (size?.h ?? 0) / cy, place); } } else if (name === 'svgBlip' || name === 'imgLayer') { const p = at(attr(node, 'r:embed')); if (p) show(p, size?.w, size?.h, place); } else if (name === 'fill' || name === 'background' || name === 'picture') { const p = at(attr(node, 'r:id') ?? attr(node, 'o:relid')); if (p) tiled.add(zip.key(p) ?? p); } else if (name === 'imagedata') { const p = at(attr(node, 'r:id') ?? attr(node, 'o:relid')); if (p) show(p, size?.w, size?.h, place); }
      for (const c of node.children) visit(c, sx, sy, size);
    };
    visit(tree, 1, 1, null);
    for (const x of r.values()) if (['image', 'video', 'media', 'audio', 'hdphoto'].includes(x.type)) show(x.part, 0, 0, place);
  }
  return { zip, kind, shown, where, used, rels, parents, tiled, slides, page, label, sheetName };
}

const find = (node, path) => { let n = node; for (const p of path) { n = n?.children?.find((c) => c.name && local(c) === p); if (!n) return null; } return n; };
