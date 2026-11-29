/* Onda service worker: app disponible sin conexión */
const V = 'onda-v7';
const SHELL = ['./', 'index.html', 'styles.css?v=7', 'app.js?v=7', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/favicon.svg'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('onda-') && ![V, 'onda-img', 'onda-api', 'onda-font'].includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
async function trim(name, max) {
  const c = await caches.open(name); const ks = await c.keys();
  for (let i = 0; i < ks.length - max; i++) await c.delete(ks[i]);
}
async function swr(req, name, max) {
  const c = await caches.open(name);
  const hit = await c.match(req);
  const net = fetch(req).then(r => { if (r && (r.ok || r.type === 'opaque')) { c.put(req, r.clone()); trim(name, max); } return r; }).catch(() => hit);
  return hit || net;
}
async function netFirst(req, name, max) {
  const c = await caches.open(name);
  try {
    const r = await fetch(req);
    if (r.ok) { c.put(req, r.clone()); trim(name, max); }
    return r;
  } catch (e) {
    const hit = await c.match(req);
    if (hit) return hit;
    throw e;
  }
}
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const u = new URL(req.url);
  if (u.origin === location.origin) {
    if (req.mode === 'navigate') { e.respondWith(netFirst(req, V, 50).catch(() => caches.match('index.html'))); return; }
    e.respondWith(netFirst(req, V, 50)); return;
  }
  if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') { e.respondWith(swr(req, 'onda-font', 30)); return; }
  if (u.hostname === 'archive.org' && u.pathname.startsWith('/services/img/')) { e.respondWith(swr(req, 'onda-img', 400)); return; }
  if (u.hostname.endsWith('.mzstatic.com')) { e.respondWith(swr(req, 'onda-img', 400)); return; }
  if (u.hostname === 'itunes.apple.com') { e.respondWith(netFirst(req, 'onda-api', 150)); return; }
  if (u.hostname === 'archive.org' && (u.pathname.startsWith('/metadata/') || u.pathname.startsWith('/advancedsearch'))) { e.respondWith(netFirst(req, 'onda-api', 150)); return; }
  // el audio y las radios van directos a la red
});
