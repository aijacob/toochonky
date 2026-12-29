// Builds everything that ships: the web page (docs/), the single-file page, and the npm package (dist/).
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url)), read = (p) => readFileSync(at(p)), text = (p) => readFileSync(at(p), 'utf8').replaceAll('\r\n', '\n'), kb = (n) => `${Math.round(n / 1000)} KB`;
const pkg = JSON.parse(text('package.json'));
const CODECS = {
  mozjpeg_enc: '@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm', mozjpeg_dec: '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm',
  webp_enc: '@jsquash/webp/codec/enc/webp_enc_simd.wasm', webp_dec: '@jsquash/webp/codec/dec/webp_dec.wasm',
  pdfium: '@embedpdf/pdfium/dist/pdfium.wasm', libheif: 'libheif-js/libheif-wasm/libheif.wasm',
};
const NODE = ['node:*', 'module', 'fs', 'path', 'url', 'crypto', 'worker_threads', 'perf_hooks'];
const bundle = async (options) => (await build({ bundle: true, minify: true, write: false, legalComments: 'none', logLevel: 'warning', ...options })).outputFiles[0].text;
const web = (entry, define = {}) => bundle({ entryPoints: [at(entry)], format: 'iife', target: ['chrome111', 'firefox114', 'safari16.4'], external: NODE, define: { 'import.meta.url': '"https://toochonky.invalid/"', ...define } });

// ---------- codecs ----------
// Every version of zlib packs a little differently. Packed codecs that still hold the right thing are kept, so the build is the same everywhere
const raw = Object.fromEntries(Object.entries(CODECS).map(([name, path]) => [name, read(`node_modules/${path}`)]));
const pack = (name) => { try { const old = read(`docs/codecs/${name}.gz`); if (gunzipSync(old).equals(raw[name])) return old; } catch { /* first build */ } return gzipSync(raw[name], { level: 9 }); };
const packed = Object.fromEntries(Object.keys(CODECS).map((name) => [name, pack(name)]));
const [worker, media, css] = await Promise.all([web('web/worker.js'), web('web/media.js'), bundle({ entryPoints: [at('web/style.css')], loader: { '.woff2': 'dataurl' }, target: ['chrome111', 'firefox114', 'safari16.4'] })]);
const app = await web('web/app.js', { __SINGLE__: 'false', __V__: '""' }); // only to notice changes
const V = createHash('sha256').update(worker).update(media).update(css).update(app).update(text('web/index.html')).update(Buffer.concat(Object.values(raw))).digest('hex').slice(0, 10);

// ---------- pages ----------
const sum = (s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`, safe = (js) => js.replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--');
const URL_ = 'https://aijacob.github.io/toochonky/', icon = `data:image/svg+xml,${encodeURIComponent(text('web/icon.svg').trim())}`;
/** What the page is, in the form search engines and assistants read. The questions come from the page itself. */
function about() {
  const plain = (t) => t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim(), html = text('web/index.html'), asked = [...html.matchAll(/<details><summary>(.*?)<\/summary><p>(.*?)<\/p><\/details>/g)];
  const me = { '@type': 'Person', name: 'Athul Iyju Jacob', url: 'https://athuliyjujacob.com' };
  return { '@context': 'https://schema.org', '@graph': [
    { '@type': 'WebApplication', name: 'toochonky', url: URL_, image: `${URL_}social.png`, description: html.match(/name="description" content="([^"]*)"/)[1], applicationCategory: 'UtilitiesApplication', operatingSystem: 'Any', browserRequirements: 'Chrome, Edge, Firefox or Safari', isAccessibleForFree: true, softwareVersion: pkg.version, license: 'https://www.apache.org/licenses/LICENSE-2.0', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, featureList: ['Compress PDF to an exact size', 'Reduce PowerPoint, Word and Excel file size', 'Compress JPG, PNG, WebP and HEIC photos', 'Compress GIF and video', 'Works offline, nothing is uploaded'], sameAs: ['https://github.com/aijacob/toochonky'], author: me },
    { '@type': 'FAQPage', mainEntity: asked.map(([, q, a]) => ({ '@type': 'Question', name: plain(q), acceptedAnswer: { '@type': 'Answer', text: plain(a) } })) },
  ] };
}
async function page(single) {
  const js = safe(await web('web/app.js', { __SINGLE__: String(single), __V__: JSON.stringify(V) })), parts = single ? [['worker', safe(worker)], ['media', safe(media)], ...Object.entries(packed).map(([n, z]) => [n, z.toString('base64')])] : [];
  const policy = ["default-src 'none'", `script-src ${sum(js)} ${single ? '' : "'self' "}blob: 'wasm-unsafe-eval'`, `style-src ${sum(css)}`, `worker-src blob:${single ? '' : " 'self'"}`, `connect-src ${single ? "'none'" : "'self'"}`, 'img-src data: blob:' + (single ? '' : " 'self'"), 'media-src blob:', 'font-src data:', "base-uri 'none'", "form-action 'none'", ...(single ? [] : ["manifest-src 'self'"])].join('; ');
  const head = [`<meta http-equiv="Content-Security-Policy" content="${policy}">`, '<meta name="referrer" content="no-referrer">', '<meta name="theme-color" content="#ffb3c7" media="(prefers-color-scheme: light)">', '<meta name="theme-color" content="#360419" media="(prefers-color-scheme: dark)">', `<link rel="icon" href="${icon}">`,
    ...(single ? [] : ['<link rel="manifest" href="manifest.webmanifest">', '<link rel="apple-touch-icon" href="icon-192.png">', `<link rel="canonical" href="${URL_}">`, `<meta property="og:title" content="toochonky: make any file fit the upload limit">`, '<meta property="og:description" content="Compress a PDF, PowerPoint, photo, GIF or video to the exact size you need. Free, and nothing is uploaded.">', '<meta property="og:site_name" content="toochonky">', '<meta property="og:type" content="website">', `<meta property="og:url" content="${URL_}">`, `<meta property="og:image" content="${URL_}social.png">`, '<meta property="og:image:width" content="1280">', '<meta property="og:image:height" content="640">', '<meta property="og:image:alt" content="toochonky turns 6.61 MB into 963 KB">', '<meta name="twitter:card" content="summary_large_image">', `<script type="application/ld+json">${safe(JSON.stringify(about()))}</script>`])].join('\n');
  const notice = '<!--\ntoochonky, https://github.com/aijacob/toochonky, Apache 2.0 licence. Contains open-source parts, listed with their licences\nin https://github.com/aijacob/toochonky/blob/main/THIRD-PARTY.md\n-->\n';
  return text('web/index.html').replace('<!doctype html>\n', () => `<!doctype html>\n${notice}`).replace('<!--head-->', () => head).replace('/*css*/', () => css).replace('<!--script-->', () => `${parts.map(([n, t]) => `<script type="text/plain" id="part-${n}">${t}</script>`).join('\n')}\n<script>${js}</script>`);
}
mkdirSync(at('docs/codecs'), { recursive: true });
rmSync(at('dist'), { recursive: true, force: true });
mkdirSync(at('dist/codecs'), { recursive: true });
const hosted = await page(false), single = await page(true);
writeFileSync(at('docs/index.html'), hosted); writeFileSync(at('docs/worker.js'), worker); writeFileSync(at('docs/media.js'), media);
writeFileSync(at('docs/sw.js'), text('web/sw.js').replace('__V__', V)); writeFileSync(at('docs/manifest.webmanifest'), text('web/manifest.webmanifest')); writeFileSync(at('docs/.nojekyll'), '');
writeFileSync(at('docs/llms.txt'), text('web/llms.txt')); writeFileSync(at('docs/sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${URL_}</loc></url></urlset>\n`);
writeFileSync(at('dist/toochonky.html'), single);

// ---------- npm package: the command, the Node library, and the browser part ----------
await build({ entryPoints: { cli: at('bin/toochonky.js'), index: at('src/lib.js'), 'node-worker': at('src/node-worker.js') }, outdir: at('dist'), bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node20', minify: true, legalComments: 'none', logLevel: 'warning', chunkNames: 'part-[hash]', banner: { js: "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fp } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url), __filename = __fp(import.meta.url), __dirname = __dn(__filename);" } });
const base = { __BASE__: JSON.stringify(`https://cdn.jsdelivr.net/npm/toochonky@${pkg.version}/dist/`) }, modern = { target: ['chrome111', 'firefox114', 'safari16.4'], define: base };
writeFileSync(at('dist/fit.js'), await bundle({ entryPoints: [at('web/fit.js')], format: 'iife', ...modern }));
writeFileSync(at('dist/browser.js'), await bundle({ entryPoints: [at('web/browser.js')], format: 'esm', ...modern }));
writeFileSync(at('dist/worker.js'), worker); writeFileSync(at('dist/media.js'), media);
for (const [n, z] of Object.entries(packed)) { writeFileSync(at(`docs/codecs/${n}.gz`), z); writeFileSync(at(`dist/codecs/${n}.gz`), z); }
console.log(`page ${kb(hosted.length)} (${kb(gzipSync(hosted).length)} on the wire), worker ${kb(gzipSync(worker).length)}, video part ${kb(gzipSync(media).length)}, single file ${kb(single.length)}, version ${V}`);
