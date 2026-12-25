import { makeEngine } from './client.js';
import { PLACES, formatSize, parseSize } from '../src/size.js';

/* global __SINGLE__, __V__ */
const $ = (id) => document.getElementById(id), body = document.documentElement, calm = matchMedia('(prefers-reduced-motion: reduce)');
const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) if (v !== undefined && v !== null && v !== false) { if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k === 'style') e.style.cssText = v; else if (k in e && typeof v !== 'string') e[k] = v; else e.setAttribute(k, v === true ? '' : v); } e.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false)); return e; };

// ---------- engine ----------
const code = (text) => new Blob([text], { type: 'text/javascript' }), inner = (id) => $(id).textContent, at = (p) => new URL(`${p}?v=${__V__}`, document.baseURI).href;
const engine = makeEngine(__SINGLE__ ? {
  script: () => code(inner('part-worker')),
  codec: async (name) => Uint8Array.from(atob(inner(`part-${name}`).trim()), (c) => c.charCodeAt(0)),
  media: async () => code(inner('part-media')),
} : {
  // Started from a blob so that this page's own security policy covers the worker too
  script: () => code(`importScripts(${JSON.stringify(at('worker.js'))})`),
  codec: async (name) => { const r = await fetch(at(`codecs/${name}.gz`)); if (!r.ok) throw new Error('offline'); return new Uint8Array(await r.arrayBuffer()); },
  media: async () => at('media.js'),
});

// ---------- the limit ----------
const state = { limit: { max: 10e6 }, items: [], open: null, together: false, turn: 0 };
const field = $('limit'), CHIPS = ['100 KB', '200 KB', '500 KB', '1 MB', '2 MB', '5 MB', '10 MB'];
const spell = ({ max, min }) => (min ? `${formatSize(Math.floor(min / 1.024)).replace(/ [KMG]?B$/, (u) => (formatSize(max).endsWith(u) ? '' : u))}-${formatSize(max)}` : formatSize(max));
const chips = [...CHIPS.map((t) => ({ text: t, limit: parseSize(t) })), null, ...Object.entries(PLACES).filter(([, p]) => p.label).map(([, p]) => ({ text: p.label, limit: { max: p.max }, why: `${p.label}: ${p.why}.` }))];
for (const c of chips) $('picks').append(c ? (c.button = el('button', { type: 'button', 'aria-pressed': 'false', onclick: () => { field.value = spell(c.limit); take(c); } }, c.text)) : el('i'));

function take(chip) {
  const text = field.value.trim(), limit = chip?.limit ?? parseSize(text), named = chip ?? chips.find((c) => c && c.text.toLowerCase() === text.toLowerCase()) ?? chips.find((c) => c && !c.why && limit && !limit.min && c.limit.max === limit.max);
  $('ghost').textContent = field.value || '0 MB';
  field.parentElement.classList.toggle('wrong', !limit && text !== '');
  for (const c of chips) c?.button.setAttribute('aria-pressed', String(c === named));
  $('hint').textContent = named?.why ?? (limit ? (limit.min ? 'The file will land between these two sizes.' : '') : text ? 'Type a size such as 2 MB, 500 KB or 20-50 KB.' : '');
  if (!limit) return;
  const same = limit.max === state.limit.max && limit.min === state.limit.min;
  state.limit = limit;
  try { localStorage.setItem('toochonky-limit', spell(limit)); } catch { /* private window */ }
  if (!same && state.items.length) { clearTimeout(take.timer); take.timer = setTimeout(run, chip ? 0 : 700); }
}
field.addEventListener('input', () => take());
field.addEventListener('focus', () => field.select());
field.addEventListener('blur', () => { if (parseSize(field.value)) { field.value = spell(state.limit); $('ghost').textContent = field.value; } });
$('ask').addEventListener('submit', (e) => { e.preventDefault(); field.blur(); });

// ---------- files in ----------
const say = (t) => { $('live').textContent = t; };
function add(files) {
  files = [...files].filter((f) => f.size || f.type || /\./.test(f.name)).slice(0, 200);
  if (!files.length) return;
  reset(false);
  state.items = files.map((file) => ({ file, opts: {}, status: 'wait' }));
  change(run);
  scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' });
}
/** Start screen to file and back: one soft cut instead of a jump. */
function change(fn) { const go = () => { body.classList.toggle('work', state.items.length > 0); fn(); }; if (document.startViewTransition && !calm.matches && document.visibilityState === 'visible') { const t = document.startViewTransition(go); for (const p of [t.ready, t.finished]) p.catch(() => {}); } else go(); } // a skipped animation is no problem
function reset(paint = true) {
  state.turn++; engine.stop();
  for (const i of state.items) for (const u of i.urls ?? []) URL.revokeObjectURL(u);
  state.items = []; state.open = null; body.classList.remove('fits', 'busy');
  if (paint) change(() => { idle(); $('stage').querySelector('input')?.focus({ preventScroll: true }); });
}

async function run() {
  const turn = ++state.turn, items = state.items, on = () => turn === state.turn, { max, min } = state.limit;
  engine.stop();
  for (const i of items) { i.status = 'wait'; i.error = null; i.result = null; i.now = null; i.lean = null; }
  if (items.length === 1) one(items[0]); else many();
  say(items.length === 1 ? `Working on ${items[0].file.name}` : `Working on ${items.length} files`);
  body.classList.remove('fits'); body.classList.add('busy');
  const told = (i) => (state.open ?? (items.length === 1 ? items[0] : null)) === i ? refresh(i) : rows();
  // What is in the files comes first: it is quick, and gives people something to read while the work goes on
  for (const i of items) if (!i.why) { try { i.why = await engine.explain(i.file, { password: i.opts.password }); } catch (e) { if (!on()) return; i.why = { headline: '', parts: [{ name: 'Contents', size: i.file.size }], big: [], facts: [], label: '' }; } if (!on()) return; told(i); }
  const settle = async (i, r) => { i.result = r; i.status = 'done'; if (r.file !== i.file) try { i.lean = await engine.explain(r.file); } catch { /* the bar then keeps its old split */ } };
  if (state.together && items.length > 1) {
    for (const i of items) i.status = 'busy';
    rows();
    try {
      const all = await engine.all(items.map((i) => i.file), { total: max, each: items.map((i) => i.opts) }, (p) => { if (!on()) return; for (const i of items) i.now = null; if (items[p.file]) items[p.file].now = p; rows(); });
      if (!on()) return;
      for (const [n, i] of items.entries()) { if (all.files[n].error) { i.error = all.files[n].error; i.status = 'done'; } else await settle(i, all.files[n]); if (!on()) return; }
    } catch (e) { if (!on()) return; for (const i of items) { i.error = e; i.status = 'done'; } }
  } else for (const i of items) {
    i.status = 'busy'; told(i);
    try {
      const { slim, ...opts } = i.opts, r = await engine.shrink(i.file, { ...opts, ...(slim ? {} : { max, min }) }, (p) => { if (on()) { i.now = p; told(i); } });
      if (!on()) return;
      await settle(i, r);
    } catch (e) { if (!on()) return; i.error = e; i.status = 'done'; }
    if (!on()) return;
    told(i);
  }
  body.classList.remove('busy');
  stock();
  if (items.length > 1) { rows(); const n = items.filter(good).length; say(`Done. ${n} of ${items.length} files fit.`); } else { const [i] = items; say(i.error ? i.error.message : `Done. ${formatSize(i.result.after)}. ${i.result.looks}`); }
}
const good = (i) => i.result && i.result.status !== 'closest';
/** After the first real use, quietly fetch the remaining parts, so the page also works without internet. */
let stocked = __SINGLE__;
function stock() {
  if (stocked || !navigator.serviceWorker?.controller || navigator.connection?.saveData) return;
  stocked = true;
  setTimeout(async () => { for (const p of ['pdfium', 'mozjpeg_enc', 'mozjpeg_dec', 'webp_enc', 'webp_dec', 'libheif'].map((n) => `codecs/${n}.gz`).concat('media.js')) await fetch(at(p)).catch(() => {}); }, 1500);
}

// ---------- nothing here yet ----------
const SAMPLES = { deck: ['old-port-office-refit.pptx', '1 MB', '6.61 MB'], scan: ['signed-contract-scan.pdf', '500 KB', '3.76 MB'] };
function idle() {
  const touch = matchMedia('(pointer: coarse)').matches;
  $('stage').replaceChildren(el('div', { class: 'start' },
    el('label', { class: 'drop' }, el('input', { class: 'sr', type: 'file', multiple: true, onchange: (e) => add(e.target.files) }), el('strong', {}, touch ? 'Pick a file' : 'Drop a file here'), el('span', { class: 'button' }, 'Choose files'), el('span', { class: 'kinds' }, `PDF, PowerPoint, Word, Excel, photos, GIF, video, sound or zip.${touch ? '' : ' You can also paste a screenshot, or drop a whole folder.'}`)),
    __SINGLE__ ? null : el('div', { class: 'tries' }, el('p', {}, 'No file at hand? Try one of these.'), Object.entries(SAMPLES).map(([key, [name, , size]]) => el('button', { type: 'button', class: 'try', onclick: (e) => sample(key, e.currentTarget) }, el('img', { src: `samples/${key}.jpg`, width: '560', height: '420', alt: '' }), el('span', { class: 'name' }, name), el('b', {}, size))))));
  $('under').hidden = false;
}
async function sample(key, b) {
  const [name, limit] = SAMPLES[key];
  b.disabled = true;
  try { const r = await fetch(at(`samples/${name}`)); if (!r.ok) throw new Error('missing'); const f = new File([await r.blob()], name); field.value = limit; take(); add([f]); } catch { $('hint').textContent = 'The sample could not be loaded. Check your connection.'; b.disabled = false; }
}

// ---------- one file ----------
const SHADE = { Pictures: 1, Picture: 1, Frames: 1, Contents: 1, 'Cells and formulas': .84, 'Video and sound': .8, 'Files inside the file': .74, Sound: .68, Fonts: .62, 'Colour profile': .56, 'Text and layout': .48, 'Text and line art': .48, 'Everything else': .42, 'Structure and the rest': .42, Packaging: .3 };
const shade = (name, n) => { const left = name === 'Leftovers' || name === 'Hidden data'; return { class: left ? 'left' : '', style: left ? '' : `--o:${SHADE[name] ?? Math.max(.25, 1 - n * .2)}` }; };
const slice = (p, n) => Object.assign(el('span', shade(p.name, n)), { what: p.name });
const entry = (p, n) => Object.assign(el('li', {}, el('i', shade(p.name, n)), p.name, el('b', {}, formatSize(p.size))), { what: p.name });
/** As wide as the file is over the limit. Fits: narrow. Twenty times too big: as wide as the letters go. */
function weigh(e, n, max) {
  const r = n / max, k = Math.max(0, Math.min(1, Math.log2(r) / 4.4));
  e.textContent = formatSize(Math.round(n));
  e.style.fontStretch = `${(r <= 1 ? 60 + 14 * r : 82 + 68 * k).toFixed(1)}%`;
  e.style.fontWeight = String(Math.round(r <= 1 ? 700 : 800 + 100 * k));
  e.style.marginLeft = r <= 1 ? '-.01em' : `${-.03 - .015 * k}em`; // the wider the letters, the more air they carry on their left
}
const target = (i) => (i.opts.slim ? i.result?.after ?? i.file.size : state.limit.max);

function one(i) {
  const ui = i.ui = { weight: el('p', { class: 'weight' }), bar: el('div', { class: 'bar' }), gate: el('div', { class: 'gate' }, el('b')), parts: el('ul', { class: 'parts' }), why: el('p', { class: 'why' }), now: el('div', { class: 'now' }), after: el('div'), about: el('span') };
  $('stage').replaceChildren(el('div', { class: 'one' }, el('div', { class: 'row' }, el('p', { class: 'name' }, i.file.name, ' ', ui.about), el('button', { type: 'button', class: 'text', onclick: () => (state.open ? (state.open = null, many()) : reset()) }, state.open ? 'Back to all files' : 'Start over')), ui.weight, el('div', { class: 'gauge', 'aria-hidden': 'true' }, ui.bar, ui.gate), ui.parts, ui.why, ui.now, ui.after));
  $('under').hidden = true;
  i.shown = null;
  refresh(i);
}
function refresh(i) {
  const { ui } = i;
  if (!ui?.weight.isConnected) return;
  const max = target(i), size = i.file.size, scale = Math.max(size, max), spot = (max / scale) * 100, done = i.status === 'done' && i.result, gone = done && i.result.file !== i.file;
  ui.gate.hidden = !!i.opts.slim; ui.gate.style.left = `${spot}%`; ui.gate.classList.toggle('far', spot > 82); ui.gate.firstChild.textContent = `${spell(state.limit)} limit`;
  if (i.why && ui.about.textContent === '') ui.about.textContent = [i.why.label, ...i.why.facts].filter(Boolean).join(', ');
  if (i.why && !ui.parts.childElementCount) {
    ui.bar.replaceChildren(...i.why.parts.map((p, n) => { const s = slice(p, n); s.style.width = `${(p.size / scale) * 100}%`; return s; }));
    if (i.why.parts.length > 1) ui.parts.replaceChildren(...i.why.parts.map(entry)); else ui.parts.append('');
    ui.why.textContent = i.why.headline ?? '';
  }
  if (i.status !== 'done') { weigh(ui.weight, size, max); ui.now.replaceChildren(el('p', {}, i.status === 'wait' ? 'Opening the file' : doing(i)), el('button', { type: 'button', class: 'button quiet', onclick: () => reset() }, 'Stop')); ui.after.replaceChildren(); ui.after.className = ''; return; }
  if (i.shown === i.status) return;
  i.shown = i.status;
  if (i.error) { weigh(ui.weight, size, max); ui.now.replaceChildren(el('p', { class: 'said' }, i.error.message), ask(i) ?? ''); return; }
  squeeze(i, size, i.result.after, max, scale, !!gone);
  finish(i);
}
/** What a person can do about a file that was turned down. */
function ask(i, cls = 'button') {
  const { code } = i.error;
  if (code === 'signed' || code === 'restricted') return el('button', { type: 'button', class: cls, onclick: () => { i.opts.anyway = true; run(); } }, 'Shrink it anyway');
  if (code !== 'locked' || !/\.pdf$/i.test(i.file.name)) return null;
  const word = el('input', { type: 'password', autocomplete: 'off', placeholder: 'Password', 'aria-label': `Password for ${i.file.name}` });
  return el('form', { class: 'word', onsubmit: (e) => { e.preventDefault(); if (word.value) { i.opts.password = word.value; i.why = null; run(); } } }, word, el('button', { class: cls }, 'Open'));
}
const doing = ({ now, why }) => {
  if (!now) return 'Opening the file';
  if (now.step === 'check') return `Comparing page ${Math.min(now.total, now.done + 1)} of ${now.total} with the original`;
  if (now.step === 'squeeze') return now.total === 1 && now.done > 0 ? `Squeezing, ${Math.round(now.done * 100)}%` : why?.parts.some((p) => p.name === 'Pictures') ? 'Squeezing the pictures' : 'Squeezing';
  return now.step === 'tidy' ? 'Taking out what nobody needs' : 'Opening the file';
};

/** The one big moment: the number, its width and the bar shrink together, and the page turns green as the file passes the gate. */
function squeeze(i, from, to, max, scale, moved) {
  const { ui } = i, parts = i.lean?.parts, ok = good(i), listed = ui.parts.childElementCount > 0;
  // Some things only show once the rest is gone, like the packaging around hundreds of tiny parts
  if (moved && parts && listed) for (const p of parts) if (![...ui.bar.children].some((s) => s.what === p.name)) { const n = ui.bar.childElementCount, s = slice(p, n); s.style.width = '0%'; ui.bar.append(s); ui.parts.append(entry(p, n)); }
  const spans = [...ui.bar.children], now = (e) => parts.find((p) => p.name === e.what)?.size ?? 0;
  const a = spans.map((s) => parseFloat(s.style.width)), b = spans.map((s, n) => (moved ? (parts ? (now(s) / scale) * 100 : a[n] * (to / from)) : a[n]));
  const extra = moved && parts ? to / scale * 100 - b.reduce((x, y) => x + y, 0) : 0;
  if (extra > 0 && b.length) b[b.indexOf(Math.max(...b))] += extra;
  if (moved && parts && listed) for (const li of ui.parts.children) { li.hidden = !now(li); li.lastChild.textContent = formatSize(now(li)); }
  const frame = (e) => { const n = from * (to / from) ** e, f = (from - n) / (from - to || 1); weigh(ui.weight, e === 1 ? to : n, max); spans.forEach((s, k) => { s.style.width = `${a[k] + (b[k] - a[k]) * f}%`; }); if (ok && (e === 1 || n <= max)) body.classList.add('fits'); };
  if (!moved || calm.matches) { frame(1); return; }
  const t0 = performance.now(), step = (t) => { if (!ui.weight.isConnected) { if (ok) body.classList.add('fits'); return; } const k = Math.min(1, Math.max(0, t - t0) / 950); frame(k === 1 ? 1 : 1 - (1 - k) ** 3); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

const link = (i, r) => { const u = URL.createObjectURL(r.file); (i.urls ??= []).push(u); return u; };
const small = (name) => name.replace(/(\.[^.]+)?$/, (e) => `-small${e}`);
function save(i, cls = 'button') {
  const { result: r } = i, name = r.status === 'already' ? r.file.name : small(r.file.name);
  return el('a', { class: cls, href: link(i, r), download: name }, 'Download');
}
function share(i) {
  const { result: r } = i, f = new File([r.file], small(r.file.name), { type: r.file.type });
  return navigator.canShare?.({ files: [f] }) && matchMedia('(pointer: coarse)').matches ? el('button', { type: 'button', class: 'button quiet', onclick: () => navigator.share({ files: [f] }).catch(() => {}) }, 'Share') : null;
}

function finish(i) {
  const { ui, result: r } = i, same = r.status === 'already', close = r.status === 'closest', { max, min } = state.limit;
  const line = same ? (i.opts.slim ? 'This is as small as it goes without looking different.' : 'It already fits. Nothing was changed.') : close ? (min && r.after < min ? `It cannot get up to ${formatSize(min)}.` : `This is as small as it gets, and it is still over ${formatSize(max)}.`) : r.looks;
  ui.now.replaceChildren(el('p', { class: 'said' }, line), el('div', { class: 'acts' }, same || r.untouched ? null : save(i), same || r.untouched ? null : share(i), same && !i.opts.slim ? el('button', { type: 'button', class: 'button quiet', onclick: () => { i.opts.slim = true; run(); } }, 'Make it smaller anyway') : null));
  if (same || r.untouched) return;
  // Tell the story once: what it was, what it became
  const was = i.why?.headline ? ` ${i.why.headline.replace(/^(.*? of it) is /, '$1 was ').replace(/^It is /, 'It was ').replace(/^Every second takes/, 'Every second took')}` : '';
  ui.why.textContent = ''; ui.why.hidden = true;
  const notes = [close ? r.looks : null, `It was ${formatSize(r.before)}.${was}`, ...r.notes].filter(Boolean).map((t) => el('li', {}, t));
  if (r.type === 'jpg' && /\.png$/i.test(i.file.name)) notes.push(el('li', {}, el('button', { type: 'button', class: 'text', onclick: () => { i.opts.keep = true; run(); } }, 'Keep it a PNG instead')));
  const left = el('div', {}, el('ul', { class: 'notes' }, notes), biggest(i)), cmp = compare(i);
  ui.after.className = cmp ? 'after' : 'after plain';
  ui.after.replaceChildren(left, cmp ?? '');
}
function biggest(i) {
  if (!(i.why?.big.length > 1)) return null;
  return el('details', { class: 'big' }, el('summary', {}, 'The biggest things inside'), el('table', {}, el('tbody', {}, i.why.big.slice(0, 8).map((b) => el('tr', {}, el('td', {}, formatSize(b.size)), el('td', {}, b.name, b.note ? el('span', {}, b.note) : null))))));
}

// ---------- before and after ----------
const picture = async (blob, i) => { const u = URL.createObjectURL(blob); (i.urls ??= []).push(u); const m = el('img', { alt: '', draggable: 'false' }); m.src = u; await m.decode(); return m; };
const canvas = (d) => { const c = el('canvas'); c.width = d.width; c.height = d.height; if (d instanceof ImageData) c.getContext('2d').putImageData(d, 0, 0); else c.getContext('2d').drawImage(d, 0, 0); return c; };
const ARROW = (d) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 20 20'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`; return s; };

function compare(i) {
  const { result: r, file } = i;
  if (r.kind === 'video' || r.kind === 'audio') return el('div', { class: 'cmp' }, el(r.kind, { controls: true, playsinline: true, preload: 'metadata', src: link(i, r) }));
  if (r.kind === 'gif') return el('div', { class: 'cmp' }, el('img', { class: 'alone', src: link(i, r), alt: 'The smaller GIF' }));
  let list = [];
  if (r.kind === 'pdf' && r.pages) { const first = r.show?.length ? r.show : [0], rest = Array.from({ length: r.pages }, (_, n) => n); list = rest.map((n) => ({ name: `Page ${n + 1} of ${r.pages}`, load: async (side) => (await engine.page({ key: `${state.turn}:${file.name}:${r.after}`, before: file, after: r.file, password: i.opts.password, i: n, side })).map(canvas) })); list.start = first[0]; } else if (r.pairs?.length) list = r.pairs.map((p, n) => ({ name: `Picture ${p.label ? `on ${p.label}` : `${n + 1} of ${r.pairs.length}`}`, load: () => Promise.all([picture(p.before, i), picture(p.after, i)]) }));
  else if (r.kind === 'image') list = [{ name: '', load: async () => [/\.hei[cf]$/i.test(file.name) ? canvas(await engine.photo(file)) : await picture(file, i), await picture(r.file, i)] }];
  if (!list.length) return null;

  let n = list.start ?? 0, spot = .5, close = false, turn = 0;
  const layers = el('div', { class: 'layers' }), pan = el('div', { class: 'pan' }, layers), line = el('div', { class: 'line' }, ARROW('m7.8 6.6-3.4 3.4 3.4 3.4M12.2 6.6l3.4 3.4-3.4 3.4')), range = el('input', { type: 'range', min: '0', max: '100', value: '50', 'aria-label': 'Show more of the original or more of the smaller version', oninput: (e) => { spot = e.target.value / 100; cut(); } });
  const view = el('div', { class: 'view wait', style: r.was ? `aspect-ratio:${r.was.w}/${r.was.h}` : '' }, pan, line, el('span', { class: 'tag a' }, `Before, ${formatSize(r.before)}`), el('span', { class: 'tag b' }, `After, ${formatSize(r.after)}`)), name = el('span', {}, ''), prev = el('button', { type: 'button', 'aria-label': 'Previous', onclick: () => go(n - 1) }, ARROW('M12.5 4.5 7 10l5.5 5.5')), next = el('button', { type: 'button', 'aria-label': 'Next', onclick: () => go(n + 1) }, ARROW('M7.5 4.5 13 10l-5.5 5.5')), zoom = el('button', { type: 'button', class: 'zoom', 'aria-pressed': 'false', onclick: () => { close = !close; zoom.textContent = close ? 'Zoom out' : 'Zoom in'; zoom.setAttribute('aria-pressed', String(close)); go(n); } }, 'Zoom in');
  const box = el('div', { class: 'cmp' }, view, el('div', { class: 'row' }, el('div', { class: 'steps' }, list.length > 1 ? prev : null, name, list.length > 1 ? next : null), zoom), range);
  const cut = () => { const w = view.clientWidth, x = spot * w, l = layers.lastElementChild; line.style.left = `${x}px`; if (l) l.style.clipPath = `inset(0 0 0 ${Math.max(0, pan.scrollLeft + x - layers.offsetLeft)}px)`; };
  const fit = (w, h) => { const room = view.clientWidth || 600, tall = Math.min(innerHeight * .7, 640), k = close ? Math.max(1.6 * Math.min(room / w, tall / h), Math.min(3, 1 / devicePixelRatio)) : Math.min(room / w, tall / h, r.kind === 'image' ? 1.5 : 9); layers.style.width = `${Math.round(w * k)}px`; layers.style.height = `${Math.round(h * k)}px`; };
  async function go(to) {
    n = Math.max(0, Math.min(list.length - 1, to)); const me = ++turn;
    prev.disabled = n === 0; next.disabled = n === list.length - 1; name.textContent = list[n].name;
    let pair;
    try { pair = list[n].pair ?? await list[n].load(close ? 2400 : 1200); if (r.kind !== 'pdf') list[n].pair = pair; } catch { if (me === turn) box.remove(); return; }
    if (me !== turn) return;
    layers.replaceChildren(...pair); box.classList.toggle('close', close); view.classList.remove('wait'); view.style.aspectRatio = '';
    fit(pair[0].naturalWidth || pair[0].width, pair[0].naturalHeight || pair[0].height);
    if (close) { pan.scrollLeft = (layers.offsetWidth - pan.clientWidth) / 2; pan.scrollTop = (layers.offsetHeight - pan.clientHeight) / 3; }
    cut();
  }
  const move = (e) => { const b = view.getBoundingClientRect(); spot = Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)); range.value = String(spot * 100); cut(); };
  const grab = (e) => { if (e.button) return; const t = e.currentTarget; t.setPointerCapture(e.pointerId); move(e); const off = () => { t.removeEventListener('pointermove', move); t.removeEventListener('pointerup', off); t.removeEventListener('pointercancel', off); }; t.addEventListener('pointermove', move); t.addEventListener('pointerup', off); t.addEventListener('pointercancel', off); };
  line.addEventListener('pointerdown', (e) => { e.stopPropagation(); grab(e); });
  view.addEventListener('pointerdown', (e) => { if (!close) grab(e); });
  pan.addEventListener('scroll', cut, { passive: true });
  new ResizeObserver(() => { const l = layers.firstElementChild; if (l) { fit(l.naturalWidth || l.width, l.naturalHeight || l.height); cut(); } }).observe(view);
  requestAnimationFrame(() => go(n));
  return box;
}

// ---------- several files ----------
let list = null;
function many() {
  const n = state.items.length, put = (together) => () => { if (state.together !== together) { state.together = together; run(); } };
  list = { weight: el('p', { class: 'weight' }), each: el('button', { type: 'button', onclick: put(false) }, ''), all: el('button', { type: 'button', onclick: put(true) }, ''), acts: el('div', { class: 'acts' }), rows: el('ul', { class: 'list' }) };
  $('stage').replaceChildren(el('div', { class: 'many' }, el('div', { class: 'row' }, el('p', { class: 'name' }, `${n} files`), el('button', { type: 'button', class: 'text', onclick: () => reset() }, 'Start over')), list.weight, el('div', { class: 'row', style: 'margin-top:20px' }, el('div', { class: 'switch', role: 'group', 'aria-label': 'What the limit is for' }, list.each, list.all), list.acts), list.rows));
  $('under').hidden = true;
  rows();
}
function rows() {
  if (!list?.rows.isConnected) return;
  const { items, together } = state, size = spell(state.limit), now = items.reduce((a, i) => a + (i.result?.after ?? i.file.size), 0), done = items.every((i) => i.status === 'done'), fine = done && (together ? now <= state.limit.max : items.every(good));
  weigh(list.weight, now, together ? state.limit.max : Math.max(state.limit.max, ...items.map((i) => i.result?.after ?? i.file.size)) === state.limit.max ? now : now / Math.max(...items.map((i) => (i.result?.after ?? i.file.size) / state.limit.max)));
  list.each.textContent = `Each under ${size.replace(' ', '\u00a0')}`; list.all.textContent = `Together under ${size.replace(' ', '\u00a0')}`; list.each.setAttribute('aria-pressed', String(!together)); list.all.setAttribute('aria-pressed', String(together));
  list.rows.replaceChildren(...items.map((i) => {
    const { result: r, error: e } = i, same = r?.status === 'already';
    return el('li', {}, el('span', { class: 'name' }, i.file.name, el('span', { class: 'say' }, e ? e.message : i.status === 'done' ? (same ? 'Already small enough' : r.status === 'closest' && !together ? 'As small as it gets' : r.looks) : i.status === 'busy' && (i.now || !together) ? doing(i) : i.why?.headline || 'Waiting')), el('span', { class: 'sizes' }, el('b', {}, formatSize(r?.after ?? i.file.size)), r && !same && !r.untouched ? el('s', {}, formatSize(r.before)) : null), el('span', { class: 'acts' }, r && !same && !r.untouched ? [el('button', { type: 'button', class: 'button quiet', onclick: () => { state.open = i; one(i); } }, 'Look'), save(i, 'button')] : e ? ask(i, 'button quiet') : null));
  }));
  list.acts.replaceChildren(...(done && items.some((i) => i.result && i.result.status !== 'already') ? [el('button', { type: 'button', class: 'button', onclick: bundle }, 'Download all')] : []));
  body.classList.toggle('fits', fine);
}
async function bundle(e) {
  const b = e.currentTarget, files = state.items.filter((i) => i.result).map((i) => i.result.file);
  b.disabled = true;
  try { const zip = await engine.bundle(files), a = el('a', { href: URL.createObjectURL(zip), download: 'small-files.zip' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); } finally { b.disabled = false; }
}

// ---------- drop, paste, share, open with ----------
let over = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
addEventListener('dragenter', (e) => { if (hasFiles(e)) { over++; body.classList.add('over'); } });
addEventListener('dragleave', (e) => { if (hasFiles(e) && --over <= 0) { over = 0; body.classList.remove('over'); } });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', async (e) => { if (!hasFiles(e)) return; e.preventDefault(); over = 0; body.classList.remove('over'); add(await inside(e.dataTransfer)); });
/** Everything that was dropped, folders included. */
async function inside(t) {
  const roots = [...t.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean), flat = [...t.files], out = [];
  if (!roots.some((r) => r.isDirectory)) return flat;
  const walk = async (en) => { if (out.length > 200 || en.name.startsWith('.')) return; if (en.isFile) out.push(await new Promise((ok, no) => en.file(ok, no))); else { const rd = en.createReader(); for (;;) { const some = await new Promise((ok, no) => rd.readEntries(ok, no)); if (!some.length) break; for (const s of some) await walk(s); } } };
  for (const r of roots) await walk(r).catch(() => {});
  return out;
}
addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files ?? [])]; if (f.length) { e.preventDefault(); add(f.map((x) => (x.name === 'image.png' ? new File([x], 'screenshot.png', { type: x.type }) : x))); } });
globalThis.launchQueue?.setConsumer?.(async (p) => { if (p.files?.length) add(await Promise.all(p.files.map((h) => h.getFile()))); });

// ---------- start ----------
let first = new URLSearchParams(location.search).get('max');
if (!parseSize(first)) { first = null; try { first = localStorage.getItem('toochonky-limit'); } catch { /* private window */ } }
if (parseSize(first)) field.value = spell(parseSize(first));
idle(); take();
if (!__SINGLE__ && 'serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
if (location.search.includes('shared')) (async () => { const box = await caches.open('toochonky-shared'), files = []; for (const k of await box.keys()) { const r = await box.match(k); files.push(new File([await r.blob()], decodeURIComponent(r.headers.get('x-name') || 'file'), { type: r.headers.get('content-type') || '' })); await box.delete(k); } history.replaceState(null, '', './'); add(files); })().catch(() => {});
