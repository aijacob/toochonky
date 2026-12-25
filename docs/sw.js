// Keeps the page working without internet, and receives files shared from other apps on a phone.
const V = '5cad35ce8e', KEEP = `toochonky-${V}`, FILES = ['./', `worker.js?v=${V}`, 'manifest.webmanifest', 'icon-192.png'];

self.addEventListener('install', (e) => e.waitUntil(caches.open(KEEP).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((all) => Promise.all(all.filter((k) => k.startsWith('toochonky-') && k !== KEEP && k !== 'toochonky-shared').map((k) => caches.delete(k)))).then(() => self.clients.claim())));

async function shared(request) {
  const files = (await request.formData()).getAll('files').filter((f) => f.size), box = await caches.open('toochonky-shared');
  for (const k of await box.keys()) await box.delete(k);
  await Promise.all(files.map((f, i) => box.put(`shared-${i}`, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name) } }))));
  return Response.redirect('./?shared', 303);
}
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  if (e.request.method === 'POST') { e.respondWith(shared(e.request)); return; }
  if (e.request.method !== 'GET') return;
  if (u.searchParams.get('v') === V) e.respondWith(caches.match(e.request).then((hit) => hit ?? fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(KEEP).then((c) => c.put(e.request, copy)); } return r; })));
  else if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(() => caches.match('./')));
  else e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
