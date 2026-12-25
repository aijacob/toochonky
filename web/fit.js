// Drop-in for any website. Two lines, and nobody sees "file too large" again:
//   <script src="https://cdn.jsdelivr.net/npm/toochonky@1/dist/fit.js"></script>
//   <input type="file" data-fit="2mb">
import { configure, explain, fit, stop } from './browser.js';
import { formatSize, parseSize } from '../src/size.js';

const src = document.currentScript?.src;
if (src) configure({ base: new URL('./', src).href });

const ours = new WeakSet(), busy = new Map(); // events we send ourselves; inputs being worked on
const limitOf = (i) => (i instanceof HTMLInputElement && i.type === 'file' && i.dataset.fit ? parseSize(i.dataset.fit) : null);
const heavy = (i, l) => [...i.files].some((f) => f.size > l.max || (l.min && f.size < l.min));
const takesJpg = (i) => !i.accept || i.accept.split(',').some((a) => /^\s*(\.jpe?g|image\/(jpeg|\*)|\*\/\*)\s*$/i.test(a));

function note(input, text) {
  if ('fitQuiet' in input.dataset) return;
  let n = input.nextElementSibling;
  if (!n?.matches('.toochonky-note')) { n = document.createElement('span'); n.className = 'toochonky-note'; n.setAttribute('role', 'status'); n.style.cssText = 'display:block;margin-top:.4em;font-size:.9em'; input.after(n); }
  n.textContent = text;
}

async function work(input, limit) {
  const files = [...input.files], out = [], turn = {}, lines = [];
  busy.set(input, turn);
  input.dataset.fitState = 'working'; input.setAttribute('aria-busy', 'true');
  let good = true;
  for (const f of files) {
    if (f.size <= limit.max && !(f.size < limit.min)) { out.push(f); continue; }
    note(input, `Making ${f.name} fit under ${formatSize(limit.max)}`);
    try {
      const r = await fit(f, input.dataset.fit, { keep: !takesJpg(input) });
      out.push(r.file); good &&= r.fits;
      lines.push(r.fits ? `${r.file.name} is now ${formatSize(r.after)}. It was ${formatSize(r.before)}.` : `${f.name} could not get below ${formatSize(r.after)}.`);
    } catch (e) { out.push(f); good = false; lines.push(`${f.name}: ${e.message}`); }
    if (busy.get(input) !== turn) return; // someone picked other files in the meantime
  }
  const t = new DataTransfer();
  for (const f of out) t.items.add(f);
  input.files = t.files;
  busy.delete(input);
  input.dataset.fitState = good ? 'done' : 'failed'; input.removeAttribute('aria-busy');
  note(input, lines.join(' '));
  for (const type of ['input', 'change']) { const e = new Event(type, { bubbles: true }); ours.add(e); input.dispatchEvent(e); }
}

// First in line, before any listener on the page, so the page only ever hears about files that fit
for (const type of ['input', 'change']) window.addEventListener(type, (e) => {
  if (ours.has(e)) return;
  const limit = limitOf(e.target);
  if (!limit || !e.target.files.length || !heavy(e.target, limit)) { if (limit) busy.delete(e.target); return; }
  e.stopImmediatePropagation();
  if (type === 'change') work(e.target, limit);
}, true);

// Sending the form waits until the files are ready
window.addEventListener('submit', (e) => {
  const waiting = [...e.target.elements].filter((i) => busy.has(i));
  if (!waiting.length) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const { submitter, target } = e, again = () => { if (waiting.some((i) => busy.has(i))) setTimeout(again, 120); else target.requestSubmit(submitter ?? undefined); };
  again();
}, true);

window.toochonky = { fit, explain, stop, configure };
