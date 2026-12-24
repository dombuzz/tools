# Wortwissen für die rumantsche Texterkennung

`wortwissen.gz` gehört zu `lab/tun.html`. Das Sprachmodell im Browser (Omnilingual ASR) schreibt Rumantsch lautnah, zum Beispiel «per quei chi dat el grijun massa cuelms a valadas». Mit dem Wortwissen sucht `lexSearch` (im Block `<script id="core">`) die Folge echter Wörter, die am besten zum Gehörten passt: «per quei ch'i dat el Grischun massa cuolms e valladas».

## Inhalt
- rund 100 000 Wörter mit üblicher Gross- und Kleinschreibung, 440 000 Wortpaare, 300 000 Dreierfolgen
- je Wort, wie typisch es für Sursilvan, Vallader, Rumantsch Grischun, Surmiran, Puter und Sutsilvan ist. Tun schätzt das Idiom aus den gefundenen Wörtern und bevorzugt es danach
- keine Texte, nur Häufigkeiten

## Quellen
- La Quotidiana 1997–2008, 32 Millionen Wörter, von Somedia als CC0 freigegeben: https://github.com/ProSvizraRumantscha/corpora
- Sätze aus Common Voice (Sursilvan, Vallader), CC0: https://github.com/common-voice/common-voice

## Neu bauen
`python3 lab/tun-rm/bauen.py <ordner corpora> <ordner common-voice>`

Neue Wörter (Namen, Themen seit 2008) kommen so dazu: Texte im selben XML-Format in `la_quotidiana/` legen und neu bauen.

## Namen zur Laufzeit
`WordLM.learn(liste)` fügt Wörter beim Erkennen hinzu, ohne neu zu bauen. Tun nimmt dafür das Feld «Namen und Fachwörter» und gross geschriebene Wörter aus dem Dateinamen (diese nur, wenn sie im Wortwissen fehlen). Die Schreibweise der Liste gilt auch im Text. Gemessen am selben Beitrag wie unten: falsche Wörter 30,2 % ohne und 25,2 % mit den 13 Namen und Fachwörtern, die darin vorkommen.

## Abstimmen
Die Gewichte stehen in `LEX`. `tests/asr-probe.html?audio=<Adresse>` rechnet das Sprachmodell und zeichnet seine Ausgabe als Bild, damit sich die Suche ohne Browser abstimmen lässt.
Stand 24.12.2026, gemessen an einem Beitrag von RTR (Minisguard, 112 Sekunden, Sursilvan) gegen eine von Hand geschriebene Vorlage: falsche Wörter 66 % ohne, 30 % mit Wortwissen; falsche Zeichen 19 % und 10 %. Ein Beitrag ist wenig, die Zahlen sind nur ein Anhaltspunkt.

## Aufbau der Datei
gzip. Kopf: `TLM1`, dann als Uint32 (little endian) Zahl der Wörter, Paare, Dreierfolgen, Abschnitte und die Länge jedes Abschnitts. Abschnitte: gemeinsamer Anfang mit dem Vorwort, Länge des Rests, Buchstaben (Latin-1), Schreibweise, Wahrscheinlichkeit je Wort, Rückfallgewicht je Wort, Paare je Wort, Nummern der Folgewörter (Abstände), Wahrscheinlichkeit, Dreierfolgen je Paar, Rückfallgewicht, Folgewörter, Wahrscheinlichkeit, Idiome (je 4 Bit). Zahlen variabler Länge mit 7 Bit je Byte, Logarithmen in Schritten von 1/16.
