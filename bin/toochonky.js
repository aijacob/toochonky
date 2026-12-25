#!/usr/bin/env node
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import '../src/node.js';
import { explain, formatSize, parseSize, shrink, shrinkAll, sniff, verdict } from '../src/index.js';
import { usePool } from '../src/node-pool.js';

const HELP = `toochonky: make a file fit the upload limit, and see what made it so big

  toochonky <files or folders>             show what makes them big
  toochonky <files or folders> <limit>     make each one fit

  toochonky deck.pptx 10mb
  toochonky scan.pdf 500kb
  toochonky passport.jpg 20-50kb           between two sizes, for upload forms
  toochonky clip.mov discord               email, discord, github and visa also work as limits
  toochonky report.pdf slim                as small as it gets without looking different
  toochonky photos/ email --together       one total for all of them

  --together        the limit is for all files added up
  --to <type>       save pictures as jpg, png or webp
  --keep            never change the file type (a PNG stays a PNG)
  --anyway          shrink a file even if that breaks its digital signature or lifts a block on changes
  --password <word> open a PDF that is locked with a password
  --out <folder>    save into this folder. Without it, files are saved next to the original as name-small
  --max <limit>     the limit, if you prefer to spell it out
  --json            machine-readable output
  --version, --help

Reads PDF, PowerPoint, Word, Excel, OpenDocument, EPUB, JPG, PNG, WebP, HEIC, BMP, GIF, zip, video and sound.
Exit codes: 0 everything fits, 1 something could not get small enough, 2 a file could not be read.
Your originals are never changed. Everything runs on this computer. Nothing is uploaded.`;

process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); throw e; }); // `toochonky x | head` closes the pipe early

const args = process.argv.slice(2), opt = {}, words = [];
const die = (m) => { console.error(m); process.exit(2); };
for (let i = 0; i < args.length; i++) {
  const a = args[i], value = () => args[++i] ?? die(`${a} needs a value`);
  if (a === '--help' || a === '-h') { console.log(HELP); process.exit(0); }
  else if (a === '--version' || a === '-v') { console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version); process.exit(0); }
  else if (a === '--together') opt.together = true;
  else if (a === '--to') { opt.to = value().toLowerCase().replace('jpeg', 'jpg'); if (!['jpg', 'png', 'webp'].includes(opt.to)) die('--to takes jpg, png or webp'); }
  else if (a === '--keep') opt.keep = true;
  else if (a === '--anyway') opt.anyway = true;
  else if (a === '--password') opt.password = value();
  else if (a === '--out') opt.out = value();
  else if (a === '--max') opt.limit = value();
  else if (a === '--json') opt.json = true;
  else if (a.startsWith('-') && a !== '-') die(`Unknown option ${a}. Try --help`);
  else words.push(a);
}
if (!words.length) { console.log(HELP); process.exit(2); }
const isLimit = (w) => w.toLowerCase() === 'slim' || parseSize(w);
if (!opt.limit && words.length > 1 && isLimit(words.at(-1)) && !existsSync(words.at(-1))) opt.limit = words.pop();
if (opt.limit && !isLimit(opt.limit)) die(`"${opt.limit}" is not a size. Try 2mb, 500kb, 20-50kb or email.`);
if (words.length === 1 && isLimit(words[0]) && !existsSync(words[0])) die('Which file? For example: toochonky deck.pptx 10mb');
const slim = opt.limit?.toLowerCase() === 'slim', limit = opt.limit && !slim ? parseSize(opt.limit) : {}, work = opt.limit || opt.to;
if (opt.together && !limit.max) die('--together needs a limit, for example: toochonky photos/ email --together');

// File names come from other people. Left as they are, control characters could rewrite the terminal.
const plain = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ');
const TYPES = 'pdf pptx potx ppsx pptm docx dotx docm xlsx xlsm xltx odt odp ods epub zip cbz jpg jpeg jfif png webp heic heif bmp gif mp4 mov m4v mkv webm avi wmv mpg mpeg 3gp mts mp3 m4a wav aac ogg opus flac wma'.split(' '), SKIP = new Set(['node_modules', '.git']);
const files = [];
const walk = (p, top) => {
  let s;
  try { s = statSync(p); } catch { die(/[*?]/.test(p) ? `No files match ${p}` : `No such file: ${p}`); }
  if (s.isDirectory()) {
    let names;
    try { names = readdirSync(p).sort(); } catch { if (top) die(`This folder could not be opened: ${p}`); return; }
    for (const n of names) if (!SKIP.has(n) && !n.startsWith('.') && !lstatSync(join(p, n)).isSymbolicLink()) walk(join(p, n));
  } else if (top || (TYPES.includes(extname(p).slice(1).toLowerCase()) && !/-small(-\d+)?\.[^.]+$/.test(p))) files.push(p);
};
// Windows does not expand *.jpg by itself
const expand = (w) => { if (!/[*?]/.test(basename(w)) || existsSync(w)) return [w]; const dir = dirname(w), re = new RegExp(`^${basename(w).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i'); let names = []; try { names = readdirSync(dir).filter((n) => re.test(n)).sort(); } catch { /* says so below */ } return names.length ? names.map((n) => join(dir, n)) : [w]; };
for (const w of words) for (const p of expand(w)) walk(p, true);
if (!files.length) die('There is nothing here that can be made smaller.');

const tty = process.stdout.isTTY && !process.env.NO_COLOR, paint = (c) => (s) => (tty ? `\u001b[${c}m${s}\u001b[0m` : s);
const bold = paint(1), dim = paint(2), red = paint(31), green = paint(32), hot = paint('38;5;211');
const show = (p) => plain(relative('.', p) || p), quote = (p) => (/[\s'"&()$;]/.test(p) ? `"${p}"` : p);

/** Clips can be larger than memory, so only their first bytes are read here. */
function load(p) {
  const size = statSync(p).size, head = new Uint8Array(Math.min(size, 65536)), fd = openSync(p, 'r');
  try { readSync(fd, head, 0, head.length, 0); } finally { closeSync(fd); }
  const { kind } = sniff(head, p), name = basename(p);
  if (kind === 'video' || kind === 'audio') return { file: p, name, bytes: head, size, path: p };
  if (size > 1.9e9) throw Object.assign(new Error('This file is too big to open here.'), { code: 'too-big' });
  return { file: p, name, bytes: size === head.length ? head : new Uint8Array(readFileSync(p)), size };
}

const STEP = { open: 'opening', tidy: 'tidying', squeeze: 'squeezing', check: 'comparing pages' };
let line = '';
const progress = (name) => (p) => { if (!process.stderr.isTTY || opt.json) return; const text = `  ${plain(name)}  ${STEP[p.step] ?? ''}${p.total > 1 ? ` ${p.done} of ${p.total}` : p.total === 1 && p.done > 0 ? ` ${Math.round(p.done * 100)}%` : ''}`; if (text === line) return; line = text; process.stderr.write(`\r\u001b[2K${dim(text.slice(0, (process.stderr.columns || 80) - 1))}`); };
const wipe = () => { if (line) { process.stderr.write('\r\u001b[2K'); line = ''; } };

const taken = new Set(), freeName = (p) => { let q = p; for (let i = 2; existsSync(q) || taken.has(q); i++) q = p.replace(/(\.[^.]+)?$/, (e) => `-${i}${e}`); taken.add(q); return q; };
function save(f, r) {
  const name = opt.out ? r.name : r.name.replace(/(\.[^.]+)?$/, (e) => `-small${e}`), to = freeName(join(opt.out ? resolve(opt.out) : dirname(f.file), name));
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, r.bytes);
  return to;
}

const out = [];
let short = false, failed = false;
const problem = (file, e) => { failed = true; wipe(); out.push({ file: show(file), status: 'failed', code: e.code ?? 'error', message: e.message }); if (!opt.json) console.log(`\n${bold(show(file))}  ${red('not done')}\n  ${e.message}${e.code === 'signed' || e.code === 'restricted' ? '\n  To do it anyway, add --anyway and keep the original.' : e.code === 'locked' && /PDF/.test(e.message) ? '\n  If you know the password, add --password and the word.' : ''}`); if (process.env.DEBUG) console.error(e); };

function told(f, r) {
  wipe();
  if (r.status === 'closest') short = true;
  const to = r.status === 'already' || r.untouched ? null : save(f, r), pages = r.raw?.check?.bad?.size ? [...r.raw.check.bad].map((x) => x + 1) : undefined;
  out.push({ file: show(f.file), status: r.status, kind: r.kind, type: r.type, before: r.before, after: r.after, max: limit.max, min: limit.min, saved: to ? show(to) : null, looks: verdict(r), likeness: +r.like.toFixed(4), notes: r.notes, checkPages: pages });
  if (opt.json) return;
  const size = `${formatSize(r.before)} ${dim('to')} ${bold(formatSize(r.after))}`;
  console.log(`\n${bold(show(f.file))}  ${r.status === 'already' ? formatSize(r.before) : size}  ${r.status === 'closest' ? red(limit.min && r.after < limit.min ? `smaller than ${formatSize(limit.min)}` : `as close as it gets to ${formatSize(limit.max)}`) : limit.max && !opt.together ? green(`fits ${formatSize(limit.max)}`) : r.status === 'already' ? '' : green(`${Math.round((1 - r.after / r.before) * 100)}% smaller`)}`);
  console.log(`  ${verdict(r)}`);
  for (const n of r.notes) console.log(dim(`  ${plain(n)}`));
  if (to) console.log(`  Saved as ${bold(show(to))}`);
}

function report(f, w) {
  wipe();
  if (opt.json) { out.push({ file: show(f.file), ...w }); return; }
  console.log(`\n${bold(show(f.file))}  ${formatSize(w.size)}  ${dim([w.label, ...w.facts].join(', '))}`);
  if (w.headline) console.log(`  ${plain(w.headline)}`);
  if (w.parts.length > 1) {
    console.log();
    const wide = Math.max(...w.parts.map((p) => p.name.length));
    for (const p of w.parts) console.log(`  ${hot('█'.repeat(Math.max(1, Math.round((p.size / w.size) * 28))).padEnd(28))} ${formatSize(p.size).padStart(8)}  ${p.name.padEnd(wide)}  ${dim(p.note ?? '')}`);
  }
  if (w.big.length > 1) {
    console.log(`\n  Biggest things inside`);
    const top = w.big.slice(0, 5), wide = Math.min(44, Math.max(...top.map((p) => plain(p.name).length)));
    for (const p of top) console.log(`  ${formatSize(p.size).padStart(8)}  ${plain(p.name).slice(0, 60).padEnd(wide)}  ${dim(p.note ?? '')}`);
  }
}

const pool = work ? usePool() : null;
try {
  if (work && opt.together) {
    const list = [];
    for (const p of files) try { list.push(load(p)); } catch (e) { problem(p, e); }
    const all = await shrinkAll(list, { total: limit.max, keep: opt.keep, to: opt.to, anyway: opt.anyway, password: opt.password, onProgress: (p) => progress(p.name)(p) });
    for (const f of all.files) { if (f.error) problem(f.file, f.error); else if (f.result && f.result.after < f.size) told(f, f.result); else told(f, { status: 'already', kind: '', type: '', bytes: f.bytes, name: f.name, before: f.size, after: f.size, notes: [], like: 1, level: 0 }); }
    if (!all.fits) short = true;
    if (!opt.json) console.log(`\n${files.length} files, ${formatSize(all.before)} ${dim('to')} ${bold(formatSize(all.after))}  ${all.fits ? green(`together they fit ${formatSize(limit.max)}`) : red(`as close as they get to ${formatSize(limit.max)}`)}`);
  } else for (const p of files) {
    try {
      const f = load(p), more = { name: f.name, path: f.path, size: f.size, password: opt.password };
      if (work) told(f, await shrink(f.bytes, { ...more, ...limit, to: opt.to, keep: opt.keep, anyway: opt.anyway, onProgress: progress(f.name) })); else report(f, await explain(f.bytes, more));
    } catch (e) { problem(p, e); }
  }
} finally { pool?.close(); }
if (opt.json) console.log(JSON.stringify(out, null, 2));
else if (!work && out.length === 0 && files.length && !failed) console.log(`\nTo make ${files.length > 1 ? 'them' : 'it'} fit, add the limit: ${bold(`toochonky ${words.map(quote).join(' ')} 2mb`)}`);
process.exitCode = failed ? 2 : short ? 1 : 0;
