// Cloudflare Worker für Likes und Nutzungen auf tools.dombuzz.ch
// Frage auf den Tool-Seiten: «Ha quest tool simplifitgà tia lavur?»
// Jeder Klick zählt (unlimitiert). Gespeichert wird nur: Tool-Name, Zeitpunkt, Anzahl.
//
// Voraussetzung: D1-Datenbank als Binding «DB» mit diesen Tabellen:
//   CREATE TABLE likes (tool TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, updated TEXT);
//   CREATE TABLE clicks (tool TEXT NOT NULL, ts TEXT NOT NULL);
//   CREATE INDEX clicks_ts ON clicks (ts);
//   CREATE TABLE uses (tool TEXT NOT NULL, ts TEXT NOT NULL);
//   CREATE INDEX uses_ts ON uses (ts);
//
// Schnittstelle:
//   GET  /likes                 -> {"Resizer2000": 14, ...}            (Total pro Tool)
//   POST /like/Resizer2000      -> {"tool": "Resizer2000", "count": 15}
//   POST /use/Resizer2000?c=<Zufalls-ID> -> {"ok": true}   (Tool hat ein Resultat geliefert: Download, Kopie …)
//   POST /view/social?...&b=soA|soT|labA|soK|soS|soU|soN|soH|soR|soG|soV|soF|soL|soW|gen|off|rnd (rnd = Zufallsmodus; gewählter Hintergrund-Shader; Spalte views.shader, Auswertung in /stats als shaders = {Variante: {count, users}})
//   POST /view/Resizer2000?t=light|dark&c=<Zufalls-ID> -> {"ok": true}   (Seite wurde aufgerufen; Tabelle «views» legt der Worker selbst an; c = anonyme Kennung pro Browser)
//   (geschützt: /ranking, /hourly, /usage, /insights, /export nur mit Authorization: Bearer <FEEDBACK_PASSWORD>; öffentlich: GET /top?range=month|30d|all|week|today, inkl. views pro Tool)
//   GET  /ranking?range=all     -> Rangliste: all | today | week | 30d | month | lastmonth | YYYY-MM (Kalendermonat, UTC) (optional &scope=main|lab)
//                                  {range, from, to, total, items:[Likes], usesTotal, uses:[{tool, name, count, likes}]}
//                                  uses = Nutzungen pro Tool mit Anzeigename, Herzen (likes) und Besuchern (users = verschiedene Browser-Kennungen mit mindestens einer Nutzung) im selben Zeitraum,
//                                  sortiert nach Nutzungen, dann Likes, dann Name (wie /stats)
//                                  daily=1 -> zusätzlich daily:[{day, tool, uses, likes, views}] (Rohdaten pro Tag)
//                                  favs = {tool: ☆ gesetzt im Zeitraum}, favsNow = {tool: aktuell markiert}, favsTotal
//                                  views = {tool: Seitenaufrufe}, viewsTotal = Summe, themes = {light, dark, unknown} Aufrufe nach Darstellung (nur für /stats),
//                                  clients = Anzahl verschiedener Besucher (Kennungen) im Zeitraum, gesamt über alle Tools (nur für /stats; erst ab Einführung der Kennung)
//                                  returning = davon an mindestens zwei verschiedenen Tagen (UTC) da; usingClients = Besucher mit mindestens einer Nutzung;
//                                  usesPerClient = Nutzungen pro nutzendem Besucher (Durchschnitt)

const ALLOWED_ORIGINS = ['https://tools.dombuzz.ch'];
const TOOL_NAME = /^[A-Za-z0-9_-]{1,40}$/;
// Anzeigenamen (für Widgets); unbekannte Tools erscheinen mit ihrer Kennung
const NAMES = { 'info': 'Infus & datas', 'random': 'Random (fund or d’ina cifra)',
  'rtr-picture': 'RTR Picture-downloader', 'visual': 'Magazin / Il di', 'social': 'Social (survista)', 'play': 'Play+ (survista)', 'play-images': 'Play+ · Images', 'maletgs': 'Elavurar maletgs', 'Resizer2000': 'Resizer 2000',
  'Plan': 'Plans da teams', 'persunal': 'Persunal', 'segnapaginas': 'Segnapaginas', 'artitgel': "Links d'artitgels", 'revistas': 'Revista da l’onn', 'previstas': 'Prevista da l’onn', 'artitgel-challenge': 'Artitgel-challenge', 'audio-recorder': 'Audio-Recorder', 'srt2ttml': 'SRT → TTML', 'studio': 'Subtitle Studio', 'social-verticals': 'Social · Verticals',
  'data': 'Memorisar grafica Datawrapper', 'votaziuns': 'Graficas dumengias da votaziuns', 'avis-votelec': 'Avis sin votaziuns ed elecziuns', 'votEmbed': 'Chartas embed (VeWork)', 'tschertga': 'Tschertga rtr.ch',
  'lab-csv': 'CSV-Analisa', 'lab-plan2geo': 'Plan → GeoJSON', 'lab-idioms': 'Pleds en ils idioms',
  'lab-hoehenprofil': 'Höhenprofil', 'lab-hockey': 'Hockey regiunal', sportregiunal: 'Sport regiunal', 'lab-download': 'Telechargiar dal Play RTR', 'lab-mov': 'PNG → MOV', 'lab-tagl': 'Tagl', 'lab-tun': 'Tun',
  'lab-chat-generator': 'Chat-Generator', 'lab-reels': 'Reels', 'lab-surselvavotings': 'Surselvavotings', 'lab-textvotaziuns': 'Text votaziuns', 'lab-social2': 'Social2 (früher)', 'lab-viadi': 'Viadi istoric cun Swisstopo',
  'social-profil': 'Social · Profil', 'social-newsdaldi': 'Social · News dal di', 'social-novitads': 'Social · News dal di', 'social-mument': 'Social · #mument', 'social-quote': 'Social · Quote solo', 'social-breaking': 'Social · Breaking News',
  'social-dumonda': 'Social · Dumonda da l’emna', 'social-cifra': 'Social · Cifra da l’emna', 'social-focus': 'Social · Focus', 'social-clic': 'Social · Clic', 'social-diala': 'Social · Diala', 'social-lashow': 'Social · La show', 'social-novitad': 'Social · Novitad', 'social-pled': 'Social · Pled da l’emna', 'social-thumbnail': 'Social · Thumbnail',
};

// Mehrere Seiten unter einer Kennung zusammenzählen (Rohdaten bleiben pro Seite gespeichert)
// «Plans da teams»: neue Seite /Plan und die früheren Einzelseiten (Newsdesk, Radio, Televisiun, On demand, Squadra online)
// «Links d'artitgels»: die frühere Beta-Seite /artitgel-beta zählt zu /artitgel
// «Social»: Übersicht unter /social/; jedes Tool unter /social/<tool> zählt als social-<tool> (eigene Zeile). Früher waren Profil, Novitads dal di und #mument Tabs unter «social»; das frühere Einzeltool /mument und die früheren Lab-Seiten /lab/novitads, /lab/social2 und /lab/profil sind unten zugeordnet
// «Höhenprofil»: die Zahlen der früheren Adresse /lab/profil gehören zu /lab/hoehenprofil
// «Elavurar maletgs»: die Einzeltools im Hintergrund (/colurs, /rotar, /ebenas) und die frühere Adresse /layers zählen zu /maletgs
// «Subtitle Studio»: die früheren Einzeltools /spustar, /cumparegliar und /subs zählen zu /studio
const GROUP = { 'vework-embed': 'votEmbed', PlanOnline: 'Plan', PlanNewsdesk: 'Plan', PlanRadio: 'Plan', PlanTelevisiun: 'Plan', PlanOnDemand: 'Plan', 'artitgel-beta': 'artitgel', mument: 'social-mument', 'lab-novitads': 'social-newsdaldi', 'social-novitads': 'social-newsdaldi', 'lab-profil': 'lab-hoehenprofil', layers: 'maletgs', 'far16-9': 'maletgs', collage: 'maletgs', colurs: 'maletgs', rotar: 'maletgs', ebenas: 'maletgs', spustar: 'studio', cumparegliar: 'studio', subs: 'studio' };
const grp = t => GROUP[t] || t;
// SQL-Ausdruck, der die Roh-Kennung der Seite auf ihre Gruppe abbildet (wie grp, für COUNT(DISTINCT …) über zusammengezählte Seiten)
const GROUP_CASE = 'CASE tool ' + Object.entries(GROUP).map(([k, v]) => `WHEN '${k.replace(/'/g, "''")}' THEN '${v.replace(/'/g, "''")}'`).join(' ') + ' ELSE tool END';
// Geschätzte Zeitersparnis pro Nutzung in Minuten (Dominiks Schätzung vom 12.11.2026: «vorher» minus «mit Tool»).
// Schlüssel = Roh-Kennung der Seite; ohne eigenen Eintrag gilt der Wert der Gruppe (z. B. mument → visual).
// «collage» = Exporte aus dem Tab Collascha in /maletgs (übrige Tabs von maletgs haben keinen Wert).
// Ergänzt am 18.12.2026 (VORSCHLAG von Claude, vorsichtig angesetzt, von Dominik noch zu bestätigen oder anzupassen): übrige produktive Tools.
// maletgs gilt für alle Tabs ausser Collascha (eigener Wert); Social-Vorlagen wie News dal di; lab-* nur, wo ein Lab-Tool schon produktiv genutzt wird.
const SAVED_MIN = { 'rtr-picture': 0.3, 'play-images': 2, visual: 1, mument: 1, 'social-mument': 1, 'social-newsdaldi': 2, Resizer2000: 0.3, collage: 2, data: 2, votaziuns: 3,
  maletgs: 2, artitgel: 1, srt2ttml: 2, studio: 3, Plan: 1, persunal: 1, 'social-verticals': 1, 'avis-votelec': 3, votEmbed: 3, revistas: 3, previstas: 3,
  'social-profil': 2, 'social-quote': 2, 'social-breaking': 2, 'social-dumonda': 2, 'social-cifra': 2, 'social-focus': 2, 'social-clic': 2, 'social-lashow': 2, 'social-novitad': 2, 'social-pled': 2, 'social-thumbnail': 2,
  'lab-hockey': 2, 'lab-textvotaziuns': 3, 'lab-download': 2, 'lab-mov': 3, 'lab-surselvavotings': 3 };
const savedMin = t => SAVED_MIN[t] ?? SAVED_MIN[grp(t)] ?? 0;
// Seiten, die nicht in der Statistik erscheinen (Statistikseite selbst)
const NO_STATS = new Set(['stats', 'votgr', 'lab-vischnanca', 'lab-svizra', 'lab-chartas']);
const NO_STATS_SQL = `tool NOT IN (${[...NO_STATS].map(t => `'${t}'`).join(', ')})`;
// Modus test: Einträge eines Geräts (cid) bis zum Zeitpunkt, an dem es den Testmodus zuletzt gemeldet hat, nicht zählen (auch rückwirkend)
const EX = t => `NOT EXISTS (SELECT 1 FROM excl e WHERE e.cid = ${t}.cid AND ${t}.ts <= e.ts)`;
// Seiten, die keine Tools sind (in /statsB-Stundenzahlen ausgelassen)
const OTHER_PAGES = new Set(['index', 'game', 'top-popup', 'top', 'info', 'lab-index', '404', 'planstat']);
const merge = rows => Object.values(rows.filter(r => !NO_STATS.has(r.tool)).reduce((m, r) => {
  const k = grp(r.tool) + (r.day ? '|' + r.day : '');
  (m[k] ||= { ...r, tool: grp(r.tool), count: 0 }).count += r.count; return m;
}, {}));

// Tabelle für Seitenaufrufe bei Bedarf anlegen (einmal pro Worker-Start)
let viewsReady = false; // nur ein Flag, kein Promise: Promises dürfen nicht über Anfragen hinweg geteilt werden
const ensureViews = async env => {
  if (viewsReady) return;
  await env.DB.batch([
  env.DB.prepare('CREATE TABLE IF NOT EXISTS views (tool TEXT NOT NULL, ts TEXT NOT NULL)'),
  env.DB.prepare('CREATE INDEX IF NOT EXISTS views_ts ON views (ts)'),
  env.DB.prepare('CREATE TABLE IF NOT EXISTS favs (tool TEXT NOT NULL, ts TEXT NOT NULL, cid TEXT, added INTEGER NOT NULL)'), // ☆ gesetzt (1) / entfernt (0)
  env.DB.prepare('CREATE TABLE IF NOT EXISTS excl (cid TEXT PRIMARY KEY, ts TEXT NOT NULL)'), // Modus test: Geräte, deren Einträge bis ts nicht zählen
  // Indizes auf dem Zeitstempel: Abfragen für «oz», «quest'emna», «mais actual» lesen nur noch die Zeilen aus dem Zeitraum
  env.DB.prepare('CREATE INDEX IF NOT EXISTS uses_ts ON uses (ts)'),
  env.DB.prepare('CREATE INDEX IF NOT EXISTS clicks_ts ON clicks (ts)'),
  env.DB.prepare('CREATE INDEX IF NOT EXISTS favs_ts ON favs (ts)'),
  env.DB.prepare('CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, r INTEGER NOT NULL DEFAULT 0, w INTEGER NOT NULL DEFAULT 0)'), // gelesene/geschriebene Zeilen pro Tag (UTC)
  env.DB.prepare('CREATE TABLE IF NOT EXISTS cache (k TEXT PRIMARY KEY, ts INTEGER NOT NULL, body TEXT NOT NULL)'), // Zwischenspeicher für /ranking und /hourly
  ]);
  await env.DB.prepare('ALTER TABLE views ADD COLUMN theme TEXT').run().catch(() => {}); // Spalte «theme» (light|dark) nachrüsten; Fehler = schon vorhanden
  await env.DB.prepare('ALTER TABLE views ADD COLUMN tone TEXT').run().catch(() => {}); // Spalte «tone» (soft|normal): Sättigung reduziert?
  await env.DB.prepare('ALTER TABLE views ADD COLUMN shader TEXT').run().catch(() => {}); // Spalte «shader» (soA|soT|labA|off): Hintergrund-Shader auf der Social-Seite
  await env.DB.prepare('ALTER TABLE views ADD COLUMN cid TEXT').run().catch(() => {}); // Spalte «cid» (anonyme Besucher-Kennung) nachrüsten
  await env.DB.prepare('ALTER TABLE uses ADD COLUMN cid TEXT').run().catch(() => {}); // auch bei den Nutzungen (für «Nutzungen pro Besucher»)
  await env.DB.prepare('ALTER TABLE favs ADD COLUMN sync INTEGER').run().catch(() => {}); // 1 = beim Abgleich nachgetragen (zählt für «aktuell», nicht als «im Zeitraum gesetzt»)
  viewsReady = true;
};

function cors(request) {
  const origin = request.headers.get('Origin') || '';
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin',
  };
}
function json(data, request, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(request) },
  });
}
// Datum als 'YYYY-MM-DD HH:MM:SS' (UTC), wie SQLite datetime()
const sqlDate = d => d.toISOString().slice(0, 19).replace('T', ' ');

// Beginn des heutigen Tages bzw. der laufenden Woche (Montag) in Zürcher Zeit, als UTC-Zeitpunkt
function zurichStart(kind) {
  const now = new Date();
  const f = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Zurich', hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(now).map(x => [x.type, +x.value]));
  const wall = Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second); // Zürcher Uhrzeit als UTC-Wert
  const off = Math.round((wall - now) / 6e4) * 6e4;
  const back = kind === 'week' ? (new Date(wall).getUTCDay() + 6) % 7 : 0;
  return new Date(Date.UTC(f.year, f.month - 1, f.day - back) - off);
}

function period(range) {
  const now = new Date();
  if (range === 'today' || range === 'week') return { from: sqlDate(zurichStart(range)), to: null };
  const y = now.getUTCFullYear(), m = now.getUTCMonth();
  if (range === '30d') return { from: sqlDate(new Date(now - 30 * 864e5)), to: null };
  if (range === 'month') return { from: sqlDate(new Date(Date.UTC(y, m, 1))), to: null };
  if (range === 'lastmonth') return { from: sqlDate(new Date(Date.UTC(y, m - 1, 1))), to: sqlDate(new Date(Date.UTC(y, m, 1))) };
  const mm = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(range);
  if (mm) { const yy = +mm[1], mo = +mm[2] - 1; return { from: sqlDate(new Date(Date.UTC(yy, mo, 1))), to: sqlDate(new Date(Date.UTC(yy, mo + 1, 1))) }; }
  return null; // all
}


// «Chatta Schweiz»: zufälliger rtr.ch-Artikel der letzten 30 Tage.
// Quelle: monatliche Artikel-Sitemaps von rtr.ch (nur Links, ohne Datum, in Publikationsreihenfolge).
// Die täglichen «Il di»-Artikel (…/novitads-dals-TT-MM-JJJJ-…) dienen als Datumsmarken.
async function rtrSitemap(ym) {
  const u = 'https://www.rtr.ch/sitemaps/aron/articles/' + ym + '.xml';
  const r = await fetch(u, { cf: { cacheTtl: 1800, cacheEverything: true } });
  if (!r.ok) return [];
  const xml = await r.text();
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim());
  // Zuoberst stehen ältere, nachträglich bearbeitete Seiten (Rezepte, Porträts …): erst ab dem ersten «Il di» des Monats zählen
  const first = urls.findIndex(u => /novitads-dals-\d{2}-\d{2}-\d{4}/.test(u));
  return first > 0 ? urls.slice(first) : urls;
}
async function rtrRecent(days = 30) {
  const now = new Date();
  const ym = d => d.getUTCFullYear() + '_' + String(d.getUTCMonth() + 1).padStart(2, '0');
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const all = [...await rtrSitemap(ym(prev)), ...await rtrSitemap(ym(now))];
  const cutoff = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days);
  let start = -1, seen = false;
  all.forEach((u, i) => {
    const m = u.match(/novitads-dals-(\d{2})-(\d{2})-(\d{4})/);
    if (!m) return;
    seen = true;
    if (Date.UTC(+m[3], +m[2] - 1, +m[1]) < cutoff) start = i;
  });
  const items = (seen ? all.slice(start + 1) : all)
    .filter(u => !/\/interpresa\/organisaziun\//.test(u));
  return [...new Set(items)];
}

// «Links d'artitgels» (beta): ID <-> URL cun text eines publizierten rtr.ch-Artikels.
// Die ID steht im Quelltext jedes Artikels (meta «meta-srf:urn» = urn:rtr:article:<ID>).
const ART_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
function metaContent(html, key) {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = html.match(new RegExp('<meta[^>]+(?:name|property)=["\']' + k + '["\'][^>]*content=["\']([^"\']*)["\']', 'i'))
    || html.match(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:name|property)=["\']' + k + '["\']', 'i'));
  return m ? m[1] : '';
}
const unesc = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
async function rtrArticle(input, siteHint) {
  // rtr.ch und srf.ch laufen im selben CMS (urn:rtr:article:<ID> bzw. urn:srf:article:<ID>)
  let src, site = siteHint === 'srf' ? 'srf' : 'rtr';
  const idIn = ART_UUID.exec(input);
  const hostIn = (input.match(/^https?:\/\/(?:www\.)?(rtr|srf)\.ch\//i) || [])[1];
  if (hostIn) site = hostIn.toLowerCase();
  if (idIn && !/^https?:\/\/(www\.)?(rtr|srf)\.ch\/(?!article\/)/i.test(input)) src = `https://www.${site}.ch/article/` + idIn[0].toLowerCase();
  else {
    let u; try { u = new URL(input); } catch (e) { return { error: 'url' }; }
    const hm = /^(?:www\.)?(rtr|srf)\.ch$/i.exec(u.hostname);
    if (!hm) return { error: 'host' };
    site = hm[1].toLowerCase();
    src = `https://www.${site}.ch` + u.pathname;
  }
  const r = await fetch(src, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36 dombuzz-tools',
      'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'rm,de;q=0.8',
    },
  });
  if (!r.ok) return { error: 'notfound', status: r.status };
  const html = await r.text();
  // ID: meta «srf:urn» / «srf:content:id» (früher «meta-srf:…» versucht), sonst irgendwo im Quelltext «urn:rtr:article:<ID>»
  const urn = metaContent(html, 'srf:urn') || metaContent(html, 'meta-srf:urn'), cid = metaContent(html, 'srf:content:id') || metaContent(html, 'meta-srf:content:id');
  const portalMeta = (metaContent(html, 'srf:portal:urn') || metaContent(html, 'meta-srf:portal:urn')).match(/portal:([A-Za-z0-9_-]+)/);
  // Landingpage (urn:rtr:landingpage:<Zahl>): hat eine Zahl als ID und kein Artikel-UUID; die Artikel-Links der Seite dürfen nicht als ID gelten
  const lp = /^urn:(?:rtr|srf):landingpage:(\d+)$/i.exec(urn.trim());
  if (lp) {
    const lcanon = (html.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) || html.match(/<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i) || [])[1] || metaContent(html, 'og:url');
    return { kind: 'page', id: lp[1], url: lcanon ? unesc(lcanon) : r.url, title: unesc(metaContent(html, 'og:title') || ''), portal: portalMeta ? portalMeta[1] : '', site };
  }
  const any = html.match(/urn:(?:rtr|srf):article:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  const idm = ART_UUID.exec(/article/i.test(urn) ? urn : cid) || (any && [any[1]]) || (idIn && [idIn[0]]);
  if (!idm) return { error: 'noid', status: r.status, len: html.length };
  const canon = (html.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) || html.match(/<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i) || [])[1] || metaContent(html, 'og:url');
  let url = canon ? unesc(canon) : r.url;
  if (/\/article\//.test(url)) url = /\/article\//.test(r.url) ? '' : r.url; // nur eine Adresse mit Text zurückgeben
  const portal = portalMeta ? portalMeta[1] : '';
  return { id: idm[0].toLowerCase(), url, title: unesc(metaContent(html, 'og:title') || ''), portal, site };
}


// ===== Cloudflare-Gratis-Kontingent im Blick behalten =====
// Jede D1-Abfrage meldet in meta, wie viele Zeilen sie gelesen/geschrieben hat. meterDB summiert das pro Anfrage,
// recordUsage schreibt die Summe in die Tabelle «usage» (ein Eintrag pro UTC-Tag; das Kontingent beginnt um 00:00 UTC neu).
const LIMIT_READ = 5e6, LIMIT_WRITE = 1e5;
const meterDB = (db, m) => {
  const add = res => { for (const x of [].concat(res)) { const mt = x && x.meta; if (mt) { m.r += mt.rows_read || 0; m.w += mt.rows_written || 0; } } return res; };
  const wrap = st => ({ _s: st, bind: (...a) => wrap(st.bind(...a)), all: () => st.all().then(add), run: () => st.run().then(add), first: c => st.first(c), raw: o => st.raw(o) });
  return { prepare: q => wrap(db.prepare(q)), batch: list => db.batch(list.map(x => x._s || x)).then(add), exec: q => db.exec(q), dump: () => db.dump() };
};
const recordUsage = (db, m) => db.prepare("INSERT INTO usage (day, r, w) VALUES (date('now'), ?1, ?2) ON CONFLICT(day) DO UPDATE SET r = r + ?1, w = w + ?2")
  .bind(m.r, m.w + 1).run().catch(() => {});
// Log-Kontingent (Workers Logs, ab 1.12.2026 im Gratis-Plan 0,5 GB pro Tag für das ganze Konto, Reset 00:00 UTC).
// Cloudflare liefert über die API nur die Anzahl Log-Einträge, nicht die Grösse: geschätzt mit Ø 5 kB pro Eintrag
// (Wert aus dem Dashboard «Observability → Usage»). Braucht die Secrets CF_ACCOUNT_ID und CF_API_TOKEN
// (Token mit Berechtigung «Workers Observability: Read»). Ohne Secrets bleibt «logs» leer. 10 Minuten zwischengespeichert.
const LOG_LIMIT_BYTES = 0.5e9, LOG_EVENT_BYTES = 5e3, LOG_CACHE_MS = 10 * 60 * 1000;
let logMem = null;
async function logsToday(env) {
  if (!env.CF_ACCOUNT_ID || !env.CF_API_TOKEN) return { configured: false };
  const now = Date.now();
  if (logMem && now - logMem.ts < LOG_CACHE_MS) return logMem.v;
  const d = new Date(now), from = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  try {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/workers/observability/telemetry/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        queryId: 'dombuzz-log-usage', view: 'calculations', chartType: 'aggregate', ignoreSeries: true,
        timeframe: { from, to: now },
        parameters: { calculations: [{ operator: 'count' }], groupBys: [{ type: 'string', value: '$metadata.service' }], limit: 20 },
      }),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.success === false) return { configured: true, error: r.status };
    const agg = (j.result?.calculations?.[0]?.aggregates) || [];
    const services = agg.map(a => ({ name: String(a.groups?.[0]?.value ?? '?'), events: Math.round(a.count ?? a.value ?? 0) }))
      .sort((a, b) => b.events - a.events);
    const events = services.reduce((t, x) => t + x.events, 0);
    const v = { configured: true, events, bytes: events * LOG_EVENT_BYTES, limitBytes: LOG_LIMIT_BYTES, estimated: true, services };
    logMem = { ts: now, v };
    return v;
  } catch (e) { return { configured: true, error: 'fetch' }; }
}
// Zwischenspeicher für die Statistik-Abfragen (2 Minuten für «heute», 10 Minuten für alle längeren Zeiträume, die viele Zeilen lesen): zuerst im Speicher des Workers, sonst eine Zeile in der Tabelle «cache»
const CACHE_MS = 2 * 60 * 1000, CACHE_LONG_MS = 10 * 60 * 1000, mem = new Map();
async function cached(request, env, parts, url, compute) {
  const k = parts[0] + url.search;
  const now = Date.now(), hit = mem.get(k), ttl = ['week', 'month', '30d', 'all'].includes(url.searchParams.get('range')) ? CACHE_LONG_MS : CACHE_MS;
  if (hit && now - hit.ts < ttl) return new Response(hit.body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(request) } });
  await ensureViews(env);
  const { results: [row] } = await env.DB.prepare('SELECT body, ts FROM cache WHERE k = ?1').bind(k).all();
  if (row && now - row.ts < ttl) { mem.set(k, row); return new Response(row.body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(request) } }); }
  const res = await compute();
  if (res.status === 200) {
    const body = await res.clone().text(), e = { ts: now, body };
    mem.set(k, e); if (mem.size > 100) mem.delete(mem.keys().next().value);
    await env.DB.prepare('INSERT INTO cache (k, ts, body) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET ts = ?2, body = ?3').bind(k, now, body).run().catch(() => {});
  }
  return res;
}

// ---------- Feedback ----------
// Formular «Propostas, giavischs, critica?» unten in den Tools (like.js). Nicht in Statistiken.
// Lesen/Löschen nur mit Passwort: Secret FEEDBACK_PASSWORD (Cloudflare → Worker → Settings → Variables and Secrets).
// Hinweis bei neuem Feedback: Teams (Secret TEAMS_WEBHOOK_URL) und/oder Mail über Resend (Secret RESEND_API_KEY) – Cloudflare → Worker → Settings → Variables and Secrets.
let fbReady = false;
const ensureFeedback = async env => {
  if (fbReady) return;
  await env.DB.batch([
  env.DB.prepare('CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, tool TEXT NOT NULL, name TEXT, text TEXT NOT NULL, iph TEXT)'),
  env.DB.prepare('CREATE INDEX IF NOT EXISTS feedback_ts ON feedback (ts)'),
  ]);
  await env.DB.prepare("ALTER TABLE feedback ADD COLUMN status TEXT NOT NULL DEFAULT 'nov'").run().catch(() => {}); // Status: nov | lavur | liquida | stizza
  await env.DB.prepare('ALTER TABLE feedback ADD COLUMN page TEXT').run().catch(() => {}); // Seite + offener Tab beim Absenden, z. B. /social#novitad
  await env.DB.prepare('ALTER TABLE feedback ADD COLUMN note TEXT').run().catch(() => {}); // eigene Notiz zum Eintrag (nur in /feedback sichtbar)
  fbReady = true;
};
const FB_STATUS = ['nov', 'lavur', 'liquida', 'stizza'];
async function sha256(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function fbAuth(request, env) {
  if (!env.FEEDBACK_PASSWORD) return 'unset';
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  return given && await sha256(given) === await sha256(env.FEEDBACK_PASSWORD) ? 'ok' : 'no';
}
async function fbMail(env, tool, name, text, page) {
  const toolName = NAMES[tool] || tool, link = 'https://tools.dombuzz.ch/feedback';
  const jobs = [];
  // Microsoft Teams: Workflow «Bei Empfang einer Teams-Webhookanforderung» → Adaptive Card in Chat/Kanal; URL als Secret TEAMS_WEBHOOK_URL
  if (env.TEAMS_WEBHOOK_URL) jobs.push(fetch(env.TEAMS_WEBHOOK_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: {
      $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
      body: [
        { type: 'TextBlock', text: 'Nov feedback: ' + toolName, weight: 'Bolder', size: 'Medium', wrap: true },
        { type: 'FactSet', facts: [{ title: 'Tool', value: toolName }, ...(page ? [{ title: 'Pagina', value: page }] : []), { title: 'Num', value: name || 'anonim' }] },
        { type: 'TextBlock', text: text, wrap: true },
      ],
      actions: [{ type: 'Action.OpenUrl', title: 'Avrir feedback', url: link }],
    } }] }),
  }).then(r => { if (!r.ok) throw new Error('teams ' + r.status); }));
  // Mail über Resend (optional): Secret RESEND_API_KEY, Empfänger FEEDBACK_TO (mehrere mit Komma), Absender FEEDBACK_FROM.
  // Eine Mail pro Empfänger: solange die Domain bei Resend nicht bestätigt ist, nimmt Resend nur die Konto-Adresse an –
  // so scheitert eine nicht erlaubte Adresse allein und blockiert die andere nicht.
  if (env.RESEND_API_KEY && env.FEEDBACK_TO) for (const to of env.FEEDBACK_TO.split(',').map(x => x.trim()).filter(Boolean)) jobs.push(fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.FEEDBACK_FROM || 'dombuzz Tools <onboarding@resend.dev>', to: [to],
      subject: 'Feedback: ' + toolName,
      text: `Nov feedback sin tools.dombuzz.ch\n\nTool: ${toolName}${page ? '\nPagina: ' + page : ''}\nNum: ${name || '(anonim)'}\n\n${text}\n\nLegger tut ils feedbacks: ${link}\n`,
    }),
  }).then(r => { if (!r.ok) throw new Error('resend ' + to + ' ' + r.status); }));
  await Promise.allSettled(jobs);
}

import { SEARCH_ON, searchBudget, inNight, readsToday, searchArt, artStatus, crawlStep, countArt, chattaOverview, chattaOpen, chattaRecheck, countArtMonth, challengeMonth } from './artsearch.js';
import { gameRoute, gameAggregate, gameAdminList, gameAdminDelete, gameAdminReset, gameMonthStats, gameDropCache } from './game.js';


// Abstimmungssonntage (für die Auto-Aktualisierung in /vework-embed): einmal im Monat von bk.admin.ch (Blanko-Termine) und gr.ch (aktuelle Vorlagen) gelesen, in der Tabelle meta gespeichert
const MONATE = { januar: 1, februar: 2, 'märz': 3, april: 4, mai: 5, juni: 6, juli: 7, august: 8, september: 9, oktober: 10, november: 11, dezember: 12 };

// Grundstock: Abstimmungssonntage laut Bundeskanzlei (bk.admin.ch/de/blanko-abstimmungstermine, Stand 30.11.2026, ohne Nationalratswahlen). Die Tabelle dort ist ein eingebettetes Diagramm von visualize.admin.ch und lässt sich nicht lesen; deshalb von Hand hier, ergänzt um das, was die Monatsabfrage und VeWork melden.
const VOTE_SEED = ['2027-02-28', '2027-06-06', '2028-03-19', '2028-06-11', '2028-09-24', '2028-11-26', '2029-03-04', '2029-05-27', '2029-09-23', '2029-11-25', '2030-03-24', '2030-06-16', '2030-09-22', '2030-11-24', '2031-03-16', '2031-06-08', '2032-02-29', '2032-05-23', '2032-09-26', '2032-11-28', '2033-03-20', '2033-06-12', '2033-09-25', '2033-11-27', '2034-03-12', '2034-06-04', '2034-09-24', '2034-11-26', '2035-02-25', '2035-05-20', '2036-03-16', '2036-06-08', '2036-09-28', '2036-11-30', '2037-03-08', '2037-05-31', '2037-09-27', '2037-11-29', '2038-03-28', '2038-06-20', '2038-09-26', '2038-11-28', '2039-03-13', '2039-06-05', '2040-03-04', '2040-05-27'];
async function scanVoteDates(env) {
  const srcs = ['https://www.bk.admin.ch/de/blanko-abstimmungstermine', 'https://www.gr.ch/DE/publikationen/abstimmungenwahlen/abstimmungen/Seiten/AktuelleVorlagen.aspx'];
  const found = new Set(VOTE_SEED), n = {};
  for (const u of srcs) {
    try {
      const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 dombuzz-tools', 'Accept-Language': 'de' } });
      if (!r.ok) { n[u] = 'HTTP ' + r.status; continue; }
      const t = (await r.text()).replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ');
      let c = 0, x;
      const add = (y, mo, d) => { const dt = new Date(Date.UTC(y, mo - 1, d)); if (dt.getUTCDay() === 0 && dt.getUTCMonth() === mo - 1 && y >= 2025 && y <= 2040) { found.add(dt.toISOString().slice(0, 10)); c++; } }; // nur echte Sonntage
      const a = /(\d{1,2})\.\s*(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+(20\d\d)/gi;
      while ((x = a.exec(t))) add(+x[3], MONATE[x[2].toLowerCase()], +x[1]);
      const b = /\b(\d{1,2})\.(\d{1,2})\.(20\d\d)\b/g;
      while ((x = b.exec(t))) add(+x[3], +x[2], +x[1]);
      const c2 = /\b(20\d\d)-(\d\d)-(\d\d)\b/g;
      while ((x = c2.exec(t))) add(+x[1], +x[2], +x[3]);
      n[u] = c;
    } catch (e) { n[u] = String(e).slice(0, 80); }
  }
  const old = await metaGet(env, 'votedates'); let prev = []; try { prev = old ? JSON.parse(old.v).dates || [] : []; } catch (e) {}
  const dates = [...new Set([...prev, ...found])].sort();
  if (found.size) await metaSet(env, 'votedates', JSON.stringify({ dates, n }));
  return { dates, n, found: found.size };
}
async function veworkDates(env, ctx) {
  const key = new Request('https://vework-cache.dombuzz.ch/votedates2'), cache = caches.default;
  const hit = await cache.match(key);
  const out = d => new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
  if (hit) return out(await hit.json());
  let row = await metaGet(env, 'votedates'), d = null;
  const age = row ? (Date.now() - Date.parse(row.ts.replace(' ', 'T') + 'Z')) / 864e5 : 999;
  if (row && age < 35) { try { d = JSON.parse(row.v); } catch (e) {} }
  if (!d) { const sc = await scanVoteDates(env); d = { dates: sc.dates, n: sc.n }; }
  ctx.waitUntil(cache.put(key, new Response(JSON.stringify(d), { headers: { 'Cache-Control': 'public, max-age=3600' } })));
  return out(d);
}

// Holt Daten von VeWork (Kanton GR) und gibt sie mit offenem CORS aus; Antwort 30 s im Cache, Zeitpunkt des Abrufs im Header X-Fetched
const VEWORK = 'https://vework-public.gr.ch/data/publication/';
async function veworkFetch(path, ctx, ttl = 30, pre = '') {
  const key = new Request('https://vework-cache.dombuzz.ch/' + pre + path), cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return { status: 200, body: await hit.text(), t: hit.headers.get('X-Fetched') || Date.now() };
  const r = await fetch(VEWORK + path, { headers: { 'Accept': 'application/json', 'User-Agent': 'dombuzz-tools' } });
  if (!r.ok) return { status: r.status === 404 ? 404 : 502, body: JSON.stringify({ error: 'vework', status: r.status }), t: Date.now() };
  const body = await r.text(), t = Date.now();
  ctx.waitUntil(cache.put(key, new Response(body, { headers: { 'Cache-Control': 'public, max-age=' + ttl, 'X-Fetched': String(t) } })));
  return { status: 200, body, t };
}
async function veworkData(parts, ctx) {
  const path = parts[1] === 'days' ? 'polling_days.json' : 'issues/' + parts[2] + '/counting_circles.json';
  const f = await veworkFetch(path, ctx);
  return new Response(f.body, { status: f.status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'X-Fetched', 'X-Fetched': String(f.t) } });
}
// CSV für Datawrapper (Live-Karte): eine Zeile pro Gemeinde, Zahlen mit Punkt; 30 s Zwischenspeicher wie oben
const RM_NAMES = {"Albula/Alvra":"Alvra","Andeer":"Andeer","Arosa":"Arosa","Avers":"Avras","Bergün Filisur":"Bravuogn Filisur","Bever":"Bever","Bonaduz":"Panaduz","Bregaglia":"Bregaglia","Breil/Brigels":"Breil","Brusio":"Brusio","Buseno":"Buseno","Calanca":"Calanca","Cama":"Cama","Castaneda":"Castaneda","Cazis":"Cazas","Celerina/Schlarigna":"Schlarigna","Chur":"Cuira","Churwalden":"Churwalden","Conters im Prättigau":"Conters","Davos":"Tavau","Disentis/Mustér":"Mustér","Domat/Ems":"Domat","Domleschg":"Tumleastga","Falera":"Falera","Felsberg":"Favugn","Ferrera":"Farera","Fideris":"Fideris","Fläsch":"Fläsch","Flerden":"Flerden","Flims":"Flem","Furna":"Furna","Fürstenau":"Farschno","Grono":"Grono","Grüsch":"Grüsch","Ilanz/Glion":"Glion","Jenaz":"Jenaz","Jenins":"Jenins","Klosters":"Claustra","Küblis":"Küblis","La Punt Chamues-ch":"La Punt Chamues-ch","Laax":"Laax","Landquart":"Landquart","Lantsch/Lenz":"Lantsch","Lostallo":"Lostallo","Lumnezia":"Lumnezia","Luzein":"Luzein","Madulain":"Madulain","Maienfeld":"Maiavilla","Malans":"Malans","Masein":"Masein","Medel (Lucmagn)":"Medel (Lucmagn)","Mesocco":"Mesocco","Muntogna da Schons":"Muntogna da Schons","Obersaxen Mundaun":"Sursaissa Mundaun","Pontresina":"Puntraschigna","Poschiavo":"Poschiavo","Rhäzüns":"Razén","Rheinwald":"Valragn","Rongellen":"Rongellen","Rossa":"Rossa","Rothenbrunnen":"Giuvaulta","Roveredo (GR)":"Roveredo","Safiental":"Stussavgia","Sagogn":"Sagogn","Samedan":"Samedan","Samnaun":"Samignun","San Vittore":"San Vittore","Santa Maria in Calanca":"Santa Maria in Calanca","S-chanf":"S-chanf","Scharans":"Scharans","Schiers":"Schiers","Schluein":"Schluein","Schmitten (GR)":"Ferrera (Schmitten)","Scuol":"Scuol","Seewis im Prättigau":"Seewis","Sils im Domleschg":"Seglias","Sils im Engadin/Segl":"Segl","Silvaplana":"Silvaplauna","Soazza":"Soazza","St. Moritz":"San Murezzan","Sufers":"Sufers","Sumvitg":"Sumvitg","Surses":"Surses","Tamins":"Tumein","Thusis":"Tusaun","Trimmis":"Trimmis","Trin":"Trin","Trun":"Trun","Tschappina":"Tschappina","Tujetsch":"Tujetsch","Untervaz":"Untervaz","Urmein":"Urmein","Val Müstair":"Val Müstair","Vals":"Val Son Pieder","Valsot":"Valsot","Vaz/Obervaz":"Vaz","Zernez":"Zernez","Zillis-Reischen":"Ziràn-Reschen","Zizers":"Zizers","Zuoz":"Zuoz"};
// Abstimmungssonntag, 12:00–17:00 Uhr (Zürcher Zeit)?
async function veworkLive(env, ctx) {
  const p = {}; new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).forEach(x => { p[x.type] = x.value; });
  if (+p.hour < 12 || +p.hour >= 17) return false;
  try { return ((await (await veworkDates(env, ctx)).json()).dates || []).includes(p.year + '-' + p.month + '-' + p.day); } catch (e) { return false; }
}
// Kennung «YYYYMMDD_e1» (eidgenössisch) bzw. «YYYYMMDD_gr1» (kantonal) aus Datum und frontend_id der Vorlage; reine Zahlen bleiben die VeWork-ID
const veworkCode = (date, i) => { let f = String(i.frontend_id || '').toLowerCase().replace(/[^a-z0-9-]/g, ''); f = f.replace(/^(?:kt|kant|k|chant|ct|c)(?=\d)/, 'gr'); return String(date).replace(/-/g, '') + '_' + f; };
async function veworkCsv(id, env, ctx) {
  if (!/^\d+$/.test(id)) { // Kennung auflösen
    const dd = await veworkFetch('polling_days.json', ctx, 300, 'csv/');
    let hit = null; try { for (const d of JSON.parse(dd.body).data) for (const i of d.issues) if (i.frontend_id && veworkCode(d.date, i) === id) hit = i.id; } catch (e) {}
    if (hit == null) return new Response('error\nunknown id', { status: 404, headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Access-Control-Allow-Origin': '*' } });
    id = String(hit);
  }
  // in der Zeitspanne alle 90 s neue Daten von VeWork, sonst höchstens stündlich (eigener Cache-Schlüssel, getrennt von der Embed-Karte)
  const ttl = (await veworkLive(env, ctx)) ? 90 : 3600;
  const f = await veworkFetch('issues/' + id + '/counting_circles.json', ctx, ttl, 'csv/');
  const hdr = { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'public, max-age=' + ttl, 'Access-Control-Allow-Origin': '*' };
  if (f.status !== 200) return new Response('error\n' + f.status, { status: f.status, headers: hdr });
  let d; try { d = JSON.parse(f.body); } catch (e) { return new Response('error\nformat', { status: 502, headers: hdr }); }
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"', rd = v => (v == null || isNaN(v)) ? '' : (Math.round(v * 10) / 10).toFixed(1);
  const rows = ['bfs,name,gea,na,status'];
  for (const r of (d.data || d).records || []) {
    const pd = r.results && r.results.poll_data, y = pd ? pd.yes_votes_percentage : null, n = pd && pd.no_votes_percentage != null ? pd.no_votes_percentage : (y == null ? null : 100 - y);
    rows.push([r.bfs_number, q(RM_NAMES[r.name && r.name.de] || (r.name && (r.name.rm || r.name.de))), rd(y), rd(n), y == null ? 'open' : r.finished ? 'final' : 'partial'].join(','));
  }
  // BOM, damit Datawrapper (und Excel) die Datei sicher als UTF-8 lesen (sonst «MustÃ©r»)
  return new Response('\uFEFF' + rows.join('\n') + '\n', { headers: hdr });
}

export default {
  async fetch(request, env, ctx) {
    const m = { r: 0, w: 0 }, raw = env.DB;
    env = { ...env, DB: meterDB(raw, m) };
    const url = new URL(request.url), parts = url.pathname.split('/').filter(Boolean);
    let res;
    try {
      // VeWork-Daten für /vework-embed: feste Pfade, 30 s zwischengespeichert (Cache API), offen für alle Herkünfte (Einbettung auf rtr.ch)
      if (request.method === 'GET' && parts[0] === 'vework' && parts.length === 3 && parts[1] === 'csv' && /^(\d{1,6}|\d{8}_[a-z0-9-]{1,12})$/.test(parts[2])) return veworkCsv(parts[2], env, ctx);
      if (request.method === 'GET' && parts[0] === 'vework' && parts.length === 2 && parts[1] === 'dates') return veworkDates(env, ctx);
      if (request.method === 'GET' && parts[0] === 'vework' && ((parts.length === 2 && parts[1] === 'days') || (parts.length === 3 && parts[1] === 'cc' && /^\d{1,6}$/.test(parts[2])))) {
        return veworkData(parts, ctx);
      }
      // Plan-Aliase (Plan.html): Daten nur als Secret PLAN_ALIASES (JSON {map, rules}), Zugang mit Secret PLAN_ALIAS_CODE. Nichts davon liegt im Repo.
      if (request.method === 'POST' && parts[0] === 'plan-alias' && parts.length === 1) {
        if (!env.PLAN_ALIASES) return json({ error: 'unset' }, request, 503);
        // Ohne Secret PLAN_ALIAS_CODE ist der Abruf offen (Aliase laden automatisch); mit Secret ist der Code nötig.
        if (env.PLAN_ALIAS_CODE) {
          const b = await request.json().catch(() => ({}));
          const ok = typeof b.code === 'string' && b.code && await sha256(b.code) === await sha256(env.PLAN_ALIAS_CODE);
          if (!ok) return json({ error: 'auth' }, request, 401);
        }
        // Wert kann Text, doppelt verpacktes JSON oder (bei Typ «JSON») schon ein Objekt sein
        let d = env.PLAN_ALIASES;
        try { for (let i = 0; i < 3 && typeof d === 'string'; i++) d = JSON.parse(d); } catch { d = null; }
        if (!d || typeof d !== 'object' || (!d.map && !d.rules)) return json({ error: 'format' }, request, 500);
        return json({ map: d.map || {}, rules: d.rules || [] }, request);
      }
      // Statistik nur mit Passwort (Secret FEEDBACK_PASSWORD, wie /feedback); öffentlich bleibt nur /top (Rangliste ohne Besucherdaten)
      if (request.method === 'GET' && PROTECTED.has(parts[0]) && parts.length === 1) {
        const a = await fbAuth(request, env);
        if (a !== 'ok') return json({ error: a === 'unset' ? 'unset' : 'auth' }, request, a === 'unset' ? 503 : 401);
        if (parts[0] === 'export') { res = await exportData(request, env); if (m.r || m.w) ctx.waitUntil(recordUsage(raw, m)); return res; }
      }
      // Sicherung sofort in kDrive auslösen (Dashboard-Knopf)
      if (request.method === 'POST' && parts[0] === 'backup' && parts.length === 1) {
        const a = await fbAuth(request, env);
        if (a !== 'ok') return json({ error: 'auth' }, request, 401);
        res = json(await backupToKdrive(env), request); if (m.r || m.w) ctx.waitUntil(recordUsage(raw, m)); return res;
      }
      // Öffentliche Kurzfassung der Rangliste für die Startseite (Pop-up) und /top: nur Nutzungen und Herzen pro Tool
      if (request.method === 'GET' && parts[0] === 'top' && parts.length === 1) {
        const rq = url.searchParams.get('range') || 'month', range = ['month', '30d', 'all', 'week', 'today'].includes(rq) ? rq : 'month';
        const inner = new Request(url.origin + '/ranking?range=' + range, { headers: request.headers });
        const full = await cached(inner, env, ['ranking'], new URL(inner.url), () => handle(inner, env, ctx));
        if (!full.ok) return full;
        const d = await full.json();
        res = json({ range, usesTotal: d.usesTotal, viewsTotal: d.viewsTotal || 0, views: d.views || {}, total: d.total, items: d.items, uses: (d.uses || []).map(x => ({ tool: x.tool, name: x.name, count: x.count, likes: x.likes })) }, request);
        if (m.r || m.w) ctx.waitUntil(recordUsage(raw, m));
        return res;
      }
      // Verbrauch von heute (nicht zwischengespeichert, damit /stats immer den aktuellen Stand zeigt)
      if (request.method === 'GET' && parts[0] === 'usage' && parts.length === 1) {
        await ensureViews(env);
        const { results: [u] } = await env.DB.prepare("SELECT day, r, w FROM usage WHERE day = date('now')").all();
        // Verlauf der letzten 30 UTC-Tage (für die Umschaltung oz / emna / 30 dis im Dashboard)
        const { results: days } = await env.DB.prepare("SELECT day, r, w FROM usage WHERE day >= date('now', '-29 days') ORDER BY day").all();
        res = json({ day: u?.day || new Date().toISOString().slice(0, 10), read: u?.r || 0, written: u?.w || 0, limitRead: LIMIT_READ, limitWritten: LIMIT_WRITE, logs: await logsToday(env), days }, request);
      } else if (request.method === 'GET' && (parts[0] === 'ranking' || parts[0] === 'hourly' || parts[0] === 'insights') && parts.length === 1) {
        res = await cached(request, env, parts, url, () => handle(request, env, ctx));
      } else res = await handle(request, env, ctx);
    } catch (e) { ctx.waitUntil(reportError(env, url.pathname, e)); res = json({ error: 'server' }, request, 500); }
    if (m.r || m.w) ctx.waitUntil(recordUsage(raw, m));
    return res;
  },

  // Geplante Aufgaben (wrangler.jsonc → triggers.crons): stündliche Kontrolle und Monatsbericht am 1. des Monats
  async scheduled(event, env, ctx) {
    const m = { r: 0, w: 0 }, raw = env.DB;
    env = { ...env, DB: meterDB(raw, m) };
    try {
      if (event.cron === CRON_ART) {
        // Der Cron tickt alle 2 Min. Tschertga (Nachprüfen geöffneter Artikel + Crawler) wie bisher alle 20 Min. (spart gelesene Zeilen);
        // im Nachtfenster (23:00–23:59 UTC, vor der Erneuerung des Kontingents) crawlt es bei jedem Tick. Die /game-Auswertung läuft weiter alle 10 Min.
        const t = new Date(event.scheduledTime), min = t.getUTCMinutes();
        if (min % 20 === 0) await chattaRecheck(env).catch(e => reportError(env, 'chatta recheck', e));
        if (min % 20 === 0 || inNight(t)) await crawlStep(env);
        if (min % 10 === 0) await gameAggregate(env, GROUP).catch(e => reportError(env, 'game aggregate', e));
      }
      else if (event.cron === CRON_WEEKLY) { await weeklyHealth(env); }
      else if (event.cron === CRON_MONTHLY) { await scanVoteDates(env).catch(e => reportError(env, 'votedates', e)); await monthlyReport(env, ctx); }
      else await hourlyChecks(env);
    } catch (e) { await reportError(env, 'cron ' + event.cron, e); }
    if (m.r || m.w) await recordUsage(raw, m);
  },
};

// ===== Schutz, Datensicherung, Warnungen, Monatsbericht =====
const PROTECTED = new Set(['ranking', 'hourly', 'usage', 'insights', 'export']);
const CRON_MONTHLY = '3 6 1 * *', CRON_ART = '*/2 * * * *', CRON_WEEKLY = '0 7,8 * * 1';
const DASH = 'https://tools.dombuzz.ch/dashboard';
const ensureMeta = env => env.DB.prepare('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT, ts TEXT NOT NULL)').run();
async function metaGet(env, k) { await ensureMeta(env); const { results: [r] } = await env.DB.prepare('SELECT v, ts FROM meta WHERE k = ?1').bind(k).all(); return r || null; }
async function metaSet(env, k, v) { await ensureMeta(env); await env.DB.prepare("INSERT INTO meta (k, v, ts) VALUES (?1, ?2, datetime('now')) ON CONFLICT(k) DO UPDATE SET v = ?2, ts = datetime('now')").bind(k, v).run(); }
// einmal pro Schlüssel melden (z. B. pro Tag oder pro Commit)
async function once(env, k) { if (await metaGet(env, k)) return false; await metaSet(env, k, '1'); return true; }

// Adaptive Card an den Teams-Workflow (Secret TEAMS_WEBHOOK_URL)
async function teams(env, { title, text, facts = [], url = DASH, button = 'Avrir dashboard', warn = false }) {
  if (!env.TEAMS_WEBHOOK_URL) return false;
  const r = await fetch(env.TEAMS_WEBHOOK_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: {
      $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
      body: [
        { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', wrap: true, color: warn ? 'Attention' : 'Default' },
        ...(facts.length ? [{ type: 'FactSet', facts: facts.map(([t, v]) => ({ title: t, value: String(v) })) }] : []),
        ...(text ? [{ type: 'TextBlock', text, wrap: true }] : []),
      ],
      actions: [{ type: 'Action.OpenUrl', title: button, url }],
    } }] }),
  }).catch(() => null);
  return !!(r && r.ok);
}

// Fehler im Worker: höchstens eine Meldung pro Stunde, mit Zahl der Fehler seither
async function reportError(env, where, e) {
  try {
    const now = Date.now(), r = await metaGet(env, 'err');
    let st = { last: 0, n: 0 }; try { if (r) st = JSON.parse(r.v); } catch (x) {}
    st.n++;
    if (now - st.last < 3600e3) { await metaSet(env, 'err', JSON.stringify(st)); return; }
    await teams(env, { title: '⚠ Errur en il worker', warn: true, facts: [['Nua', where], ['Errurs dapi l\'ultima annunzia', st.n]], text: String(e && e.message || e).slice(0, 400) });
    await metaSet(env, 'err', JSON.stringify({ last: now, n: 0 }));
  } catch (x) {}
}

async function hourlyChecks(env) {
  const day = new Date().toISOString().slice(0, 10), now = new Date();
  // 0 Wöchentliche Sicherung in kDrive: sonntags um 03 UTC (einmal pro Woche)
  if (env.KDRIVE_TOKEN && now.getUTCDay() === 0 && now.getUTCHours() === 3 && await once(env, 'backup:run:' + day)) {
    const b = await backupToKdrive(env);
    if (!b.ok) await teams(env, { title: '⚠ Backup en kDrive betg reussì', warn: true, text: String(b.error || '').slice(0, 300) });
  }
  // 1 Cloudflare-Kontingent (D1 und Logs) ab 95 %
  await ensureViews(env);
  const { results: [u] } = await env.DB.prepare("SELECT r, w FROM usage WHERE day = date('now')").all();
  const L = await logsToday(env);
  const p = { 'Lingias legidas': (u?.r || 0) / LIMIT_READ * 100, 'Lingias scrittas': (u?.w || 0) / LIMIT_WRITE * 100, 'Logs': L.bytes && L.limitBytes ? L.bytes / L.limitBytes * 100 : 0 };
  const hot = Object.entries(p).filter(([, v]) => v >= 95);
  if (hot.length && await once(env, 'alert:quota:' + day))
    await teams(env, { title: '⚠ Contingent Cloudflare quasi cuntanschì', warn: true, facts: hot.map(([k, v]) => [k, Math.round(v) + ' %']), text: 'Il contingent gratuit vegn renovà a las 00:00 UTC. Sche 100 % èn cuntanschids, na vegnan las datas betg pli memorisadas fin lura.' });
  // 2 Worker-Deploy hinter dem letzten Commit (worker/ oder wrangler.jsonc) – mehr als 30 Minuten
  const vm = env.CF_VERSION_METADATA, gh = p => fetch('https://api.github.com/repos/dombuzz/tools/' + p, { headers: { 'User-Agent': 'dombuzz-worker', Accept: 'application/vnd.github+json' } }).then(r => r.ok ? r.json() : null).catch(() => null);
  if (vm && vm.timestamp) {
    const [a, b] = await Promise.all([gh('commits?sha=main&path=worker&per_page=1'), gh('commits?sha=main&path=wrangler.jsonc&per_page=1')]);
    const last = [...(a || []), ...(b || [])].sort((x, y) => new Date(y.commit.committer.date) - new Date(x.commit.committer.date))[0];
    if (last) {
      const t = new Date(last.commit.committer.date), dep = new Date(vm.timestamp);
      if (t - dep > 60e3 && Date.now() - t > 30 * 60e3 && await once(env, 'alert:deploy:' + last.sha))
        await teams(env, { title: '⚠ Il worker n\'è betg vegnì actualisà', warn: true, facts: [['Ultim commit', last.commit.message.split('\n')[0]], ['Deploy actual', dep.toISOString().slice(0, 16).replace('T', ' ') + ' UTC']], text: 'Controllar Cloudflare → Workers → fragrant-grass-c193 → Deployments/Builds.', url: 'https://dash.cloudflare.com/', button: 'Avrir Cloudflare' });
    }
  }
  // 3a Datensicherung älter als 8 Tage (nur wenn kDrive eingerichtet ist)
  if (env.KDRIVE_TOKEN) {
    const bk = await metaGet(env, 'backup'), t = bk ? new Date(bk.ts.replace(' ', 'T') + 'Z') : null;
    if ((!t || Date.now() - t > 8 * 864e5) && await once(env, 'alert:backup:' + day) && (t || now.getUTCDay() === 1))
      await teams(env, { title: '⚠ Nagin backup actual', warn: true, facts: [['Ultim backup', t ? t.toISOString().slice(0, 10) : 'anc mai']], text: 'Il backup emnil en kDrive n\'è betg vegnì fatg. Controllar KDRIVE_TOKEN e la cartetta.' });
  }
  // 3 GitHub Pages: letzte Veröffentlichung fehlgeschlagen
  const deps = await gh('deployments?environment=github-pages&per_page=1');
  if (deps && deps[0]) {
    const st = await gh('deployments/' + deps[0].id + '/statuses?per_page=1');
    if (st && st[0] && (st[0].state === 'failure' || st[0].state === 'error') && await once(env, 'alert:pages:' + deps[0].id))
      await teams(env, { title: '⚠ Publitgaziun da las paginas fallida', warn: true, text: 'GitHub Pages n\'ha betg pudì publitgar l\'ultima versiun da tools.dombuzz.ch.', url: 'https://github.com/dombuzz/tools/actions', button: 'Avrir GitHub Actions' });
  }
}

// Wöchentlicher Gesundheitscheck (montags 09:00 Zürcher Zeit): prüft die externen Quellen, von denen die Tools abhängen, und meldet das Ergebnis immer als Teams-Karte
// (keine Karte am Montag = der Check selbst läuft nicht). Der Cron läuft um 07 und 08 UTC, gearbeitet wird nur in der Stunde, in der es in Zürich 09 Uhr ist (Sommer-/Winterzeit).
async function weeklyHealth(env) {
  const now = new Date(), zh = +new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', hourCycle: 'h23' }).format(now);
  if (zh !== 9) return;
  if (!await once(env, 'health:' + now.toISOString().slice(0, 10))) return;
  const H = { headers: { 'User-Agent': 'Mozilla/5.0 dombuzz-tools', 'Accept-Language': 'de' }, signal: undefined };
  const get = async (u, json) => {
    const t0 = Date.now();
    try {
      const r = await fetch(u, { headers: H.headers, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return { ok: false, why: 'HTTP ' + r.status };
      const body = await r.text();
      if (json) { try { JSON.parse(body); } catch (e) { return { ok: false, why: 'kein JSON' }; } }
      return { ok: true, body, ms: Date.now() - t0 };
    } catch (e) { return { ok: false, why: String(e && e.name === 'TimeoutError' ? 'Timeout' : e && e.message || e).slice(0, 60) }; }
  };
  const rows = []; // [Name, ok, Detail]
  const add = (name, ok, detail) => rows.push([name, ok, detail || '']);
  const ym = now.toISOString().slice(0, 7).replace('-', '_');
  const [ve, vi, ck, sm, vw] = await Promise.all([
    get('https://vework-public.gr.ch/data/publication/polling_days.json', true),
    get('https://ogd-static.voteinfo-app.ch/v1/ogd/sd-t-17-02-20261130-eidgAbstimmung.json', true),
    get('https://ckan.opendata.swiss/api/3/action/package_show?id=echtzeitdaten-am-abstimmungstag-zu-eidgenoessischen-abstimmungsvorlagen', true),
    get('https://www.rtr.ch/sitemaps/aron/articles/' + ym + '.xml'),
    get('https://votaziuns.rtr-tools.workers.dev/days', true),
  ]);
  add('VeWork (Kanton GR)', ve.ok, ve.ok ? '' : ve.why);
  add('VoteInfo (Bund)', vi.ok, vi.ok ? '' : vi.why);
  add('opendata.swiss', ck.ok, ck.ok ? '' : ck.why);
  add('Worker votaziuns', vw.ok, vw.ok ? '' : vw.why);
  let art = null;
  if (sm.ok) { const loc = (sm.body.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i) || [])[1]; add('rtr.ch Sitemap ' + ym, !!loc, loc ? '' : 'keine Einträge'); if (loc) art = await get(loc); }
  else add('rtr.ch Sitemap ' + ym, false, sm.why);
  if (art) add('rtr.ch Artikelseite', art.ok && /srf:urn/.test(art.body), art.ok ? (/srf:urn/.test(art.body) ? '' : 'Meta srf:urn fehlt') : art.why);
  // nächster Abstimmungssonntag innerhalb von 45 Tagen: sind Titel da? (admin.ch sperrt den Abruf, die Titel werden von Hand im Worker votaziuns nachgetragen)
  try {
    const row = await metaGet(env, 'votedates'); let dates = VOTE_SEED; try { if (row) dates = [...new Set([...VOTE_SEED, ...(JSON.parse(row.v).dates || [])])].sort(); } catch (e) {}
    const today = now.toISOString().slice(0, 10), nx = dates.find(d => d >= today);
    if (nx) {
      const days = Math.round((Date.parse(nx) - Date.parse(today)) / 864e5);
      if (days <= 45) {
        const t = await get('https://votaziuns.rtr-tools.workers.dev/titles/' + nx.replace(/-/g, ''), true);
        let n = 0; try { n = JSON.parse(t.body || '[]'); n = Array.isArray(n) ? n.length : Object.keys(n.titles || n || {}).length; } catch (e) {}
        add('Titel für ' + nx.split('-').reverse().join('.'), t.ok && n > 0, t.ok ? (n > 0 ? 'in ' + days + ' Tagen' : 'noch keine, Abstimmung in ' + days + ' Tagen') : t.why);
      }
    }
  } catch (e) {}
  // Cloudflare-Kontingent: höchster Tagesverbrauch der letzten 7 Tage
  try {
    await ensureViews(env);
    const { results: [u] } = await env.DB.prepare("SELECT MAX(r) r, MAX(w) w FROM usage WHERE day >= date('now', '-7 day')").all();
    const pr = (u?.r || 0) / LIMIT_READ * 100, pw = (u?.w || 0) / LIMIT_WRITE * 100;
    add('Cloudflare Spitze 7 Tage', pr < 80 && pw < 80, `gelesen ${Math.round(pr)} % · geschrieben ${Math.round(pw)} %`);
  } catch (e) { add('Cloudflare Kontingent', false, 'nicht lesbar'); }
  // Backup
  if (env.KDRIVE_TOKEN) {
    const bk = await metaGet(env, 'backup'), t = bk ? new Date(bk.ts.replace(' ', 'T') + 'Z') : null, d = t ? Math.floor((Date.now() - t) / 864e5) : null;
    add('Backup kDrive', d !== null && d <= 8, d === null ? 'noch nie' : 'vor ' + d + (d === 1 ? ' Tag' : ' Tagen'));
  }
  const bad = rows.filter(r => !r[1]);
  await teams(env, {
    title: (bad.length ? '⚠ ' : '✅ ') + 'Check emnil tools.dombuzz.ch',
    warn: !!bad.length,
    facts: rows.map(([k, ok, d]) => [(ok ? '✅ ' : '❌ ') + k, d || (ok ? 'ok' : 'Fehler')]),
    text: bad.length ? bad.length + (bad.length === 1 ? ' Punkt braucht' : ' Punkte brauchen') + ' Aufmerksamkeit. Nicht automatisch prüfbar: SharePoint-Bookmarklets und VimBiz-PDFs (Login nötig).' : 'Alles in Ordnung. Nicht automatisch prüfbar: SharePoint-Bookmarklets und VimBiz-PDFs (Login nötig).',
  });
}

// Monatsbericht am 1.: nur als Teams-Karte
const MONTHS_RM = ['schaner', 'favrer', 'mars', 'avrigl', 'matg', 'zercladur', 'fanadur', 'avust', 'settember', 'october', 'november', 'december'];
async function monthlyReport(env, ctx) {
  const now = new Date(), y = now.getUTCMonth() ? now.getUTCFullYear() : now.getUTCFullYear() - 1, mo = (now.getUTCMonth() + 11) % 12;
  const key = `${y}-${String(mo + 1).padStart(2, '0')}`, label = MONTHS_RM[mo] + ' ' + y;
  const res = await handle(new Request('https://worker/ranking?range=' + key), env, ctx);
  const d = res.ok ? await res.json() : null;
  let ok = false;
  if (d) {
    const main = (d.uses || []).filter(x => !x.tool.startsWith('lab-') && (x.count || x.likes)), lab = (d.uses || []).filter(x => x.tool.startsWith('lab-') && (x.count || x.likes));
    const line = x => `${x.name || x.tool}: ${x.count} duvrà · ♥ ${x.likes || 0} · ${d.views?.[x.tool] || 0} visitas`;
    const facts = [['Duvrà', d.usesTotal || 0], ['♥', d.total || 0], ['Visitas', d.viewsTotal || 0], ['Visitaders', d.clients || 0], ['Turnads (≥ 2 dis)', d.returning || 0]];
    if (d.savedTotal) { const m = Math.round(d.savedTotal); facts.push(['Temp spargnà (stimaziun)', m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`]); }
    // /game-Profile und Artikel auf rtr.ch (ganzer Monat)
    try { const g = await gameMonthStats(env, GROUP, key); facts.push(['Profils (game)', g.profiles], ['Profils novs', g.created], ['Profils activs', g.active], ['Acziuns (profils)', g.acts], ['Artitgels averts (profils)', g.art], ['Badges (profils)', g.badges]);
      if (g.topSeria) facts.push(['Pli lunga seria', `${g.topSeria} ${g.topSeria === 1 ? 'di' : 'dis'} · ${g.topSeriaNames.join(', ')}`]); if (g.topName) facts.push(['Profil il pli activ', g.topName]); } catch (e) { await reportError(env, 'monthly game', e); }
    try { const a = await countArtMonth(env, key), c = await challengeMonth(env, key); facts.push(['Artitgels sin rtr.ch', a.total], ['… Novitads / Sport / Cultura', `${a.novitads} / ${a.sport} / ${a.cultura}`], ['Averts en l\'Artitgel-challenge', `${c.opened} da ${a.total}${a.total ? ' (' + Math.round(c.opened / a.total * 100) + ' %)' : ''}`]); } catch (e) { await reportError(env, 'monthly art', e); }
    // meistgenutztes Tool, Feedbacks, beliebteste Tageszeit und aktivster Wochentag
    try {
      const top = main[0]; if (top) facts.push(['Tool il pli duvrà', `${top.name || top.tool} (${top.count})`]);
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, tool TEXT NOT NULL, name TEXT, text TEXT NOT NULL, iph TEXT)').run();
      const nx = new Date(Date.UTC(y, mo + 1, 1)).toISOString().slice(0, 10), { results: [fb] } = await env.DB.prepare('SELECT COUNT(*) n FROM feedback WHERE ts >= ?1 AND ts < ?2').bind(key + '-01', nx).all();
      facts.push(['Feedbacks', fb.n]);
      const hr = await handle(new Request('https://worker/hourly?range=' + key), env, ctx), hd = hr.ok ? await hr.json() : null;
      if (hd && hd.uses && hd.uses.length) {
        const fh = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', hourCycle: 'h23' }), fd = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', weekday: 'long' });
        const H = Array(24).fill(0), W = {};
        for (const { h, n } of hd.uses) { const dt = new Date(h.replace(' ', 'T') + ':00:00Z'); H[+fh.format(dt)] += n; const w = fd.format(dt); W[w] = (W[w] || 0) + n; }
        const ph = H.indexOf(Math.max(...H)), pw = Object.entries(W).sort((a, b) => b[1] - a[1])[0][0];
        const WD = { Monday: 'glindesdi', Tuesday: 'mardi', Wednesday: 'mesemna', Thursday: 'gievgia', Friday: 'venderdi', Saturday: 'sonda', Sunday: 'dumengia' };
        facts.push(['Ura la pli activa', `${String(ph).padStart(2, '0')}–${String((ph + 1) % 24).padStart(2, '0')}`], ['Di il pli activ', WD[pw] || pw]);
      }
    } catch (e) { await reportError(env, 'monthly extra', e); }
    const text = main.length ? main.map((x, i) => `${i + 1}. ${line(x)}`).join('\n\n') + (lab.length ? '\n\n**Lab:** ' + lab.map(line).join(' · ') : '') : 'Nagina utilisaziun quest mais.';
    const t = await teams(env, { title: 'Statistica tools.dombuzz.ch – ' + label, facts, text });
    ok = t;
    await metaSet(env, 'mail', JSON.stringify({ status: ok ? 'ok' : 'fail', month: key, teams: t }));
  } else await metaSet(env, 'mail', JSON.stringify({ status: 'fail', month: key }));
  return ok;
}
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ---- Datensicherung: /export (nur mit Passwort) – alle Tabellen als JSON zum Herunterladen ----
async function exportData(request, env) {
  const data = await collectData(env), rows = Object.values(data.tables).reduce((t, a) => t + a.length, 0);
  await metaSet(env, 'backup:download', JSON.stringify({ rows }));
  return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="dombuzz-backup-${data.created.slice(0, 10)}.json"`, 'Cache-Control': 'no-store', ...cors(request) } });
}
async function collectData(env) {
  const { results: tabs } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'cache' AND name NOT LIKE 'art\\_%' ESCAPE '\\' AND name <> 'art' ORDER BY name").all();
  const data = { created: new Date().toISOString(), database: 'dombuzz-likes', tables: {} };
  for (const { name } of tabs) data.tables[name] = (await env.DB.prepare('SELECT * FROM "' + name.replace(/"/g, '') + '"').all()).results;
  return data;
}
// Sicherung in kDrive (Infomaniak-API): Secret KDRIVE_TOKEN (Scope «drive»), Variablen KDRIVE_DRIVE_ID und KDRIVE_DIR_ID (Ordner)
async function backupToKdrive(env) {
  if (!env.KDRIVE_TOKEN || !env.KDRIVE_DRIVE_ID || !env.KDRIVE_DIR_ID) return { ok: false, error: 'unset' };
  const data = await collectData(env), rows = Object.values(data.tables).reduce((t, a) => t + a.length, 0);
  const body = new TextEncoder().encode(JSON.stringify(data)), name = 'dombuzz-backup-' + data.created.slice(0, 10) + '.json';
  const q = new URLSearchParams({ directory_id: env.KDRIVE_DIR_ID, file_name: name, total_size: String(body.length), conflict: 'version' });
  const r = await fetch(`https://api.infomaniak.com/3/drive/${env.KDRIVE_DRIVE_ID}/upload?` + q, { method: 'POST', headers: { Authorization: 'Bearer ' + env.KDRIVE_TOKEN, 'Content-Type': 'application/octet-stream' }, body }).catch(e => ({ ok: false, status: 0, text: async () => String(e) }));
  if (!r.ok) { const t = await r.text().catch(() => ''); return { ok: false, error: (r.status || '') + ' ' + t.slice(0, 200) }; }
  await metaSet(env, 'backup', JSON.stringify({ rows, bytes: body.length, file: name, where: 'kdrive' }));
  return { ok: true, rows, file: name };
}

async function handle(request, env, ctx) {
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(request) });

    try {
      // Monats-Mail meldet sich nach dem Versand: /mailsent?s=ok|fail&m=YYYY-MM (aufgerufen vom geplanten Task)
      if (request.method === 'GET' && parts[0] === 'mailsent' && parts.length === 1) {
        const st = url.searchParams.get('s') === 'fail' ? 'fail' : 'ok', mo = /^\d{4}-(0[1-9]|1[0-2])$/.test(url.searchParams.get('m') || '') ? url.searchParams.get('m') : '';
        await env.DB.prepare('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT, ts TEXT NOT NULL)').run();
        await env.DB.prepare("INSERT INTO meta (k, v, ts) VALUES ('mail', ?1, datetime('now')) ON CONFLICT(k) DO UPDATE SET v = ?1, ts = datetime('now')").bind(JSON.stringify({ status: st, month: mo })).run();
        return json({ ok: true }, request);
      }

      // Dashboard-Box «Detagls»: Worker-Version und Monats-Mail
      if (request.method === 'GET' && parts[0] === 'insights' && parts.length === 1) {
        await ensureViews(env);
        await env.DB.prepare('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT, ts TEXT NOT NULL)').run();
        const { results: [mr] } = await env.DB.prepare("SELECT v, ts FROM meta WHERE k = 'mail'").all();
        let mail = null; if (mr) { try { mail = { ...JSON.parse(mr.v), ts: mr.ts }; } catch (e) {} }
        const vm = env.CF_VERSION_METADATA || null, bk = await metaGet(env, 'backup');
        let backup = null; if (bk) { try { backup = { ...JSON.parse(bk.v), ts: bk.ts }; } catch (e) {} }
        return json({
          worker: vm ? { id: vm.id, tag: vm.tag || '', deployed: vm.timestamp } : null,
          mail, backup, teams: !!env.TEAMS_WEBHOOK_URL, kdrive: !!(env.KDRIVE_TOKEN && env.KDRIVE_DRIVE_ID && env.KDRIVE_DIR_ID),
        }, request);
      }

      // Verwaltung der /game-Profile (nur mit Passwort wie /feedback): Liste, löschen, Punkte zurücksetzen
      if (parts[0] === 'gadmin' && parts.length <= 2) {
        const a = await fbAuth(request, env);
        if (a !== 'ok') return json({ error: a === 'unset' ? 'unset' : 'auth' }, request, a === 'unset' ? 503 : 401);
        let r2 = null;
        if (request.method === 'GET' && parts.length === 1) r2 = await gameAdminList(env, GROUP);
        else if (request.method === 'POST' && parts.length === 2) {
          if (!ALLOWED_ORIGINS.includes(request.headers.get('Origin') || '')) return json({ error: 'origin' }, request, 403);
          let b = {}; try { b = (await request.json()) || {}; } catch (e) {}
          if (parts[1] === 'delete') r2 = await gameAdminDelete(env, b.id);
          else if (parts[1] === 'reset') r2 = await gameAdminReset(env, b.id);
        }
        if (r2) return json(r2.data, request, r2.status);
      }

      // /game: Profile (Name + Wiederherstellungscode) und Rangliste
      if (parts[0] === 'game') {
        if (request.method === 'POST' && !ALLOWED_ORIGINS.includes(request.headers.get('Origin') || '')) return json({ error: 'origin' }, request, 403);
        const r = await gameRoute(request, env, url, parts, GROUP);
        if (r) return json(r.data, request, r.status);
      }

      // «Artitgel-challenge»: Übersicht (GET /chatta/overview) und «geöffnet» melden (POST /chatta/open?u=<URL>)
      if (request.method === 'GET' && parts[0] === 'chatta' && parts[1] === 'overview' && parts.length === 2) return json(await chattaOverview(env), request);
      if (request.method === 'POST' && parts[0] === 'chatta' && parts[1] === 'open' && parts.length === 2) return json(await chattaOpen(env, url.searchParams.get('u'), url.searchParams.get('c')), request);

      // «Chatta Schweiz»: Liste (?list=1) oder direkt Weiterleitung auf einen Zufallsartikel
      if (request.method === 'GET' && parts[0] === 'chatta' && parts.length === 1) {
        const items = await rtrRecent(30);
        if (url.searchParams.get('list') === '1') return json({ count: items.length, items }, request);
        if (!items.length) return Response.redirect('https://www.rtr.ch/novitads', 302);
        const pick = items[Math.floor(Math.random() * items.length)];
        return new Response(null, { status: 302, headers: { Location: pick, 'Cache-Control': 'no-store' } });
      }

      // Eigene Suche in rtr.ch (Tschertga): /art?q&from&to&section&sort&page, /art/status
      if (request.method === 'GET' && parts[0] === 'art' && parts.length <= 2) {
        if (parts[1] === 'status') {
          const st = await artStatus(env);
          // Nur falls der Cron ausgefallen ist (letzter Lauf > 45 Min.): Aufruf der Seite stösst einen Crawl-Lauf an – sonst würde jeder Seitenaufruf zusätzlich crawlen
          if (!st.last || Date.now() - Date.parse(st.last.at) > 45 * 60e3) ctx.waitUntil(crawlStep(env).catch(() => {}));
          st.used = await readsToday(env); st.budget = searchBudget(); // für die Anzeige «Contingent oz»
          return json(st, request);
        }
        if (parts[1] === 'count') return json(await countArt(env), request);
        if (parts[1]) return json({ error: 'notfound' }, request, 404);
        if (!SEARCH_ON) return json({ disabled: true, items: [], total: 0 }, request, 503);
        // Tagesbudget: ab 20 % des Lesekontingents (alle Tools zusammen) pausiert die Suche bis 00:00 UTC
        if (await readsToday(env) >= searchBudget()) return json({ paused: true, items: [], more: false, years: [], sections: [] }, request);
        const g = k => (url.searchParams.get(k) || '').slice(0, 200);
        const out = await searchArt(env, { q: g('q'), from: g('from'), to: g('to'), section: g('section'), sort: g('sort'), page: g('page'), size: g('size') });
        return json(out, request);
      }

      // «Links d'artitgels» (beta): /artitgel?u=<ID, URN-Link oder URL cun text von rtr.ch oder srf.ch>[&s=srf bei blosser ID]
      if (request.method === 'GET' && parts[0] === 'artitgel' && parts.length === 1) {
        const u = (url.searchParams.get('u') || '').trim().slice(0, 500);
        if (!u) return json({ error: 'input' }, request, 400);
        const res = await rtrArticle(u, url.searchParams.get('s') || '');
        return json(res, request, res.error ? (res.error === 'notfound' || res.error === 'noid' ? 404 : 400) : 200);
      }

      // Total pro Tool
      if (request.method === 'GET' && parts[0] === 'likes' && parts.length === 1) {
        const { results } = await env.DB.prepare('SELECT tool, count FROM likes').all();
        return json(Object.fromEntries(merge(results).map(r => [r.tool, r.count])), request);
      }

      // Zahlen pro Stunde (UTC, 'YYYY-MM-DD HH') für /statsB: Wochenraster, Kurve der letzten 24 Stunden und Rekorde
      // GET /hourly?range=…  -> {range, uses:[{h, n}], views:[{h, n}]} (Tools ohne Lab; gleiche Filter wie /ranking)
      if (request.method === 'GET' && parts[0] === 'hourly' && parts.length === 1) {
        await ensureViews(env);
        const rq = url.searchParams.get('range') || '';
        const range = ['all', 'today', 'week', '30d', 'month', 'lastmonth', '24h'].includes(rq) || /^\d{4}-(0[1-9]|1[0-2])$/.test(rq) ? rq : 'all';
        const p = range === '24h' ? { from: sqlDate(new Date(Date.now() - 25 * 36e5)), to: null } : period(range);
        const out = { range };
        for (const tbl of ['uses', 'views']) {
          const { results } = await env.DB
            .prepare(`SELECT substr(ts, 1, 13) AS h, tool, COUNT(*) AS n FROM ${tbl} WHERE ts >= ?1 AND ts < ?2 AND ${NO_STATS_SQL} AND ${EX(tbl)} GROUP BY h, tool`)
            .bind(p?.from ?? '0', p?.to ?? '9999').all();
          const m = {};
          // nur Tools: Lab und «Autras paginas» (Startseite, /top, /game, 404) zählen hier nicht
          for (const r of results) { const t = grp(r.tool); if (t.startsWith('lab-') || OTHER_PAGES.has(t)) continue; m[r.h] = (m[r.h] || 0) + r.n; }
          out[tbl] = Object.entries(m).sort((a, b) => a[0].localeCompare(b[0])).map(([h, n]) => ({ h, n }));
        }
        return json(out, request);
      }

      // Rangliste für einen Zeitraum
      if (request.method === 'GET' && parts[0] === 'ranking' && parts.length === 1) {
        await ensureViews(env); // Tabelle «excl» muss vor den Abfragen bestehen
        const rq = url.searchParams.get('range') || '';
        const range = ['all', 'today', 'week', '30d', 'month', 'lastmonth'].includes(rq) || /^\d{4}-(0[1-9]|1[0-2])$/.test(rq) ? rq : 'all';
        const p = period(range);
        const F = p?.from ?? '0', T = p?.to ?? '9999', pr = q => env.DB.prepare(q);
        // alle Abfragen in einem einzigen Aufruf an die Datenbank (statt nacheinander): deutlich schnellere Antwort
        const [resultsRaw, usesRaw, viewRows, themeRows, toneRows, clientRows, retRows, nwRows, ucRows, favRows, favNowRows, fcRows, fpRows, shRows, userRows, socUserRows] = (await env.DB.batch([
          p ? pr('SELECT tool, COUNT(*) AS count FROM clicks WHERE ts >= ?1 AND ts < ?2 GROUP BY tool ORDER BY count DESC').bind(p.from, p.to ?? '9999')
            : pr('SELECT tool, count FROM likes ORDER BY count DESC'),
          pr('SELECT tool, COUNT(*) AS count FROM uses WHERE ' + EX('uses') + ' AND ts >= ?1 AND ts < ?2 GROUP BY tool ORDER BY count DESC').bind(F, T),
          pr('SELECT tool, COUNT(*) AS count FROM views WHERE ' + NO_STATS_SQL + ' AND ' + EX('views') + ' AND ts >= ?1 AND ts < ?2 GROUP BY tool').bind(F, T),
          pr('SELECT theme, COUNT(*) AS count, COUNT(DISTINCT cid) AS users FROM views WHERE ' + NO_STATS_SQL + ' AND ' + EX('views') + ' AND ts >= ?1 AND ts < ?2 GROUP BY theme').bind(F, T),
          pr('SELECT tone, COUNT(*) AS count, COUNT(DISTINCT cid) AS users FROM views WHERE ' + NO_STATS_SQL + ' AND ' + EX('views') + ' AND ts >= ?1 AND ts < ?2 GROUP BY tone').bind(F, T),
          pr('SELECT COUNT(DISTINCT cid) AS n FROM views WHERE ' + NO_STATS_SQL + ' AND ' + EX('views') + ' AND cid IS NOT NULL AND ts >= ?1 AND ts < ?2').bind(F, T),
          // wiederkehrend = Besucher, die im Zeitraum an mindestens zwei verschiedenen Tagen (UTC) da waren
          pr('SELECT COUNT(*) AS n FROM (SELECT cid FROM views WHERE ' + NO_STATS_SQL + ' AND ' + EX('views') + ' AND cid IS NOT NULL AND ts >= ?1 AND ts < ?2 GROUP BY cid HAVING COUNT(DISTINCT substr(ts, 1, 10)) > 1)').bind(F, T),
          // nur für «quest'emna»: wie viele Besucher dieser Woche zum ersten Mal da waren (Dashboard-Kacheln)
          range === 'week'
            ? pr('SELECT SUM(CASE WHEN first >= ?1 THEN 1 ELSE 0 END) AS n FROM (SELECT cid, MIN(ts) AS first, MAX(ts) AS last FROM views WHERE ' + NO_STATS_SQL + ' AND ' + EX('views') + ' AND cid IS NOT NULL GROUP BY cid) WHERE last >= ?1').bind(p.from)
            : pr('SELECT 0 AS n'),
          // Nutzungen pro Besucher: Durchschnitt unter den Besuchern, die mindestens eine Nutzung ausgelöst haben (nur Nutzungen mit Kennung)
          pr('SELECT COUNT(*) AS n, COUNT(DISTINCT cid) AS c FROM uses WHERE ' + NO_STATS_SQL + ' AND ' + EX('uses') + ' AND cid IS NOT NULL AND ts >= ?1 AND ts < ?2').bind(F, T),
          // Favurits: wie oft ☆ im Zeitraum gesetzt wurde (favs) und wie viele aktuell markiert sind (favsNow = gesetzt − entfernt, gesamthaft)
          pr('SELECT tool, SUM(added) AS adds FROM favs WHERE COALESCE(sync, 0) = 0 AND ' + EX('favs') + ' AND ts >= ?1 AND ts < ?2 GROUP BY tool').bind(F, T),
          pr('SELECT tool, SUM(CASE WHEN added = 1 THEN 1 ELSE -1 END) AS n FROM favs WHERE ' + EX('favs') + ' GROUP BY tool'),
          // Geräte mit Favoriten: aktuell (mindestens ein ★ gesetzt) und im Zeitraum (mindestens ein ★ gesetzt)
          pr('SELECT COUNT(DISTINCT cid) AS n FROM (SELECT cid, tool, SUM(CASE WHEN added = 1 THEN 1 ELSE -1 END) AS k FROM favs WHERE cid IS NOT NULL AND ' + EX('favs') + ' GROUP BY cid, tool HAVING k > 0)'),
          pr('SELECT COUNT(DISTINCT cid) AS n FROM favs WHERE cid IS NOT NULL AND added = 1 AND COALESCE(sync, 0) = 0 AND ' + EX('favs') + ' AND ts >= ?1 AND ts < ?2').bind(F, T),
          // Hintergrund-Shader (Social): Aufrufe und Besucher je Variante
          pr('SELECT shader, COUNT(*) AS count, COUNT(DISTINCT cid) AS users FROM views WHERE shader IS NOT NULL AND ' + NO_STATS_SQL + ' AND ' + EX('views') + ' AND ts >= ?1 AND ts < ?2 GROUP BY shader').bind(F, T),
          // Besucher (verschiedene Kennungen) pro Tool, Seiten einer Gruppe zusammen gezählt; Nutzungen ohne Kennung (ältere) fehlen hier
          pr('SELECT ' + GROUP_CASE + ' AS g, COUNT(DISTINCT cid) AS users FROM uses WHERE cid IS NOT NULL AND ' + EX('uses') + ' AND ts >= ?1 AND ts < ?2 GROUP BY g').bind(F, T),
          pr('SELECT COUNT(DISTINCT cid) AS users FROM uses WHERE ' + GROUP_CASE + " LIKE 'social-%' AND cid IS NOT NULL AND " + EX('uses') + ' AND ts >= ?1 AND ts < ?2').bind(F, T),
        ])).map(x => x.results);
        const results = merge(resultsRaw).sort((a, b) => b.count - a.count);
        const total = results.reduce((t, r) => t + r.count, 0);
        const heart = Object.fromEntries(results.map(r => [r.tool, r.count]));
        const useMap = Object.fromEntries(merge(usesRaw).map(r => [r.tool, r.count]));
        const userMap = Object.fromEntries(userRows.filter(r => !NO_STATS.has(r.g)).map(r => [r.g, r.users]));
        userMap['tools-social'] = socUserRows[0]?.users || 0; // Zeile «Tools social» im Dashboard
        // optional: scope=main (ohne Lab) oder scope=lab (nur Lab)
        const scope = url.searchParams.get('scope');
        const inScope = t => scope === 'main' ? !t.startsWith('lab-') : scope === 'lab' ? t.startsWith('lab-') : true;
        // wie auf der Statistikseite: Nutzungen, dann Likes (beide absteigend), dann Name
        const uses = [...new Set([...Object.keys(useMap), ...Object.keys(heart)])].filter(inScope)
          .map(t => ({ tool: t, name: NAMES[t] || t, count: useMap[t] || 0, likes: heart[t] || 0, users: userMap[t] || 0 }))
          .filter(r => r.count || r.likes)
          .sort((a, b) => b.count - a.count || b.likes - a.likes || a.name.localeCompare(b.name, 'de'));
        const usesTotal = uses.reduce((t, r) => t + r.count, 0);
        // Zeitersparnis (Minuten) pro Tool: Nutzungen × Schätzwert, aus den Rohdaten pro Seite, dann unter der Gruppe zusammengezählt
        const saved = {};
        for (const r of usesRaw) { const m = savedMin(r.tool) * r.count, t = grp(r.tool); if (m && inScope(t)) saved[t] = Math.round(((saved[t] || 0) + m) * 10) / 10; }
        const savedTotal = Math.round(Object.values(saved).reduce((t, n) => t + n, 0) * 10) / 10;
        const views = Object.fromEntries(merge(viewRows).map(r => [r.tool, r.count]));
        const viewsTotal = merge(viewRows).reduce((t, r) => t + r.count, 0);
        const themes = { light: 0, dark: 0, unknown: 0, lightUsers: 0, darkUsers: 0 };
        for (const r of themeRows) { themes[r.theme === 'light' || r.theme === 'dark' ? r.theme : 'unknown'] += r.count; if (r.theme === 'light') themes.lightUsers = r.users; else if (r.theme === 'dark') themes.darkUsers = r.users; } // Besucher je Variante (ein Besucher kann in beiden vorkommen)
        const tones = { soft: 0, normal: 0, unknown: 0, softUsers: 0, normalUsers: 0 };
        for (const r of toneRows) { if (r.tone === 'soft') { tones.soft += r.count; tones.softUsers += r.users; } else if (r.tone === 'normal') { tones.normal += r.count; tones.normalUsers += r.users; } else tones.unknown += r.count; }
        const shaders = Object.fromEntries(shRows.map(r => [r.shader, { count: r.count, users: r.users }]));
        const clients = clientRows[0]?.n || 0;
        const returning = retRows[0]?.n || 0;
        const newClients = range === 'week' ? (nwRows[0]?.n || 0) : null;
        const usingClients = ucRows[0]?.c || 0;
        const usesPerClient = usingClients ? Math.round((ucRows[0].n / usingClients) * 10) / 10 : 0;
        const favs = Object.fromEntries(favRows.filter(r => r.adds).map(r => [r.tool, r.adds]));
        const favsNow = Object.fromEntries(favNowRows.map(r => [r.tool, Math.max(0, r.n)]));
        const favsTotal = Object.values(favs).reduce((t, n) => t + n, 0);
        const fc = fcRows[0], fp = fpRows[0];
        const out = { range, from: p?.from ?? null, to: p?.to ?? null, newClients, total, items: results, usesTotal, uses, saved, savedTotal, views, viewsTotal, themes, tones, shaders, clients, returning, usingClients, usesPerClient, favs, favsNow, favsTotal, favClients: fc?.n || 0, favClientsPeriod: fp?.n || 0 };
        // optional &daily=1: Rohdaten pro Tag und Tool (UTC) -> daily: [{day, tool, uses, likes, views}]
        if (url.searchParams.get('daily') === '1') {
          const from = p?.from ?? '0', to = p?.to ?? '9999';
          const day = {};
          for (const [tbl, key] of [['uses', 'uses'], ['clicks', 'likes'], ['views', 'views']]) {
            const { results: rr } = await env.DB
              .prepare(`SELECT substr(ts, 1, 10) AS day, tool, COUNT(*) AS count FROM ${tbl} WHERE ts >= ?1 AND ts < ?2${' AND ' + NO_STATS_SQL}${tbl === 'clicks' ? '' : ' AND ' + EX(tbl)} GROUP BY day, tool`)
              .bind(from, to).all();
            for (const r of merge(rr)) { const k = r.day + '|' + r.tool; (day[k] ||= { day: r.day, tool: r.tool, uses: 0, likes: 0, views: 0 })[key] = r.count; }
          }
          out.daily = Object.values(day).sort((a, b) => a.day.localeCompare(b.day) || a.tool.localeCompare(b.tool));
        }
        return json(out, request);
      }

      // Ein Like dazuzählen
      // POST /exclude?c=<cid>: Modus test meldet das Gerät; seine bisherigen Aufrufe, Nutzungen und Favoriten zählen nicht mehr
      if (request.method === 'POST' && parts[0] === 'exclude' && parts.length === 1) {
        const c = url.searchParams.get('c');
        if (!c || !/^[A-Za-z0-9-]{8,40}$/.test(c)) return json({ error: 'cid' }, request, 400);
        await ensureViews(env);
        await env.DB.prepare("INSERT INTO excl (cid, ts) VALUES (?1, datetime('now')) ON CONFLICT(cid) DO UPDATE SET ts = datetime('now')").bind(c).run();
       
        return json({ ok: true }, request);
      }

      if (request.method === 'POST' && parts[0] === 'like' && parts.length === 2) {
        const origin = request.headers.get('Origin') || '';
        if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: 'origin' }, request, 403);
        const tool = decodeURIComponent(parts[1]);
        if (!TOOL_NAME.test(tool)) return json({ error: 'tool' }, request, 400);
        if (NO_STATS.has(tool)) return json({ ok: true }, request); // nicht erfassen
        const [, upd] = await env.DB.batch([
          env.DB.prepare("INSERT INTO clicks (tool, ts) VALUES (?1, datetime('now'))").bind(tool),
          env.DB.prepare(
            `INSERT INTO likes (tool, count, updated) VALUES (?1, 1, datetime('now'))
             ON CONFLICT(tool) DO UPDATE SET count = count + 1, updated = datetime('now')
             RETURNING count`).bind(tool),
        ]);
        return json({ tool, count: upd.results[0].count }, request);
      }

      // ☆ auf der Startseite gesetzt (?a=1) oder entfernt (?a=0)
      if (request.method === 'POST' && parts[0] === 'fav' && parts.length === 2) {
        const origin = request.headers.get('Origin') || '';
        if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: 'origin' }, request, 403);
        const tool = decodeURIComponent(parts[1]);
        if (!TOOL_NAME.test(tool)) return json({ error: 'tool' }, request, 400);
        await ensureViews(env);
        const c = url.searchParams.get('c'), cid = c && /^[A-Za-z0-9-]{8,40}$/.test(c) ? c : null;
        await env.DB.prepare("INSERT INTO favs (tool, ts, cid, added) VALUES (?1, datetime('now'), ?2, ?3)").bind(tool, cid, url.searchParams.get('a') === '0' ? 0 : 1).run();
        return json({ ok: true }, request);
      }

      // Favoriten abgleichen: das Gerät meldet seine aktuellen ★ (?t=a,b,c). Der Worker trägt nur die Differenz zu seinem Stand nach
      // (sync = 1), damit «actualmain» den echten Stand zeigt – auch für Favoriten, die vor der Zählung gesetzt wurden.
      if (request.method === 'POST' && parts[0] === 'favsync' && parts.length === 1) {
        const origin = request.headers.get('Origin') || '';
        if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: 'origin' }, request, 403);
        const c = url.searchParams.get('c'), cid = c && /^[A-Za-z0-9-]{8,40}$/.test(c) ? c : null;
        if (!cid) return json({ error: 'cid' }, request, 400);
        const want = [...new Set((url.searchParams.get('t') || '').split(',').filter(Boolean))];
        if (want.length > 40 || want.some(t => !TOOL_NAME.test(t))) return json({ error: 'tool' }, request, 400);
        await ensureViews(env);
        const { results: cur } = await env.DB.prepare('SELECT tool, SUM(CASE WHEN added = 1 THEN 1 ELSE -1 END) AS n FROM favs WHERE cid = ?1 GROUP BY tool').bind(cid).all();
        const net = Object.fromEntries(cur.map(r => [r.tool, r.n]));
        const ins = [];
        const add = (tool, added, times) => { for (let i = 0; i < Math.min(times, 5); i++) ins.push(env.DB.prepare("INSERT INTO favs (tool, ts, cid, added, sync) VALUES (?1, datetime('now'), ?2, ?3, 1)").bind(tool, cid, added)); };
        for (const t of want) if ((net[t] || 0) < 1) add(t, 1, 1 - (net[t] || 0));
        for (const t of Object.keys(net)) if (!want.includes(t) && net[t] > 0) add(t, 0, net[t]);
        if (ins.length) await env.DB.batch(ins);
        return json({ ok: true, changed: ins.length }, request);
      }

      // Eine Nutzung zählen (like.js schickt das höchstens einmal pro Seitenaufruf)
      if (request.method === 'POST' && parts[0] === 'use' && parts.length === 2) {
        const origin = request.headers.get('Origin') || '';
        if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: 'origin' }, request, 403);
        const tool = decodeURIComponent(parts[1]);
        if (!TOOL_NAME.test(tool)) return json({ error: 'tool' }, request, 400);
        if (NO_STATS.has(tool)) return json({ ok: true }, request); // nicht erfassen
        await ensureViews(env); // legt auch die Spalte uses.cid an
        const c = url.searchParams.get('c'), cid = c && /^[A-Za-z0-9-]{8,40}$/.test(c) ? c : null; // anonyme Besucher-Kennung
        await env.DB.prepare("INSERT INTO uses (tool, ts, cid) VALUES (?1, datetime('now'), ?2)").bind(tool, cid).run();
        return json({ ok: true }, request);
      }

      // Einen Seitenaufruf zählen (einmal pro Seitenaufruf, nur Tool-Name und Zeitpunkt)
      if (request.method === 'POST' && parts[0] === 'view' && parts.length === 2) {
        const origin = request.headers.get('Origin') || '';
        if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: 'origin' }, request, 403);
        const tool = decodeURIComponent(parts[1]);
        if (!TOOL_NAME.test(tool)) return json({ error: 'tool' }, request, 400);
        if (NO_STATS.has(tool)) return json({ ok: true }, request); // Statistikseite und Tools im Hintergrund werden nicht gezählt
        await ensureViews(env);
        const t = url.searchParams.get('t'), theme = t === 'light' || t === 'dark' ? t : null; // angezeigte Darstellung
        const c = url.searchParams.get('c'), cid = c && /^[A-Za-z0-9-]{8,40}$/.test(c) ? c : null; // anonyme Besucher-Kennung
        const tone = url.searchParams.get('s') === '1' ? 'soft' : url.searchParams.get('s') === '0' ? 'normal' : null; // Farbstärke (soft = Sättigung reduziert)
        const bgp = url.searchParams.get('b'), shader = /^(soA|soT|labA|soK|soS|soU|soN|soH|soR|soG|soV|soF|soL|soW|gen|off|rnd)$/.test(bgp || '') ? bgp : null; // gewählter Hintergrund-Shader (nur Social)
        await env.DB.prepare("INSERT INTO views (tool, ts, theme, cid, tone, shader) VALUES (?1, datetime('now'), ?2, ?3, ?4, ?5)").bind(tool, theme, cid, tone, shader).run();
        return json({ ok: true }, request);
      }

      // Feedback abgeben
      if (request.method === 'POST' && parts[0] === 'feedback' && parts.length === 1) {
        const origin = request.headers.get('Origin') || '';
        if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: 'origin' }, request, 403);
        let d; try { d = await request.json(); } catch (e) { return json({ error: 'json' }, request, 400); }
        const tool = String(d.tool || ''), text = String(d.text || '').trim(), name = String(d.name || '').trim().slice(0, 60);
        // Seite + offener Tab: Pfad mit #Tab (z. B. /social#novitad), sonst Name des gewählten Tabs (z. B. /maletgs · Rotar + drizzar)
        const pg = String(d.page || '').slice(0, 120), tb = String(d.tab || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40);
        const page = /^\/[A-Za-z0-9\/_.~%#-]*$/.test(pg) ? pg + (tb ? ' · ' + tb : '') : null;
        if (!TOOL_NAME.test(tool) || !text || text.length > 1000) return json({ error: 'input' }, request, 400);
        await ensureFeedback(env);
        // höchstens 5 Meldungen pro Tag und Anschluss (gespeichert wird nur ein Tages-Hash, keine IP)
        const iph = (await sha256((request.headers.get('CF-Connecting-IP') || '') + '|' + new Date().toISOString().slice(0, 10))).slice(0, 16);
        const { results: rc } = await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE iph = ?1 AND ts >= datetime('now', '-1 day')").bind(iph).all();
        if ((rc[0]?.n || 0) >= 5) return json({ error: 'limit' }, request, 429);
        await env.DB.prepare("INSERT INTO feedback (ts, tool, name, text, iph, page) VALUES (datetime('now'), ?1, ?2, ?3, ?4, ?5)").bind(tool, name || null, text, iph, page).run();
        if (ctx && ctx.waitUntil) ctx.waitUntil(fbMail(env, tool, name, text, page).catch(() => {}));
        return json({ ok: true }, request);
      }
      // Feedback lesen (Passwort)
      if (request.method === 'GET' && parts[0] === 'feedback' && parts.length === 1) {
        const a = await fbAuth(request, env);
        if (a !== 'ok') return json({ error: a === 'unset' ? 'unset' : 'auth' }, request, a === 'unset' ? 503 : 401);
        await ensureFeedback(env);
        const { results } = await env.DB.prepare('SELECT id, ts, tool, name, text, status, page, note FROM feedback ORDER BY id DESC LIMIT 1000').all();
        return json({ items: results.map(r => ({ ...r, toolName: NAMES[r.tool] || r.tool })) }, request);
      }
      // Status ändern (Passwort): nov, lavur (En lavur), liquida (Liquidà), stizza (Stizzà, im Papierkorb)
      if (request.method === 'POST' && parts[0] === 'feedback' && parts.length === 3 && parts[2] === 'status') {
        const a = await fbAuth(request, env);
        if (a !== 'ok') return json({ error: a === 'unset' ? 'unset' : 'auth' }, request, a === 'unset' ? 503 : 401);
        let d; try { d = await request.json(); } catch (e) { return json({ error: 'json' }, request, 400); }
        if (!FB_STATUS.includes(d.status)) return json({ error: 'status' }, request, 400);
        await ensureFeedback(env);
        await env.DB.prepare('UPDATE feedback SET status = ?1 WHERE id = ?2').bind(d.status, +parts[1] || 0).run();
        return json({ ok: true }, request);
      }
      // Notiz zu einem Eintrag speichern (Passwort); leere Notiz löscht sie
      if (request.method === 'POST' && parts[0] === 'feedback' && parts.length === 3 && parts[2] === 'note') {
        const a = await fbAuth(request, env);
        if (a !== 'ok') return json({ error: a === 'unset' ? 'unset' : 'auth' }, request, a === 'unset' ? 503 : 401);
        let d; try { d = await request.json(); } catch (e) { return json({ error: 'json' }, request, 400); }
        const note = String(d.note ?? '').trim().slice(0, 2000);
        await ensureFeedback(env);
        await env.DB.prepare('UPDATE feedback SET note = ?1 WHERE id = ?2').bind(note || null, +parts[1] || 0).run();
        return json({ ok: true, note: note || null }, request);
      }
      // Feedback endgültig löschen (Passwort; die Seite bietet das nur im Papierkorb an)
      if (request.method === 'DELETE' && parts[0] === 'feedback' && parts.length === 2) {
        const a = await fbAuth(request, env);
        if (a !== 'ok') return json({ error: a === 'unset' ? 'unset' : 'auth' }, request, a === 'unset' ? 503 : 401);
        await ensureFeedback(env);
        await env.DB.prepare('DELETE FROM feedback WHERE id = ?1').bind(+parts[1] || 0).run();
        return json({ ok: true }, request);
      }

      return json({ error: 'not found' }, request, 404);
    } catch (e) {
      if (ctx) ctx.waitUntil(reportError(env, url.pathname, e));
      return json({ error: 'server' }, request, 500);
    }
}
