// Eigenständiger Worker «votaziuns»: VeWork-Daten (Kanton GR), Abstimmungstermine und CSV für Datawrapper.
// Ohne Datenbank (nur Cache API). Entstanden durch Herauslösen aus worker/index.js; der alte Worker bleibt unverändert, bis umgestellt wird.
// Pfade: /days, /cc/<id>, /csv/<id oder YYYYMMDD_e1>, /dates (zusätzlich mit Präfix /vework/ erreichbar, damit alte Links gleich laufen).
// Einrichtung und Umstellung: worker-votaziuns/README.md

const MONATE = { januar: 1, februar: 2, 'märz': 3, april: 4, mai: 5, juni: 6, juli: 7, august: 8, september: 9, oktober: 10, november: 11, dezember: 12 };

// Grundstock: Abstimmungssonntage laut Bundeskanzlei (bk.admin.ch/de/blanko-abstimmungstermine, Stand 30.11.2026, ohne Nationalratswahlen). Die Tabelle dort ist ein eingebettetes Diagramm von visualize.admin.ch und lässt sich nicht lesen; deshalb von Hand hier, ergänzt um das, was die Monatsabfrage und VeWork melden.
const VOTE_SEED = ['2027-02-28', '2027-06-06', '2028-03-19', '2028-06-11', '2028-09-24', '2028-11-26', '2029-03-04', '2029-05-27', '2029-09-23', '2029-11-25', '2030-03-24', '2030-06-16', '2030-09-22', '2030-11-24', '2031-03-16', '2031-06-08', '2032-02-29', '2032-05-23', '2032-09-26', '2032-11-28', '2033-03-20', '2033-06-12', '2033-09-25', '2033-11-27', '2034-03-12', '2034-06-04', '2034-09-24', '2034-11-26', '2035-02-25', '2035-05-20', '2036-03-16', '2036-06-08', '2036-09-28', '2036-11-30', '2037-03-08', '2037-05-31', '2037-09-27', '2037-11-29', '2038-03-28', '2038-06-20', '2038-09-26', '2038-11-28', '2039-03-13', '2039-06-05', '2040-03-04', '2040-05-27'];
async function scanVoteDates(env, ctx) {
  const srcs = ['https://abstimmungen.gr.ch/json', 'https://www.bk.admin.ch/de/blanko-abstimmungstermine', 'https://www.gr.ch/DE/publikationen/abstimmungenwahlen/abstimmungen/Seiten/AktuelleVorlagen.aspx', 'https://ckan.opendata.swiss/api/3/action/package_show?id=echtzeitdaten-am-abstimmungstag-zu-kantonalen-abstimmungsvorlagen', 'https://ckan.opendata.swiss/api/3/action/package_show?id=echtzeitdaten-am-abstimmungstag-zu-eidgenoessischen-abstimmungsvorlagen'];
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
  // Hauptquelle: die Abstimmungstage, die VeWork selbst meldet (polling_days.json)
  try {
    const pd = await veworkFetch('polling_days.json', ctx, 300, 'csv/'); let c = 0;
    if (pd.status === 200) for (const d of JSON.parse(pd.body).data) if (/^\d{4}-\d\d-\d\d$/.test(d.date || '')) { found.add(d.date); c++; }
    n.polling_days = c;
  } catch (e) { n.polling_days = String(e).slice(0, 80); }
  const dates = [...found].sort();
  return { dates, n, found: found.size };
}
async function veworkDates(env, ctx) {
  const key = new Request('https://vework-cache.dombuzz.ch/votedates5'), cache = caches.default;
  const hit = await cache.match(key);
  const out = d => new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
  if (hit) return out(await hit.json());
  const sc = await scanVoteDates(env, ctx), d = { dates: sc.dates, n: sc.n };
  ctx.waitUntil(cache.put(key, new Response(JSON.stringify(d), { headers: { 'Cache-Control': 'public, max-age=21600' } }))); // 6 h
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
  if (!/^\d+$/.test(id)) return viCsv(id, env, ctx); // Kennung «YYYYMMDD_e1»: aus VoteInfo; reine Zahlen = VeWork-ID (nur für die Sicherungskopie votEmbed_2026)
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

// ---------- VoteInfo (OpenData.swiss, ogd-static.voteinfo-app.ch) ----------
// Ab 2027 die einzige Quelle: Abstimmungsdaten des Kantons Graubünden kommen aus VoteInfo. Fester Host, nur Datum + eidg/kant.
const JSONH = (t, extra) => ({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'X-Fetched', 'X-Fetched': String(t), ...(extra || {}) });
async function viGet(date, kind, ctx, ttl = 60) {
  const key = new Request('https://vework-cache.dombuzz.ch/vi/' + date + kind), cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return { status: 200, body: await hit.text(), t: hit.headers.get('X-Fetched') || Date.now() };
  const r = await fetch('https://ogd-static.voteinfo-app.ch/v1/ogd/sd-t-17-02-' + date + '-' + (kind === 'eidg' ? 'eidgAbstimmung' : 'kantAbstimmung') + '.json', { headers: { 'Accept': 'application/json', 'User-Agent': 'dombuzz-tools' } });
  if (!r.ok) return { status: r.status === 404 ? 404 : 502, body: JSON.stringify({ error: 'voteinfo', status: r.status }), t: Date.now() };
  const body = await r.text(), t = Date.now();
  ctx.waitUntil(cache.put(key, new Response(body, { headers: { 'Cache-Control': 'public, max-age=' + ttl, 'X-Fetched': String(t) } })));
  return { status: 200, body, t };
}
async function voteinfo(date, kind, ctx) {
  const f = await viGet(date, kind, ctx);
  return new Response(f.body, { status: f.status, headers: JSONH(f.t) });
}
const viIsGR = c => String(c.geoLevelnummer) === '18' || c.geoLevelname === 'GR';
const viTitle = t => { const o = {}; (Array.isArray(t) ? t : []).forEach(e => { const x = String((e && e.text) || '').trim(); if (x && e.langKey) o[e.langKey] = x; }); return o; };
const viNum = v => (v == null || isNaN(v)) ? null : +v;
// Vorlagen des Tages (nur Graubünden) mit Kennung «YYYYMMDD_e1» (eidgenössisch) bzw. «YYYYMMDD_gr1» (kantonal) in der Anzeigereihenfolge;
// Gegenvorschlag/Stichfrage bekommen den Buchstaben a, b hinter der Nummer der Hauptvorlage.
function viIssues(date, files) {
  const out = [];
  for (const kind of ['eidg', 'kant']) {
    let items = [];
    const j = files[kind];
    if (kind === 'eidg' && j && j.schweiz) for (const v of j.schweiz.vorlagen || []) { const gr = (v.kantone || []).find(viIsGR) || {}; items.push({ v, res: gr.resultat || null, gem: gr.gemeinden || [] }); }
    if (kind === 'kant' && j && j.kantone) { const gr = j.kantone.find(viIsGR); for (const v of (gr && gr.vorlagen) || []) items.push({ v, res: v.resultat || null, gem: v.gemeinden || [] }); }
    items.sort((a, b) => (a.v.reihenfolgeAnzeige || 0) - (b.v.reihenfolgeAnzeige || 0));
    const pre = kind === 'eidg' ? 'e' : 'gr', num = {}, subs = {}, title = {};
    let n = 0;
    items.forEach(x => { if (x.v.hauptvorlagenId == null) { num[x.v.vorlagenId] = ++n; title[x.v.vorlagenId] = viTitle(x.v.vorlagenTitel); } });
    for (const x of items) {
      const h = x.v.hauptvorlagenId; let code, sub = '';
      if (h == null) code = pre + num[x.v.vorlagenId];
      else { subs[h] = (subs[h] || 0) + 1; code = pre + (num[h] || 0) + String.fromCharCode(96 + subs[h]); sub = subs[h] === 1 ? 'alt' : 'tb'; }
      const own = viTitle(x.v.vorlagenTitel);
      out.push({ code: date + '_' + code, kind, title: (h != null && title[h]) || own, sub, res: x.res, gem: x.gem });
    }
  }
  return out;
}
// Aufbereitung im Format der Karte: Gemeinden als records, Gesamtergebnis in totals
function viCc(it) {
  const recs = it.gem.map(g => {
    const r = g.resultat || {}, ja = viNum(r.jaStimmenInProzent);
    return { bfs_number: String(g.geoLevelnummer), name: { de: g.geoLevelname }, finished: !!r.gebietAusgezaehlt, results: { poll_data: ja == null ? null : { yes_votes_percentage: ja, no_votes_percentage: 100 - ja } } };
  });
  const r = it.res || {}, ja = viNum(r.jaStimmenInProzent);
  return {
    totals: { progress: { number_of_finished_counting_circles: recs.filter(x => x.finished).length, total_number_of_counting_circles: recs.length },
      results: { poll_data: ja == null ? null : { yes_votes_percentage: ja, no_votes_percentage: 100 - ja }, participation: viNum(r.stimmbeteiligungInProzent) } },
    records: recs
  };
}
async function viLoad(date, ctx) {
  const files = {}, ts = {};
  await Promise.all(['eidg', 'kant'].map(async k => { const f = await viGet(date, k, ctx); if (f.status === 200) { try { files[k] = JSON.parse(f.body); ts[k] = f.t; } catch (e) {} } }));
  const items = viIssues(date, files);
  if (items.length) { // fehlende Sprachen (bei kantonalen Vorlagen oft alle ausser Deutsch) aus VeWork ergänzen
    const ve = await veTitles(date, ctx);
    for (const it of items) { const v = ve[it.code]; if (v) { it.title = { ...it.title }; for (const l of ['de', 'rm', 'it']) if (!it.title[l] && v[l]) it.title[l] = v[l]; } }
  }
  return { items, t: Math.max(0, ...Object.values(ts).map(Number)) || Date.now() };
}
// ---------- Vorschau aus admin.ch (deutsche Titel), solange VoteInfo für den Tag noch keine Datei hat ----------
const DE_MON = { januar: 1, februar: 2, 'märz': 3, april: 4, mai: 5, juni: 6, juli: 7, august: 8, september: 9, oktober: 10, november: 11, dezember: 12 };
const htmlTxt = h => String(h).replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&laquo;/g, '«').replace(/&raquo;/g, '»').replace(/\s+/g, ' ').trim();
// Seite «Künftige Abstimmungstermine»: Link «Volksabstimmung vom D. Monat YYYY» -> Medienmitteilung mit nummerierter Liste der Vorlagen
// Titel aus der HTML-Seite einer admin.ch-Mitteilung: 1. <ol><li>, 2. alle <li>/<p> mit «(BBl …)», 3. Zeilen «1. … (BBl …)» im Text
function adminTitles(pg) {
  const clean = x => htmlTxt(x).replace(/^\s*\d+\s*[.)]\s+/, '').replace(/\s*\(BBl[^)]*\)\s*\.?\s*$/, '').trim();
  const ol = pg.match(/<ol\b[^>]*>([\s\S]*?)<\/ol>/i);
  let t = ol ? [...ol[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(x => clean(x[1])).filter(Boolean) : [];
  if (t.length) return t;
  t = [...pg.matchAll(/<(li|p)\b[^>]*>([\s\S]*?)<\/\1>/gi)].filter(x => /\(BBl\s/.test(x[2])).map(x => clean(x[2])).filter(Boolean);
  if (t.length) return t;
  return [...pg.replace(/<\/(li|p|div|h\d)>|<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&laquo;/g, '«').replace(/&raquo;/g, '»').matchAll(/(?:^|\n)[ \t]*\d+\.[ \t]*([^\n]+?\(BBl[^)]*\))/g)].map(x => clean(x[1]));
}
const ADMIN_H = { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'de-CH,de;q=0.9' } };
// admin.ch sperrt Cloudflare-Worker (403): bekannte Titel deshalb fest hinterlegt. Neue Termine hier ergänzen (Quelle: admin.ch → Abstimmungstermine → «Volksabstimmung vom …»).
const ADMIN_SEED = {
  '20270228': [
    'Volksinitiative «Ja zum Importverbot für Stopfleber (Stopfleber-Initiative)»',
    'Volksinitiative «Für ein modernes Bürgerrecht (Demokratie-Initiative)»',
    'Bundesbeschluss vom 19. Juni 2026 über die Genehmigung des Wirtschaftspartnerschaftsabkommens zwischen den EFTA-Staaten und Malaysia',
    'Änderung vom 19. Juni 2026 des Kernenergiegesetzes (KEG)',
    'Änderung vom 19. Juni 2026 des Bundesgesetzes über die Allgemeinverbindlicherklärung von Gesamtarbeitsverträgen (Allgemeinverbindlicherklärung von Mindestlöhnen, die unter kantonalen Mindestlöhnen liegen)'
  ]
};
async function adminPreview(date, ctx, dbg) {
  const key = new Request('https://vework-cache.dombuzz.ch/admin2' + date), cache = caches.default, D = dbg || {};
  if (!dbg) { const hit = await cache.match(key); if (hit) return JSON.parse(await hit.text()); }
  let titles = [];
  if (ADMIN_SEED[date] && !dbg) return ADMIN_SEED[date]; // fest hinterlegt
  try {
    const r1 = await fetch('https://www.admin.ch/de/abstimmungstermine', ADMIN_H), idx = await r1.text();
    D.termine = { status: r1.status, length: idx.length };
    const re = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi; let m, url = null; D.links = [];
    while ((m = re.exec(idx))) {
      const href = m[1].replace(/&amp;/g, '&');
      if (/newnsb/.test(href)) D.links.push([href, htmlTxt(m[2]).slice(0, 80)]);
      const d = htmlTxt(m[2]).match(/Volksabstimmung vom\s+(\d{1,2})\.\s*([A-Za-zäöüÄÖÜ]+)\s+(\d{4})/i);
      if (!d || !DE_MON[d[2].toLowerCase()]) continue;
      const iso = d[3] + String(DE_MON[d[2].toLowerCase()]).padStart(2, '0') + String(+d[1]).padStart(2, '0');
      if (iso === date) { url = new URL(href, 'https://www.admin.ch/'); break; }
    }
    D.url = url && url.href;
    if (url && url.hostname === 'www.admin.ch') {
      const r2 = await fetch(url.href, ADMIN_H), pg = await r2.text(); D.page = { status: r2.status, length: pg.length, hasOl: /<ol\b/i.test(pg), bbl: (pg.match(/\(BBl\s/g) || []).length };
      if (dbg) { const i = pg.indexOf('BBl'); D.around = i < 0 ? '' : pg.slice(Math.max(0, i - 400), i + 200); }
      titles = adminTitles(pg);
    }
  } catch (e) { D.error = String(e).slice(0, 160); titles = []; }
  D.titles = titles;
  if (!dbg) ctx.waitUntil(cache.put(key, new Response(JSON.stringify(titles), { headers: { 'Cache-Control': 'public, max-age=' + (titles.length ? 21600 : 300) } })));
  return titles;
}
// Vorschau von abstimmungen.gr.ch (Onegov Election Day, Archiv-JSON): Titel in de/rm/it schon vor dem Sonntag
const OG_LOC = { de_CH: 'de', rm_CH: 'rm', it_CH: 'it' };
function ogParse(j) {
  const out = [], seen = new Set();
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (o.type === 'vote' && o.title && typeof o.title === 'object') {
      const t = {}; for (const k in OG_LOC) { const x = String(o.title[k] || '').trim(); if (x) t[OG_LOC[k]] = x; }
      const m = String(o.url || o.link || o.id || '').match(/(\d{4}-\d{2}-\d{2})-([a-z]+)(\d+)([a-z]?)\/?(?:json|summary)?$/i);
      const eidg = o.domain === 'federation' || (m && m[2].toLowerCase() === 'e');
      if (Object.keys(t).length && !seen.has(JSON.stringify(t))) { seen.add(JSON.stringify(t)); out.push({ t, eidg, n: m ? +m[3] : 0, sub: m ? m[4].toLowerCase() : '' }); }
    }
    Object.values(o).forEach(walk);
  })(j);
  return out;
}
async function ogPreview(date, ctx, dbg) {
  const key = new Request('https://vework-cache.dombuzz.ch/og' + date), cache = caches.default;
  if (!dbg) { const hit = await cache.match(key); if (hit) return JSON.parse(await hit.text()); }
  let issues = [];
  try {
    const r = await fetch('https://abstimmungen.gr.ch/archive/' + date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6, 8) + '/json', { headers: { 'Accept': 'application/json', 'User-Agent': 'dombuzz-tools' } });
    if (dbg) dbg.og = { status: r.status };
    if (r.ok) {
      const list = ogParse(await r.json()); let e = 0, k = 0;
      issues = list.map(x => { const n = x.n || (x.eidg ? ++e : ++k); return { code: date + (x.eidg ? '_e' : '_gr') + n + x.sub, kind: x.eidg ? 'eidg' : 'kant', title: x.t, sub: x.sub === 'a' ? 'alt' : x.sub === 'b' ? 'tb' : '' }; });
    }
  } catch (e) { if (dbg) dbg.og = { error: String(e).slice(0, 120) }; issues = []; }
  if (dbg) dbg.ogIssues = issues.length;
  if (!dbg) ctx.waitUntil(cache.put(key, new Response(JSON.stringify(issues), { headers: { 'Cache-Control': 'public, max-age=' + (issues.length ? 3600 : 300) } })));
  return issues;
}
// Vorschau-Vorlagen eines Tages, den VeWork und VoteInfo noch nicht kennen: erst abstimmungen.gr.ch (mehrsprachig), dann admin.ch (deutsch)
async function previewIssues(date, ctx) {
  const o = await ogPreview(date, ctx); if (o.length) return { source: 'abstimmungen.gr.ch', issues: o };
  const t = await adminPreview(date, ctx);
  return { source: t.length ? 'admin.ch' : '', issues: t.map((x, i) => ({ code: date + '_e' + (i + 1), kind: 'eidg', title: { de: x }, sub: '' })) };
}
// ---------- Quelle 1: VeWork (polling_days.json, issues/<id>/counting_circles.json); Rückfall: VoteInfo ----------
// Vorlagen eines Tages aus VeWork mit Kennung «YYYYMMDD_e1» / «_gr1». Titel wie bisher: einfache Vorlagen kurzer Titel, komplexe der volle.
async function veDay(date, ctx) {
  const out = [];
  try {
    const f = await veworkFetch('polling_days.json', ctx, 300, 'csv/'); if (f.status !== 200) return out;
    const iso = date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6, 8);
    const day = JSON.parse(f.body).data.find(d => d.date === iso); if (!day) return out;
    const by = {}; day.issues.forEach(i => { by[i.id] = i; });
    for (const i of day.issues) {
      if (!i.frontend_id || !(i.type === 'poll_simple' || i.type === 'poll_complex')) continue;
      const code = veworkCode(iso, i); if (!/_(e|gr)\d+[a-z]?$/.test(code)) continue;
      const m = (i.poll_info && i.poll_info.main_poll_id && by[i.poll_info.main_poll_id]) || i, st = i.poll_info && i.poll_info.subtype, t = {};
      const a = m.type === 'poll_complex' ? ['title', 'short_title'] : ['short_title', 'title'];
      for (const l of ['de', 'rm', 'it']) { const x = String((m[a[0]] && m[a[0]][l]) || (m[a[1]] && m[a[1]][l]) || '').trim(); if (x) t[l] = x; }
      out.push({ code, id: i.id, kind: code.includes('_e') ? 'eidg' : 'kant', title: t, sub: st === 'alternative_draft' ? 'alt' : st === 'tie_break' ? 'tb' : '' });
    }
    const key = c => [c.includes('_e') ? 0 : 1, parseInt(c.split('_')[1].replace(/\D/g, '')), c.slice(-1)];
    out.sort((a, b) => { const x = key(a.code), y = key(b.code); return x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0); });
  } catch (e) {}
  return out;
}
async function veTitles(date, ctx) { const o = {}; (await veDay(date, ctx)).forEach(x => { o[x.code] = x.title; }); return o; }
// Gemeinderesultate einer VeWork-Vorlage im Format der Karte (ohne die mitgelieferte SVG-Karte); null, wenn nichts Brauchbares kommt
async function veCc(id, ctx, ttl, pre) {
  try {
    const f = await veworkFetch('issues/' + id + '/counting_circles.json', ctx, ttl, pre); if (f.status !== 200) return null;
    const d = JSON.parse(f.body), cc = d.data || d; if (!cc || !Array.isArray(cc.records) || !cc.records.length) return null;
    const { map, ...rest } = cc; return { cc: rest, t: f.t };
  } catch (e) { return null; }
}
const DATE8 = s => /^\d{8}$/.test(s) && !isNaN(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
// /vi/<YYYYMMDD>: Liste der Vorlagen des Tages
async function viList(date, ctx) {
  const ve = await veDay(date, ctx);
  if (ve.length) return new Response(JSON.stringify({ date, source: 'vework', issues: ve.map(x => ({ code: x.code, kind: x.kind, title: x.title, sub: x.sub })) }), { headers: JSONH(Date.now()) });
  const d = await viLoad(date, ctx);
  let issues = d.items.map(x => ({ code: x.code, kind: x.kind, title: x.title, sub: x.sub })), source = 'voteinfo';
  if (!issues.length) { // weder VeWork noch VoteInfo kennen den Tag: Titel von abstimmungen.gr.ch bzw. admin.ch
    const pv = await previewIssues(date, ctx); issues = pv.issues; if (issues.length) source = pv.source;
  }
  return new Response(JSON.stringify({ date, source, issues }), { headers: JSONH(d.t) });
}
// Wählt für eine Vorlage die Quelle mit mehr ausgezählten Gemeinden: VeWork zuerst, VoteInfo nur wenn es weiter ist (veraltete VeWork-Daten)
const nFin = cc => (cc && cc.records || []).filter(r => r.finished).length;
async function bestCc(ve, code, ctx, ttl, pre) {
  const vc = ve ? await veCc(ve.id, ctx, ttl, pre) : null;
  if (vc && nFin(vc.cc) >= vc.cc.records.length) return { source: 'vework', cc: vc.cc, t: vc.t }; // alles ausgezählt: fertig
  const d = await viLoad(code.slice(0, 8), ctx), it = d.items.find(x => x.code === code), vi = it ? viCc(it) : null;
  if (vc && !(vi && nFin(vi) > nFin(vc.cc))) return { source: 'vework', cc: vc.cc, t: vc.t };
  if (vi) return { source: 'voteinfo', cc: vi, t: d.t, it, stale: !!vc };
  return null;
}
// /data/<code>: eine Vorlage für die Karte. Gibt es die Datei noch nicht (vor dem Abstimmungssonntag), kommt pending:true statt eines Fehlers.
async function viData(code, ctx) {
  const date = code.slice(0, 8), ve = (await veDay(date, ctx)).find(x => x.code === code);
  const b = await bestCc(ve, code, ctx, 30, '');
  if (b) return new Response(JSON.stringify({ code, source: b.source, fb: b.source === 'voteinfo' && ve ? (b.stale ? 'stale' : 'empty') : '', issue: { title: b.it ? b.it.title : ve.title, sub: b.it ? b.it.sub : ve.sub, kind: b.it ? b.it.kind : ve.kind }, cc: b.cc }), { headers: JSONH(b.t) });
  const d = await viLoad(date, ctx), it = d.items.find(x => x.code === code);
  if (!it) { // vor dem Sonntag: nur der Titel (VeWork, sonst abstimmungen.gr.ch bzw. deutsch von admin.ch), soweit bekannt
    const m = code.match(/^\d{8}_(e|gr)\d+/), pv = ve || d.items.length ? null : (await previewIssues(date, ctx)).issues.find(x => x.code === code);
    const t = ve ? ve.title : pv ? pv.title : null;
    return new Response(JSON.stringify({ pending: true, code, issue: t ? { title: t, sub: pv ? pv.sub : '', kind: m && m[1] === 'e' ? 'eidg' : 'kant' } : null }), { headers: JSONH(Date.now()) });
  }
  return new Response(JSON.stringify({ code, issue: { title: it.title, sub: it.sub, kind: it.kind }, cc: viCc(it) }), { headers: JSONH(d.t) });
}
function csvText(records) {
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"', rd = v => (v == null || isNaN(v)) ? '' : (Math.round(v * 10) / 10).toFixed(1);
  const rows = ['bfs,name,gea,na,status'];
  for (const r of records || []) {
    const pd = r.results && r.results.poll_data, y = pd ? pd.yes_votes_percentage : null, n = pd && pd.no_votes_percentage != null ? pd.no_votes_percentage : (y == null ? null : 100 - y);
    rows.push([r.bfs_number, q(RM_NAMES[r.name && r.name.de] || (r.name && (r.name.rm || r.name.de))), rd(y), rd(n), y == null ? 'open' : r.finished ? 'final' : 'partial'].join(','));
  }
  // BOM, damit Datawrapper (und Excel) die Datei sicher als UTF-8 lesen (sonst «MustÃ©r»)
  return '\uFEFF' + rows.join('\n') + '\n';
}
async function viCsv(code, env, ctx) {
  const date = code.slice(0, 8), ve = (await veDay(date, ctx)).find(x => x.code === code);
  const hdr = ttl => ({ 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'public, max-age=' + ttl, 'Access-Control-Allow-Origin': '*' });
  const ttl = ve ? ((await veworkLive(env, ctx)) ? 90 : 3600) : 60; // am Abstimmungstag 12–17 Uhr alle 90 s, sonst höchstens stündlich
  const b = await bestCc(ve, code, ctx, ttl, 'csv/');
  if (b) return new Response(csvText(b.cc.records), { headers: hdr(b.source === 'vework' ? ttl : 60) });
  // Rückfall: VoteInfo
  const d = await viLoad(date, ctx), it = d.items.find(x => x.code === code);
  if (!it && !(d.items.length === 0)) return new Response('error\nunknown id', { status: 404, headers: hdr(60) });
  return new Response(csvText(it ? viCc(it).records : []), { headers: hdr(60) }); // Tag noch ohne Daten: nur Kopfzeile
}
// /check/<code>: beide Quellen nebeneinander (Probe vor dem Sonntag, z. B. /check/20261129_e1)
async function checkCode(code, ctx) {
  const ve = (await veDay(code.slice(0, 8), ctx)).find(x => x.code === code), out = { code };
  const vc = ve ? await veCc(ve.id, ctx, 30, '') : null;
  out.vework = vc ? { gemeinden: vc.cc.records.length, ausgezaehlt: nFin(vc.cc), ja: (vc.cc.totals && vc.cc.totals.results && vc.cc.totals.results.poll_data || {}).yes_votes_percentage ?? null } : (ve ? 'keine Resultate' : 'Vorlage unbekannt');
  const d = await viLoad(code.slice(0, 8), ctx), it = d.items.find(x => x.code === code), vi = it ? viCc(it) : null;
  out.voteinfo = vi ? { gemeinden: vi.records.length, ausgezaehlt: nFin(vi), ja: (vi.totals.results.poll_data || {}).yes_votes_percentage ?? null } : (d.items.length ? 'Vorlage unbekannt' : 'Datei fehlt');
  const b = await bestCc(ve, code, ctx, 30, '');
  out.gewaehlt = b ? b.source + (b.stale ? ' (VeWork veraltet)' : '') : 'keine';
  if (vc && vi) out.gleich = vc.cc.records.length === vi.records.length && vc.cc.records.every(r => { const o = vi.records.find(x => x.bfs_number === String(r.bfs_number)); const a = r.results && r.results.poll_data, c = o && o.results.poll_data; return !!o && (a && c ? Math.abs(a.yes_votes_percentage - c.yes_votes_percentage) < 0.15 : !a && !c); });
  return new Response(JSON.stringify(out, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS } });
}
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': '*', 'Access-Control-Expose-Headers': 'X-Fetched' };
export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405, headers: CORS });
    const parts = new URL(request.url).pathname.split('/').filter(Boolean);
    if (parts[0] === 'vework') parts.shift();
    try {
      if (parts.length === 2 && parts[0] === 'vi' && DATE8(parts[1])) return viList(parts[1], ctx);
      if (parts.length === 2 && parts[0] === 'check' && /^\d{8}_(e|gr)\d{1,2}[a-z]?$/.test(parts[1]) && DATE8(parts[1].slice(0, 8))) return checkCode(parts[1], ctx);
      if (parts.length === 2 && parts[0] === 'admin' && DATE8(parts[1])) { const dbg = {}; await ogPreview(parts[1], ctx, dbg); await adminPreview(parts[1], ctx, dbg); return new Response(JSON.stringify(dbg, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS } }); } // Diagnose
      if (parts.length === 2 && parts[0] === 'titles' && DATE8(parts[1])) return new Response(JSON.stringify(await veTitles(parts[1], ctx)), { headers: JSONH(Date.now()) });
      if (parts.length === 2 && parts[0] === 'data' && /^\d{8}_(e|gr)\d{1,2}[a-z]?$/.test(parts[1]) && DATE8(parts[1].slice(0, 8))) return viData(parts[1], ctx);
      if (parts.length === 3 && parts[0] === 'vi' && /^\d{8}$/.test(parts[1]) && (parts[2] === 'eidg' || parts[2] === 'kant')) return voteinfo(parts[1], parts[2], ctx);
      if (parts.length === 1 && parts[0] === 'dates') return veworkDates(env, ctx);
      if (parts.length === 1 && parts[0] === 'days') return veworkData(['vework', 'days'], ctx);
      if (parts.length === 2 && parts[0] === 'cc' && /^\d{1,6}$/.test(parts[1])) return veworkData(['vework', 'cc', parts[1]], ctx);
      if (parts.length === 2 && parts[0] === 'csv' && /^(\d{1,6}|\d{8}_[a-z0-9-]{1,12})$/.test(parts[1])) return veworkCsv(parts[1], env, ctx);
    } catch (e) {
      return new Response(JSON.stringify({ error: 'worker', message: String(e).slice(0, 120) }), { status: 502, headers: { 'Content-Type': 'application/json', ...CORS } });
    }
    if (parts.length === 0) return new Response('votaziuns: /days, /cc/<id>, /csv/<id>, /dates, /vi/<YYYYMMDD>, /data/<code>\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8', ...CORS } });
    return new Response('Not found', { status: 404, headers: CORS });
  }
};
