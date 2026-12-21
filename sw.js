// Offline-Hilfe für tools.dombuzz.ch: Seiten werden beim Besuch gemerkt und laufen danach auch ohne Netz.
// Strategie: zuerst Netz, immer frisch beim Server nachgefragt (damit Änderungen sofort da sind), bei Fehler oder langsamem Netz die gemerkte Version.
// Nur Seiten und Dateien von tools.dombuzz.ch; Anfragen an den Worker (Likes, Statistik) laufen nie darüber.
const CACHE = 'dbz-54af4ce';
const CORE = ['/', '/theme.js', '/motion.js', '/shader.js', '/gen.js', '/topbar.js', '/eggs.js', '/like.js', '/i18n/i18n.js', '/apple-touch-icon.png', '/audio-recorder', '/Resizer2000', '/far169.js', '/srt2ttml', '/info', '/Plan', '/vendor/pdfjs/pdf.min.js', '/vendor/pdfjs/pdf.worker.min.js'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(CORE.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || u.pathname === '/sw.js') return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE), hit = await cache.match(r, { ignoreSearch: true });
    try {
      const ctl = new AbortController(), t = hit ? setTimeout(() => ctl.abort(), 4000) : 0;
      // cache: 'no-cache' fragt immer beim Server nach (nur 304, wenn unverändert) – sonst liefert der Browser bis zu 10 Min. alte Dateien
      const res = await fetch(r, { signal: ctl.signal, cache: 'no-cache' }); clearTimeout(t);
      if (res.ok && res.type === 'basic') cache.put(r, res.clone());
      return res;
    } catch (err) {
      if (hit) return hit;
      if (r.mode === 'navigate') { const home = await cache.match('/'); if (home) return home; }
      throw err;
    }
  })());
});
