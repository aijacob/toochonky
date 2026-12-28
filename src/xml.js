import { TooBig, spend } from './inflate.js';

// A small lossless XML tree. Attributes stay as raw text, so an untouched node serialises back byte for byte.

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
export const unescapeXml = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
});
export const escapeXml = (s) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

// Every "<" is read once, whatever follows it: a comment that never ends runs to the end of the file, and a "<" that
// starts nothing is kept as text. Otherwise a tiny broken file could keep this busy for hours.
const TOKEN = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)|<![^>]*(?:>|$)|<\/([^\s<>]+)\s*>|<([^\s/<>]+)((?:[^<>"']|"[^"<]*"|'[^'<]*')*?)(\/?)>|[^<]+|</g;

const MAX_NODES = 5e6; // a 500 page book has about 300,000
const MAX_DEPTH = 1000; // real documents stay under 100

export const parseXml = (src) => {
  const root = { name: '#root', attrs: '', children: [], parent: null, depth: 0 };
  let cur = root, count = 0;
  for (const m of src.matchAll(TOKEN)) {
    if (++count > MAX_NODES) throw new TooBig('This file has too many parts');
    if (m[2]) {
      const el = { name: m[2], attrs: m[3], children: [], parent: cur, depth: cur.depth + 1 };
      if (el.depth > MAX_DEPTH) throw Object.assign(new Error('This file is damaged: its parts are nested without end'), { code: 'damaged' });
      cur.children.push(el);
      if (!m[4]) cur = el;
    } else if (m[1]) {
      if (cur.name === m[1]) cur = cur.parent;
      else { // mismatched close tag: climb to the matching ancestor if there is one
        let p = cur;
        while (p && p.name !== m[1]) p = p.parent;
        if (p && p.parent) cur = p.parent;
      }
    } else cur.children.push({ text: m[0], parent: cur });
  }
  spend('nodes', count);
  return root;
};

export const serialize = (n) => {
  if (n.text !== undefined) return n.text;
  const inner = n.children.map(serialize).join('');
  if (n.name === '#root') return inner;
  return n.children.length ? `<${n.name}${n.attrs}>${inner}</${n.name}>` : `<${n.name}${n.attrs}/>`;
};

export const attr = (n, name) => {
  const src = typeof n === 'string' ? n : n.attrs;
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(src);
  return m ? unescapeXml(m[1] ?? m[2]) : undefined;
};
export const dropAttr = (attrs, pattern) =>
  attrs.replace(new RegExp(`\\s(?:${pattern})\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'g'), '');

/** Goes over the entries of a list file, like relationships, as text. Works whatever quotes and spacing its writer used. */
export const entries = (src, tag, fn) => src.replace(new RegExp(`<(?:\\w+:)?${tag}\\s(?:[^<>"']|"[^"<]*"|'[^'<]*')*>(?:\\s*</(?:\\w+:)?${tag}\\s*>)?`, 'g'), (m) => fn(m));
export const setAttr = (el, name, value) => el.replace(new RegExp(`(\\s${name}\\s*=\\s*)(?:"[^"]*"|'[^']*')`), (_, a) => `${a}"${escapeXml(value)}"`);

export const local = (n) => (n.name ? n.name.slice(n.name.indexOf(':') + 1) : '');

/** Depth-first walk. Return false from the visitor to skip a node's children. */
export const walk = (n, fn) => {
  if (n.text !== undefined) return;
  if (n.name !== '#root' && fn(n) === false) return;
  for (const c of [...n.children]) walk(c, fn);
};
export const find = (n, name) => {
  const out = [];
  walk(n, (x) => { if (x.name === name) out.push(x); });
  return out;
};
export const child = (n, name) => n.children.find((c) => c.name === name);
export const detach = (n) => {
  const i = n.parent.children.indexOf(n);
  if (i >= 0) n.parent.children.splice(i, 1);
};
export const unwrap = (n) => {
  const p = n.parent, i = p.children.indexOf(n);
  if (i < 0) return;
  for (const c of n.children) c.parent = p;
  p.children.splice(i, 1, ...n.children);
};
export const textOf = (n) => (n.text !== undefined ? (n.text[0] === '<' ? '' : unescapeXml(n.text)) : n.children.map(textOf).join(''));

/** Quick value lookup in small property files. */
export const tagText = (src, name) => {
  const m = new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([^<]*)<`).exec(src);
  return m ? unescapeXml(m[1]).trim() : '';
};
