// Clicks through the page like a person would. Needs Playwright: npm install --no-save playwright
// Run with: node test/browser/click.mjs
// To test video too: CLIP=some.mp4 node test/browser/click.mjs /path/to/chrome (the open-source build has no H.264)
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Zip } from '../../src/zip.js';
import { parseSize } from '../../src/size.js';

let pw;
for (const from of [import.meta.url, `file://${process.env.PLAYWRIGHT_FROM ?? '/usr/lib/node_modules/'}`]) try { pw = createRequire(from)('playwright'); break; } catch { /* try the next place */ }
if (!pw) { console.error('Playwright is missing. Run: npm install --no-save playwright'); process.exit(1); }

const root = fileURLToPath(new URL('../../docs/', import.meta.url)), files = fileURLToPath(new URL('../files/', import.meta.url)), TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.css': 'text/css' };
const server = createServer(async (q, s) => { try { let p = decodeURIComponent(new URL(q.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'; const b = await readFile(join(root, p)); s.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }); s.end(b); } catch { s.writeHead(404); s.end(); } });
await new Promise((ok) => server.listen(0, ok));
const home = `http://localhost:${server.address().port}/`, browser = await pw.chromium.launch(process.argv[2] ? { executablePath: process.argv[2] } : {});
const problems = [], strangers = [];

async function open(options = {}, url = home) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, ...options })).newPage();
  page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('request', (r) => { if (!/^(blob|data|file):/.test(r.url()) && !r.url().startsWith(home)) strangers.push(r.url()); });
  await page.goto(url);
  return page;
}
const done = (p) => p.waitForFunction(() => { const c = document.documentElement.classList; return c.contains('work') && !c.contains('busy'); }, null, { timeout: 180000 }).then(() => p.waitForTimeout(1300));
const pick = async (p, ...names) => { await p.setInputFiles('.drop input', names.map((n) => (n.includes('/') ? n : join(files, n)))); await done(p); };
const limit = async (p, text) => { await p.fill('#limit', text); await p.press('#limit', 'Enter'); };
const saved = async (p, button) => { const [d] = await Promise.all([p.waitForEvent('download'), p.click(button)]); return { name: d.suggestedFilename(), bytes: new Uint8Array(readFileSync(await d.path())) }; };
const only = process.env.ONLY, step = async (name, fn) => { if (only && !name.includes(only)) return; const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };

try {
  await step('nothing sticks out sideways, from small phones to big screens', async () => {
    for (const width of [320, 390, 768, 1080, 1440, 2200]) { const p = await open({ viewport: { width, height: 800 } }); assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width} px`); await p.context().close(); }
  });

  await step('the sample deck: squeezed, compared, saved', async () => {
    const p = await open(); await p.click('.try >> nth=0'); await done(p);
    assert.match(await p.textContent('.weight'), /^\d+ KB$/); assert.ok(await p.evaluate(() => document.documentElement.classList.contains('fits')));
    // The bar has to say the same as the list under it, and both the same as the big number
    const was = readFileSync(join(root, 'samples/old-port-office-refit.pptx')).length, seen = await p.evaluate(() => { const bar = document.querySelector('.bar'); return { bar: [...bar.children].map((s) => [s.what, s.getBoundingClientRect().width / bar.clientWidth]), list: [...document.querySelectorAll('.parts li')].filter((l) => l.offsetWidth).map((l) => [l.what, l.lastChild.textContent]), all: document.querySelector('.weight').textContent }; });
    assert.ok(seen.list.length > 1); for (const [name, size] of seen.list) { const drawn = seen.bar.find(([n]) => n === name)?.[1] ?? 0; assert.notEqual(size, '0 B'); assert.ok(Math.abs(drawn - parseSize(size).max / was) < 0.004, `${name}: ${size}, drawn as ${Math.round(drawn * was)}`); }
    assert.ok(Math.abs(seen.bar.reduce((a, [, w]) => a + w, 0) - parseSize(seen.all).max / was) < 0.004);
    assert.equal(await p.locator('.cmp img').count(), 2); assert.match(await p.textContent('.cmp .steps'), /Picture on slide/);
    await p.click('.cmp button[aria-label="Next"]'); await p.click('.cmp .zoom'); await p.waitForFunction(() => document.querySelector('.cmp .layers').offsetWidth > document.querySelector('.cmp .view').offsetWidth, null, { timeout: 10000 });
    const f = await saved(p, '.now a.button'); assert.equal(f.name, 'old-port-office-refit-small.pptx'); assert.ok(f.bytes.length <= 1e6); assert.ok(Zip.read(f.bytes).has('ppt/presentation.xml'));
    await limit(p, '400 KB'); await p.waitForFunction(() => document.documentElement.classList.contains('busy')); await done(p);
    assert.ok((await saved(p, '.now a.button')).bytes.length <= 4e5, 'a new limit starts over by itself');
    await p.click('text=Start over'); await p.waitForSelector('.drop'); await p.context().close();
  });

  await step('a scan: the slider moves with mouse and keyboard', async () => {
    const p = await open(); await p.click('.try >> nth=1'); await done(p);
    await p.waitForSelector('.cmp canvas'); const x = () => p.evaluate(() => parseFloat(document.querySelector('.cmp .line').style.left)), a = await x();
    await p.locator('.cmp .view').scrollIntoViewIfNeeded(); await p.waitForTimeout(400); const b = await p.locator('.cmp .view').boundingBox(); await p.mouse.move(b.x + b.width / 2, b.y + 60); await p.mouse.down(); await p.mouse.move(b.x + b.width * 0.2, b.y + 60); await p.mouse.up();
    const c = await x(); assert.ok(c < a - 50); await p.focus('.cmp input[type=range]'); await p.keyboard.press('End'); assert.ok(await x() > c + 100); await p.context().close();
  });

  await step('locked, restricted and signed PDFs ask first', async () => {
    const p = await open(); await limit(p, '700 B'); await pick(p, 'password.pdf');
    assert.match(await p.textContent('.said'), /needs a password/); await p.fill('.word input', 'nope'); await p.press('.word input', 'Enter'); await done(p); assert.match(await p.textContent('.said'), /does not open/);
    await p.fill('.word input', 'sesame'); await p.press('.word input', 'Enter'); await done(p); assert.match(await p.textContent('.notes'), /has no password/);
    for (const [name, text] of [['restricted.pdf', /blocked changes/], ['signed.pdf', /digital signature/]]) { await p.click('text=Start over'); await pick(p, name); assert.match(await p.textContent('.said'), text); await p.click('text=Shrink it anyway'); await done(p); assert.ok(await p.locator('.now a.button').count()); }
    await p.context().close();
  });

  await step('several files, each or together, in one zip', async () => {
    const p = await open(); await limit(p, '100 KB'); await pick(p, 'turned.jpg', 'cutout.png', 'photo.webp', 'photo.heic');
    assert.equal(await p.locator('.list li').count(), 4); const z = Zip.read((await saved(p, 'text=Download all')).bytes); assert.equal(z.names().length, 4); for (const n of z.names()) assert.ok(z.get(n).length <= 1e5, n);
    await p.click('text=Look >> nth=0'); await p.waitForSelector('.cmp img'); await p.click('text=Back to all files');
    await limit(p, '200 KB'); await p.waitForFunction(() => document.documentElement.classList.contains('busy')); await done(p); await p.click('text=Together under 200 KB'); await p.waitForFunction(() => document.documentElement.classList.contains('busy')); await done(p);
    const all = Zip.read((await saved(p, 'text=Download all')).bytes); assert.ok(all.names().reduce((a, n) => a + all.get(n).length, 0) <= 2e5); await p.context().close();
  });

  await step('what fits is left alone, unless asked', async () => {
    const p = await open(); await limit(p, '2 MB'); await pick(p, 'cutout.png'); assert.match(await p.textContent('.said'), /already fits/);
    await p.click('text=Make it smaller anyway'); await p.waitForFunction(() => document.documentElement.classList.contains('busy')); await done(p); assert.ok((await saved(p, '.now a.button')).bytes.length < 6e5); await p.context().close();
  });

  await step('dropping and pasting', async () => {
    const p = await open(); await limit(p, '30 KB'); const b64 = readFileSync(join(files, 'screen.png')).toString('base64');
    await p.evaluate((b) => { const t = new DataTransfer(); t.items.add(new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], 'dropped.png')); for (const type of ['dragenter', 'dragover', 'drop']) document.querySelector('.stage').dispatchEvent(new DragEvent(type, { dataTransfer: t, bubbles: true, cancelable: true })); }, b64); await done(p); assert.match(await p.textContent('.name'), /dropped\.png/);
    await p.evaluate((b) => { const t = new DataTransfer(); t.items.add(new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], 'image.png', { type: 'image/png' })); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: t, bubbles: true })); }, b64); await done(p); assert.match(await p.textContent('.name'), /screenshot\.png/); await p.context().close();
  });

  await step('a lost connection is said out loud', async () => {
    const p = await open(); const before = problems.length; await limit(p, '100 KB'); await p.context().setOffline(true); await pick(p, 'jpeg2000.pdf');
    assert.match(await p.textContent('.said'), /could not be loaded/); await p.context().setOffline(false); problems.length = before; await limit(p, '90 KB'); await p.waitForFunction(() => document.documentElement.classList.contains('busy')); await done(p); assert.ok(await p.evaluate(() => document.documentElement.classList.contains('fits'))); await p.context().close();
  });

  await step('after one use, the page works without internet', async () => {
    const p = await open(); await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 }); await limit(p, '100 KB'); await pick(p, 'turned.jpg');
    const stored = () => p.evaluate(async () => { let n = 0; for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) if (/codecs\/|media\.js/.test(r.url)) n++; return n; });
    for (let i = 0; await stored() < 7; i++) { assert.ok(i < 100, 'the parts are stored for later'); await p.waitForTimeout(300); }
    await p.context().setOffline(true); await p.reload(); await limit(p, '90 KB'); await pick(p, 'jpeg2000.pdf'); assert.ok(await p.evaluate(() => document.documentElement.classList.contains('fits')), await p.textContent('.now')); await p.context().close();
  });

  await step('files shared from another app arrive', async () => { // Android sends them as a form to the address in the manifest
    const p = await open(); await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 }); await limit(p, '40 KB'); const b64 = readFileSync(join(files, 'screen.png')).toString('base64');
    const to = await p.evaluate(async (b) => { const f = new FormData(); f.append('files', new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], 'Résumé 1.png', { type: 'image/png' })); const { share_target: t } = await (await fetch('manifest.webmanifest')).json(); return (await fetch(t.action, { method: t.method, body: f })).url; }, b64);
    await p.goto(to); await done(p); assert.match(await p.textContent('.name'), /Résumé 1\.png/); assert.ok(!p.url().includes('shared')); await p.context().close();
  });

  await step('the single file works from disk, without internet', async () => {
    const p = await open({ offline: true }, pathToFileURL(fileURLToPath(new URL('../../dist/toochonky.html', import.meta.url))).href); await limit(p, '100 KB');
    await pick(p, join(root, 'samples/signed-contract-scan.pdf').replaceAll('\\', '/')); assert.ok(await p.evaluate(() => document.documentElement.classList.contains('fits')));
    if (process.argv[2]) { await p.click('text=Start over'); await pick(p, process.env.CLIP); await p.waitForFunction(() => document.querySelector('.cmp video')?.readyState > 0, null, { timeout: 20000 }); }
    await p.context().close();
  });

  assert.deepEqual(problems, []); assert.deepEqual(strangers, [], 'the page never talks to another server');
  console.log('all fine, and not one request left this computer');
} catch (e) { console.error(e); if (problems.length) console.error('page said:', problems); process.exitCode = 1; } finally { await browser.close(); server.close(); }
