// Offline-Hilfe für tools.dombuzz.ch: Seiten werden beim Besuch gemerkt und laufen danach auch ohne Netz.
// Strategie: zuerst Netz, immer frisch beim Server nachgefragt (damit Änderungen sofort da sind), bei Fehler oder langsamem Netz die gemerkte Version.
// Nur Seiten und Dateien von tools.dombuzz.ch; Anfragen an den Worker (Likes, Statistik) laufen nie darüber.
const CACHE = 'dbz-4ca0597';
const CORE = ['/', '/theme.js', '/motion.js', '/shader.js', '/gen.js', '/topbar.js', '/eggs.js', '/like.js', '/i18n/i18n.js', '/apple-touch-icon.png', '/audio-recorder', '/Resizer2000', '/far169.js', '/srt2ttml', '/info', '/Plan', '/vendor/pdfjs/pdf.min.js', '/vendor/pdfjs/pdf.worker.min.js'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(CORE.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
// Gelöscht werden nur alte eigene Fassungen («dbz-…»). Andere Speicher bleiben, z. B. die Sprachmodelle von «Tun» (bis 330 MB).
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('dbz-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Mehrere Rechenkerne für WebAssembly erlaubt der Browser nur mit zwei Kopfzeilen, die GitHub Pages nicht setzen kann.
// Nur für «Tun» (Texterkennung): auf anderen Seiten würden sie fremde Bilder, Karten und Iframes ohne Freigabe sperren.
// ffmpeg läuft in einem eigenen Worker und braucht die Kopfzeile darum auch.
const ISO = /^\/lab\/tun(\.html)?$|^\/vendor\/ffmpeg\/.+\.js$/;
function isolate(path, res) {
  if (!res.ok || !ISO.test(path)) return res;
  const h = new Headers(res.headers); h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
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
      return isolate(u.pathname, res);
    } catch (err) {
      if (hit) return isolate(u.pathname, hit);
      if (r.mode === 'navigate') { const home = await cache.match('/'); if (home) return home; }
      throw err;
    }
  })());
});
