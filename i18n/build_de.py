#!/usr/bin/env python3
"""Erzeugt die deutsche Spiegelung: de/<seite>.html aus den rumantschen Originalen und i18n/de.js aus i18n/de.json.
Lauf: python3 i18n/build_de.py [--check]   (--check: nichts schreiben, nur prüfen, ob de/ und de.js aktuell sind; Exit 1 sonst)"""
import hashlib, json, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pages import PAGES

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHECK = '--check' in sys.argv
changed = []

def write(path, text):
    full = os.path.join(ROOT, path)
    old = open(full, encoding='utf-8').read() if os.path.exists(full) else None
    if old != text:
        changed.append(path)
        if not CHECK:
            os.makedirs(os.path.dirname(full), exist_ok=True)
            open(full, 'w', encoding='utf-8', newline='\n').write(text)

# Wörterbuch → de.js
dic = json.load(open(os.path.join(ROOT, 'i18n', 'de.json'), encoding='utf-8'))
dic['@de'] = list(PAGES)
js = 'window.DBZ_DICT=' + json.dumps(dic, ensure_ascii=False, separators=(',', ':')) + ';\n'
write('i18n/de.js', js)
vd = hashlib.md5(js.encode()).hexdigest()[:8]
vr = hashlib.md5(open(os.path.join(ROOT, 'i18n', 'i18n.js'), 'rb').read()).hexdigest()[:8]

# Seitenliste in theme.js (Sprachwahl) muss übereinstimmen
th = open(os.path.join(ROOT, 'theme.js'), encoding='utf-8').read()
m = re.search(r"DE_PAGES\s*=\s*\[([^\]]*)\]", th)
tl = re.findall(r"'([^']+)'", m.group(1)) if m else []
if tl != list(PAGES):
    print('FEHLER: DE_PAGES in theme.js stimmt nicht mit i18n/pages.py überein:', tl, list(PAGES), file=sys.stderr); sys.exit(1)

HEAD = ('<style id="dbz-i18n-hide">html{visibility:hidden}</style>'
        '<script>window.DBZ_LANG="de"</script>'
        '<script src="/i18n/de.js?v=%s"></script><script src="/i18n/i18n.js?v=%s"></script>') % (vd, vr)

def build(name):
    src = open(os.path.join(ROOT, name + '.html'), encoding='utf-8').read()
    h = re.sub(r'(<html\b[^>]*?)\slang="[^"]*"', r'\1', src, count=1)
    h = re.sub(r'<html\b', '<html lang="de"', h, count=1)
    h, n = re.subn(r'(<head\b[^>]*>)', lambda m: m.group(1) + HEAD, h, count=1)
    if not n: raise SystemExit('kein <head> in ' + name)
    de_url = 'https://tools.dombuzz.ch/de/' + ('' if name == 'index' else name)
    rm_url = 'https://tools.dombuzz.ch/' + ('' if name == 'index' else name)
    # og:url / canonical auf die deutsche Adresse, hreflang auf das Original
    h = re.sub(r'(<meta\s+property="og:url"\s+content=")[^"]*(")', lambda m: m.group(1) + de_url + m.group(2), h)
    h = re.sub(r'(<link\s+rel="canonical"\s+href=")[^"]*(")', lambda m: m.group(1) + de_url + m.group(2), h)
    h = h.replace('</head>', '<link rel="alternate" hreflang="rm" href="%s"><link rel="alternate" hreflang="de" href="%s"></head>' % (rm_url, de_url), 1)
    h = h.replace('<!doctype html>', '<!doctype html>\n<!-- Automatisch erzeugt aus %s.html (i18n/build_de.py) – nicht von Hand ändern -->' % name, 1)
    return h

for p in PAGES:
    write('de/index.html' if p == 'index' else 'de/%s.html' % p, build(p))

# Verwaiste Seiten in de/ melden
keep = {'index.html'} | {p + '.html' for p in PAGES}
dd = os.path.join(ROOT, 'de')
if os.path.isdir(dd):
    for f in os.listdir(dd):
        if f.endswith('.html') and f not in keep:
            changed.append('de/' + f + ' (verwaist)')
            if not CHECK: os.remove(os.path.join(dd, f))

print(('Veraltet: ' if CHECK else 'Geschrieben: ') + (', '.join(changed) if changed else 'nichts geändert'))
sys.exit(1 if CHECK and changed else 0)
