# tools.dombuzz.ch – Hinweise für Claude und Mitarbeitende

Sammlung kleiner Web-Tools für die RTR-Redaktion (Rumantsch). Reines HTML/CSS/JS ohne Build-Schritt. Besitzer: Dominik Hardegger.

## Veröffentlichung
- GitHub Pages aus `main` (Domain in `CNAME`). Ein Push auf `main` ist sofort live, es gibt keinen Staging-Zweig.
- Der Cloudflare Worker (`worker/index.js`, Konfiguration `wrangler.jsonc`, Datenbank D1 «dombuzz-likes») wird von Cloudflare bei jedem Push auf `main` automatisch veröffentlicht. Kein manuelles Deploy nötig.
- Vor dem Push `git fetch` und rebase, `main` bewegt sich auch durch andere Sessions.
- Commit-Nachrichten kurz und auf Deutsch.

## Sprache
- Oberflächentexte, Titel, Fehlermeldungen: Rumantsch Grischun (Beispiele: «Copiar», «Telechargiar», «Tscherner»). Surselvisch nur dort, wo ein Tool ausdrücklich dafür gebaut ist (z. B. Radio «Il di»).
- Code-Kommentare und Commit-Nachrichten: Deutsch.
- Schreibweisen aus bestehenden Seiten übernehmen, nicht «korrigieren».

## Gemeinsame Dateien (wirken auf fast jede Seite)
- `theme.js`: Hell/Dunkel, Farbstärke, Zahnrad-Menü, Shader-Fächer, Testmodus (`?test`), Milchglas-Regeln für Boxen, Felder und Zellen.
- `shader.js`: WebGL-Hintergründe. Auswahl pro Seite über `<body data-shader-set="soA,soT,soK,soS">`. Wahl in `localStorage` unter `dbz-bg`; `window.dbzRndOnly` (theme.js) = Hintergründe ohne eigenen Knopf, nur im Zufallsmodus; `rnd` = Zufallsmodus (pro Aufruf ein anderer Hintergrund aus `dbzRndOnly`, an Weihnachten zusätzlich soW, nie «off», mit zufälligem Zeit-Startwert).
- `gen.js`: Zufallshintergründe aus einer Zahl (`/random`, `?Zahl` auf allen Seiten mit Hintergrund; shader.js lädt die Datei bei Bedarf, nur für diesen Aufruf, nichts wird gespeichert). **Version 2 (20 Strukturen, Zugabe nur Sterne/Glitzer) ist eingefroren**: dieselbe Zahl muss immer dasselbe Bild geben. Maus und Finger ziehen darüber wie über Wasser (`water()`, ohne Bewegung bleibt das Bild unverändert). Zahlen in der Liste `V1` behalten das Bild der ersten Version; vor einer neuen Version gemerkte Favoriten ebenso sichern.
- `topbar.js`: Knöpfe oben rechts auf `/background` und `/random` (Vollbild, Link zur Schwesterseite).
- Gemerkte Zahlen aus `/random` (`dbz-rnd-favs`): die aktive gilt als Hintergrund auf allen Seiten (`dbz-bg` = `gen:Zahl`, vorherige Wahl in `dbz-bg-prev`), `shader.js` hängt `?Zahl` an die Adresse; Würfel-Knopf im Shader-Fächer (immer sichtbar; ohne gemerkte Zahl, per Rechtsklick oder mittlerer Maustaste führt er zu `/random`).
- Schrift und Grösse («Aa» im Zahnrad-Fächer, `theme.js`): pro Browser in `localStorage` (`dbz-font`, `dbz-fsize` 80–150 %, `dbz-fown` = eigene Schrift als Data-URL, max. 2 MB); ohne Wahl ändert sich nichts. Wirkt auf Seitenschrift und Eingabefelder (Code-Felder bleiben Monospace) und über `html{font-size}` auf alles in rem; nicht in `/social/` und bei `?embed`. Keine Schrift im Repo ausliefern (SRG SSR Type nur per Upload der Nutzer).
- `motion.js`: Animationen, Hover-Effekte.
- `eggs.js`: Easter Eggs (Geheimcode 8 Bit; dauerhaft per `localStorage` `dbz-8bit`, `?8bit` / `?8bit=0`), von `theme.js` geladen. «Buglias platzen» steckt in `shader.js` (`bubbles()`). `background.html` zeigt alle Hintergründe (ohne `soW`).
- `like.js`: Likes, Seitenaufrufe, Nutzung, Frage nach dem ersten Erfolg (Download, Kopie oder Event `dbz-success`). Teil-Tools melden sich über `window.dbzUseTool`.
- `sw.js`: Offline-Cache. Die Version (`const CACHE = '…'`) setzt die GitHub Action `sw-version.yml` bei jedem Push auf `main` automatisch auf `dbz-<Commit>`; **nicht von Hand hochzählen** (die Zeile muss als `const CACHE = '…';` am Zeilenanfang stehen bleiben). Gelöscht werden nur alte Speicher mit dem Präfix `dbz-`; andere Namen gehören einzelnen Tools (z. B. `tun-modelle`, bis 330 MB) und bleiben. Für `/lab/tun` setzt er COOP/COEP (mehrere Rechenkerne für die Texterkennung): Fremde Inhalte auf dieser Seite brauchen CORS oder CORP.
- Jede Änderung an diesen Dateien kann viele Seiten verändern: danach den Smoke-Test laufen lassen.

## Gestaltung
- Neue Boxen müssen zum Milchglas passen: Klasse in der Glas-Liste von `theme.js` ergänzen statt auf der Seite eine volle Farbe (`background:var(--card)`) zu setzen.
- Mit aktivem Shader trägt `<html>` die Klasse `dbz-sh`. Felder und grau hinterlegte Schaltflächen sind dann halbdurchsichtig (Regeln in `theme.js`).
- Gemeinsame Design-Werte (nicht Farben) liefert `theme.js` als CSS-Variablen: Radien `--r-xs` 6, `--r-s` 8, `--r-m` 12, `--r-l` 14 px, `--r-pill`; Dauer `--t-fast` .15 s, `--t-slow` .5 s; Schriften `--font-ui`, `--font-code`; Schatten `--elev`. In neuen Seiten diese Variablen (mit Rückfallwert, z. B. `var(--r-s,8px)`) statt eigener Zahlen verwenden; bestehende Seiten werden nur bei Gelegenheit umgestellt (kein gemeinsames Stylesheet, Tools bleiben Einzeldateien).
- Farben nur über die CSS-Variablen (`--card`, `--mono`, `--accent` …), damit Hell und Dunkel funktionieren.
- Akzentfarbe ist das Rot/Koralle der Seite, rote Schalter nie mit Transparenz überschreiben.

## Deutsche Fassung (`/de/…`)
- `/de/<seite>` ist eine automatisch erzeugte deutsche Spiegelung der rumantschen Originale (Seitenliste: `i18n/pages.py`; nicht dabei: `social/`, `lab/`, Dashboard). **`de/` und `i18n/de.js` nie von Hand ändern**, sie entstehen mit `python3 i18n/build_de.py` (läuft auch als GitHub Action `build-de.yml` bei jedem Push auf `main`).
- Übersetzt wird zur Laufzeit (`i18n/i18n.js`) anhand des Wörterbuchs `i18n/de.json`: Schlüssel ist der **exakte rumantsche Originaltext** (Leerraum normalisiert, bei Blöcken mit Auszeichnung das normalisierte `innerHTML`), Wert der deutsche Text. Muster mit `{n}`-Platzhaltern für dynamische Texte. Fehlt ein Eintrag, bleibt der rumantsche Text stehen.
- **Neuer oder geänderter Oberflächentext auf einer gespiegelten Seite = deutschen Eintrag in `i18n/de.json` im selben Commit ergänzen.** Danach `CHROME_PATH=/usr/bin/google-chrome python3 i18n/check.py` (meldet Lücken; Eigennamen stehen in `i18n/ignore.txt`). Glossar: `i18n/glossar.md`. **Verbotene Rumantsch-Formen** (Dominiks Korrekturen, z. B. «navigatur» statt «browser») stehen in `i18n/verboten.txt`; `i18n/glossar_check.py` (auch Teil von `check.py`) findet sie in allen rumantschen Seiten. Neue Korrektur von Dominik = Zeile in `verboten.txt` ergänzen, absichtliche Treffer in `i18n/verboten-ok.txt`.
- Neue Seite spiegeln: in `i18n/pages.py` UND in `DE_PAGES` in `theme.js` eintragen (`build_de.py` prüft, dass beide übereinstimmen). Inhalte, die nicht übersetzt werden dürfen (z. B. Plandaten), mit `translate="no"` markieren.
- Sprache merken: Klick auf den Sprachknopf (im Zahnrad-Menü) speichert `localStorage` `dbz-lang` = `de` oder `rm`. Bei `de` leitet `theme.js` jeden Aufruf einer gespiegelten Originalseite auf `/de/…` um (Suche und `#` bleiben). Reines Aufrufen einer `/de/`-Seite speichert nichts.
- Seiten laden unter `/de/` Skripte mit `window.DBZ_LANG==='de'` im Blick: eigene Pfade/Iframes brauchen dann den Präfix `/de` (Beispiele: `plan-core.js`, `segnapaginas.html`, `votaziuns.html`). Statistik zählt `/de/…` unter derselben Tool-Kennung (`like.js`).

## Statistik und Kennungen
- Tool-Kennung kommt aus dem Pfad. Social-Tools: `social-<id>`. Namen und Gruppen stehen im Worker (`NAMES`, `GROUP`). Neue Tools dort eintragen, sonst erscheinen sie unbenannt im Dashboard.
- Das Dashboard (`dashboard.html`) liest `/stats` vom Worker. Neue Messwerte brauchen Anpassungen in beiden Dateien.
- Testmodus (`?test`) schickt nichts an den Worker.
- Neue oder geänderte Link-Erweiterungen (`?…`) auch in der Übersicht unten in `dashboard.html` (`details.urls`) nachtragen.

## Weiterleitungen
- Kleine Stub-Seiten (unter 1,5 KB, mit `location.replace`) sind alte Adressen, z. B. `layers.html`, `studio.html`, `stats.html`. Nicht löschen, ohne zu wissen, dass niemand mehr alte Lesezeichen nutzt.

## Änderungsübersicht (`versiuns.html`)
- Grössere neue Features bekommen einen Eintrag (neueste oben, `<li><time datetime="…">`, Text auf Rumantsch Grischun). Kleine Änderungen (Abstände, Verschachtelungen, Kürzel) nicht.
- Erreichbar über die Versionsnummer unten auf der Startseite, nicht über das Dropdown.

## Test
- `python3 tests/smoke.py` lädt alle Seiten im Headless-Chrome und meldet JS-Fehler, 404er, leere Seiten und kaputte Weiterleitungen. Varianten: `--shader`, `--light`, `--only <pfad>`.
- Lokal ohne Playwright-Chromium: `CHROME_PATH=/usr/bin/google-chrome python3 tests/smoke.py`.
- Läuft auch als GitHub Action (`.github/workflows/smoke.yml`). Bewusst akzeptierte Meldungen: `tests/smoke-ignore.txt`.
- `node tests/tun.mjs` prüft den Rechenkern von `lab/tun.html` (Block `<script id="core">`: Schnitte, Blenden, Ducking, Lautheit, Textzuordnung). Nach jeder Änderung in diesem Block laufen lassen.
- Optische Fehler findet der Test nicht. Dafür die Screenshots (`--shots ordner`) ansehen.

## Sonstiges
- Die Social-Tools unter `social/` entstehen aus einem Generator, der nicht im Repo liegt. Änderungen am gemeinsamen Teil müssen in allen Einzeldateien nachgezogen werden.
- Grosse Dateien (`lab/idioms.html` ca. 4,8 MB, `visual.html`, `maletgs.html`) nicht ohne Grund aufblähen.
