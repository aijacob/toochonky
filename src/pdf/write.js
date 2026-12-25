// Writes a fresh, tightly packed PDF that holds only what the document still uses.
import { Name, PStr, Ref, Stream } from './parse.js';
import { concat, fromLatin1, toUtf8 } from '../bytes.js';
import { host } from '../host.js';

const num = (n) => { if (Number.isInteger(n)) return String(n); if (!Number.isFinite(n)) return '0'; const s = n.toFixed(6).replace(/0+$/, '').replace(/\.$/, ''); return s === '-0' ? '0' : s.replace(/^(-?)0\./, '$1.'); };
const nameOut = (n) => '/' + n.replace(/[^\x21-\x7e]|[#()<>[\]{}/%]/g, (c) => '#' + (c.charCodeAt(0) & 255).toString(16).padStart(2, '0'));
const strOut = (s) => {
  if (s.hex && s.value.length < 40) { let h = ''; for (let i = 0; i < s.value.length; i++) h += (s.value.charCodeAt(i) & 255).toString(16).padStart(2, '0'); return `<${h}>`; }
  return `(${s.value.replace(/[\\()\r\n]/g, (c) => (c === '\r' ? '\\r' : c === '\n' ? '\\n' : '\\' + c))})`;
};
const TIGHT = new Set(' \t\r\n()<>[]{}/%');
const join = (items) => { let last = '('; const out = []; for (const s of items) { if (!TIGHT.has(last) && !TIGHT.has(s[0])) out.push(' '); out.push(s); last = s[s.length - 1]; } return out.join(''); };

export const write = (x, ref) => {
  if (x === null || x === undefined) return 'null';
  if (typeof x === 'number') return num(x);
  if (typeof x === 'boolean') return String(x);
  if (x instanceof Name) return nameOut(x.name);
  if (x instanceof PStr) return strOut(x);
  if (x instanceof Ref) return ref(x);
  if (Array.isArray(x)) return `[${join(x.map((v) => write(v, ref)))}]`;
  if (x instanceof Map) return `<<${join([...x].filter(([, v]) => v !== null).flatMap(([k, v]) => [nameOut(k), write(v, ref)]))}>>`;
  return 'null';
};

/** Walk everything the document can reach. `visit(num, object)` runs once per object. */
export function reach(doc, visit) {
  const seen = new Set(), todo = [];
  const go = (x) => {
    if (x instanceof Ref) { if (!seen.has(x.num)) { seen.add(x.num); todo.push(x.num); } } else if (Array.isArray(x)) for (const v of x) go(v);
    else if (x instanceof Map) for (const v of x.values()) go(v);
    else if (x instanceof Stream) go(x.dict);
  };
  for (const k of ['Root', 'Info']) go(doc.trailer.get(k));
  while (todo.length) { const n = todo.pop(), o = doc.get(n); visit?.(n, o); go(o); }
  return seen;
}

/**
 * Serialise the document. `overhead` is everything that is not a stream body, so a caller can add up
 * sizes for different picture settings without writing the file each time.
 */
export function writePdf(doc, { level = 9 } = {}) {
  const order = [], ids = new Map();
  const refOut = (r) => {
    let n = r.num;
    for (let i = 0; doc.alias?.has(n) && i < 20; i++) n = doc.alias.get(n);
    if (!ids.has(n)) { if (doc.get(n) === null) return 'null'; ids.set(n, order.length + 1); order.push(n); }
    return `${ids.get(n)} 0 R`;
  };
  const root = refOut(doc.trailer.get('Root')), info = doc.trailer.get('Info') instanceof Ref ? refOut(doc.trailer.get('Info')) : null;
  const parts = [fromLatin1('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')], where = new Map(), small = [];
  let pos = parts[0].length, streams = 0;
  const put = (id, head, raw) => {
    where.set(id, { off: pos });
    for (const c of raw ? [fromLatin1(`${id} 0 obj\n${head}stream\n`), raw, fromLatin1('\nendstream\nendobj\n')] : [fromLatin1(`${id} 0 obj\n${head}\nendobj\n`)]) { parts.push(c); pos += c.length; }
  };
  for (let i = 0; i < order.length; i++) {
    const obj = doc.get(order[i]);
    if (obj instanceof Stream) {
      const d = new Map(obj.dict);
      d.set('Length', obj.raw.length);
      put(i + 1, write(d, refOut), obj.raw);
      streams += obj.raw.length;
    } else small.push([i + 1, write(obj, refOut)]);
  }
  let id = order.length + 1;
  for (let i = 0; i < small.length; i += 400) {
    const group = small.slice(i, i + 400);
    let head = '', body = '';
    group.forEach(([n, s], k) => { head += `${n} ${body.length} `; body += s + '\n'; where.set(n, { stm: id, idx: k }); });
    const data = host.deflate(fromLatin1(head + body), level);
    put(id++, `<</Type/ObjStm/N ${group.length}/First ${head.length}/Filter/FlateDecode/Length ${data.length}>>`, data);
  }
  where.set(id, { off: pos });
  // Index: store each column as the difference from the row above, which packs far better
  const wide = pos > 0xffffff ? 4 : pos > 0xffff ? 3 : 2, row = 1 + wide + 2, rows = id + 1, table = new Uint8Array(rows * (row + 1)), line = new Uint8Array(row), prev = new Uint8Array(row);
  for (let n = 0; n < rows; n++) {
    const w = where.get(n);
    line.fill(0);
    if (w) { line[0] = w.stm ? 2 : 1; let v = w.stm ?? w.off; for (let k = wide; k > 0; k--) { line[k] = v & 255; v = Math.floor(v / 256); } line[wide + 1] = (w.idx ?? 0) >> 8; line[wide + 2] = (w.idx ?? 0) & 255; } else if (n === 0) { line[wide + 1] = line[wide + 2] = 255; }
    const o = n * (row + 1);
    table[o] = 2;
    for (let k = 0; k < row; k++) { table[o + 1 + k] = line[k] - prev[k]; prev[k] = line[k]; }
  }
  const packed = host.deflate(table, level), start = pos, fid = doc.trailer.get('ID');
  const idOut = Array.isArray(fid) && fid.length === 2 && fid.every((x) => x instanceof PStr) ? `/ID ${write(fid, refOut)}` : '';
  parts.push(fromLatin1(`${id} 0 obj\n<</Type/XRef/Size ${rows}/W[1 ${wide} 2]/Root ${root}${info && info !== 'null' ? `/Info ${info}` : ''}${idOut}/Filter/FlateDecode/DecodeParms<</Predictor 12/Columns ${row}>>/Length ${packed.length}>>stream\n`), packed, toUtf8(`\nendstream\nendobj\nstartxref\n${start}\n%%EOF\n`));
  const bytes = concat(parts);
  return { bytes, overhead: bytes.length - streams };
}
