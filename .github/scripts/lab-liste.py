#!/usr/bin/env python3
"""Erzeugt lab/liste.json: HTML-Dateien im Ordner lab mit Grösse in Bytes.
/lab/ liest diese Datei für das Dropdown. So braucht die Seite keine Abfrage bei der GitHub-API mehr
(deren Limit von 60 Anfragen pro Stunde und IP blockiert sonst die Liste)."""
import json, pathlib

lab = pathlib.Path(__file__).resolve().parents[2] / 'lab'
eintraege = [{'name': p.name, 'size': p.stat().st_size} for p in sorted(lab.glob('*.html'))]
text = json.dumps(eintraege, ensure_ascii=False, indent=1) + '\n'
ziel = lab / 'liste.json'
if not ziel.exists() or ziel.read_text(encoding='utf-8') != text:
    ziel.write_text(text, encoding='utf-8')
    print('lab/liste.json aktualisiert:', len(eintraege), 'Dateien')
else:
    print('lab/liste.json ist aktuell')
