// Keeps the page working without internet, and receives files shared from other apps on a phone.
const V = '3023f9c69e', KEEP = `toochonky-${V}`, FILES = ['./', `worker.js?v=${V}`, 'manifest.webmanifest', 'icon-192.png', 'samples/deck.jpg', 'samples/scan.jpg'];

self.addEventListener('install', (e) => e.waitUntil(caches.open(KEEP).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((all) => Promise.all(all.filter((k) => k.startsWith('toochonky-') && k !== KEEP && k !== 'toochonky-shared').map((k) => caches.delete(k)))).then(() => self.clients.claim())));

async function shared(request) {
  const files = (await request.formData()).getAll('files').filter((f) => f.size), box = await caches.open('toochonky-shared');
  for (const k of await box.keys()) await box.delete(k);
  await Promise.all(files.map((f, i) => box.put(`shared-${i}`, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name) } }))));
  return Response.redirect('./?shared', 303);
}
/** Parts carry their version in the address, so a stored one is always right. Stored completely before it is handed over. */
async function part(request) {
  const box = await caches.open(KEEP), hit = await box.match(request);
  if (hit) return hit;
  const r = await fetch(request);
  if (r.ok) await box.put(request, r.clone()).catch(() => {}); // a full disk must not stop the work
  return r;
}

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  if (e.request.method === 'POST') { e.respondWith(shared(e.request)); return; }
  if (e.request.method !== 'GET') return;
  if (u.searchParams.get('v') === V) e.respondWith(part(e.request));
  else if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(() => caches.match('./')));
  else e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
