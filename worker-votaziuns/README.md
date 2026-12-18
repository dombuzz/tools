# Worker «votaziuns» (in Betrieb seit 01.12.2026: https://votaziuns.rtr-tools.workers.dev)

Eigenständiger Cloudflare Worker nur für die Abstimmungsdaten. Er enthält dasselbe wie die `vework`-Routen im Haupt-Worker (`worker/index.js`), aber ohne Datenbank (nur Cache API).

## Pfade
- `/days` – VeWork-Abstimmungstage (nur noch für die Sicherungskopie votEmbed_2026)
- `/cc/<id>` – Gemeinderesultate einer Vorlage (numerische VeWork-ID, nur Sicherungskopie)
- `/csv/<YYYYMMDD_e1 / YYYYMMDD_gr1>` – CSV für Datawrapper, aus VoteInfo (numerische ID = VeWork, nur Sicherungskopie)
- `/vi/<YYYYMMDD>/<eidg|kant>` – VoteInfo-Datei (OpenData.swiss) mit CORS, 60 s im Cache; Quelle ab 2027
- `/vi/<YYYYMMDD>` – Vorlagen des Tages aus VoteInfo (Graubünden) mit Kennung `YYYYMMDD_e1` / `_gr1`
- `/vi/<YYYYMMDD>` und `/data/<code>` liefern vor dem Sonntag die deutschen Titel von admin.ch (Seite «Künftige Abstimmungstermine»), sobald VoteInfo noch keine Datei hat.
- `/data/<code>` – eine Vorlage für die Karte (`pending:true`, solange VoteInfo die Datei noch nicht hat); Quelle von `votEmbed` ab 2027, ohne VeWork
- `/dates` – Abstimmungssonntage (aus VeWork `polling_days.json`, ergänzt durch Bundeskanzlei-Termine und gr.ch; 6 h im Cache)
- Alle Pfade gehen auch mit Präfix `/vework/…`, damit nur die Domain in den Seiten geändert werden muss.

## Unterschiede zum Haupt-Worker
- Keine D1-Datenbank: die Terminliste wird alle 6 h neu zusammengesetzt (Grundstock + bk.admin.ch + gr.ch) statt monatlich in der Tabelle `meta` gespeichert.
- Keine Cron-Aufgaben, keine Likes, kein Dashboard.

## Einrichten (am PC, im Cloudflare-Dashboard)
1. Workers & Pages → Create → Worker aus GitHub-Repo, Root-Verzeichnis `worker-votaziuns`, Name `votaziuns`.
2. Danach gilt dort ebenfalls: Push auf `main` = automatische Veröffentlichung.
3. Prüfen: `https://votaziuns.<konto>.workers.dev/days` und `/csv/<Kennung>`.
4. Domain liegt nicht bei Cloudflare: Adresse bleibt `votaziuns.<konto>.workers.dev`. Der Teil `<konto>` ist der workers.dev-Unterbereich des Kontos (Workers & Pages → Einstellungen); bei einem neuen Konto frei wählbar.

## Umstellen (erst nach erfolgreichem Test)
Adresse in diesen Dateien ersetzen (jeweils eine Konstante):
- `votEmbed.html`: `API` (und `ORIGIN` bleibt)
- `lab/voteinfo-karte.html`: `WORKER`
- Dashboard/`votaziuns.html` prüfen: `grep -rn "workers.dev" --include=*.html .`
- Danach `sw.js` nicht nötig (keine gemeinsame Datei), aber `/de/` neu erzeugen lassen (läuft automatisch).
- Bereits verteilte CSV-Links (Datawrapper) und iframe-Codes zeigen weiter auf den alten Worker. Der alte Worker darf die `vework`-Routen deshalb bis zum Ersatz behalten; erst danach entfernen.

## Quellen (Stand 01.12.2026)
`/vi/`, `/data/` und `/csv/<YYYYMMDD_e1>` fragen zuerst VeWork ab (die Staatskanzlei betreibt die Plattform weiter). Liefert VeWork den Tag oder die Vorlage nicht oder in unbrauchbarem Format, springt der Worker automatisch auf VoteInfo (OpenData.swiss) zurück, danach auf die deutschen Titel von admin.ch. Die Kennungen sind in beiden Quellen gleich.

- `/admin/<YYYYMMDD>`: Diagnose des admin.ch-Abrufs (Status, gefundener Link, Titel); nur zur Fehlersuche.
- `/check/<code>`: Probe, beide Quellen nebeneinander (ausgezählte Gemeinden, Ja-Anteil, gewählte Quelle), z. B. `/check/20261129_e1`.
- Quellenwahl: VeWork zuerst; hat VoteInfo mehr Gemeinden ausgezählt (VeWork veraltet), wird VoteInfo genommen. Sind in VeWork alle ausgezählt, wird VoteInfo gar nicht gefragt.
- Vorschau vor dem Sonntag: `abstimmungen.gr.ch/archive/<Datum>/json` (Titel de/rm/it), danach admin.ch (fest hinterlegt). `/admin/<Datum>` zeigt beide Abrufe.
