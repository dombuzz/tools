#!/usr/bin/env python3
"""Glossar-Prüfung: sucht in den rumantschen Seiten und Skripten nach verbotenen Formen aus i18n/verboten.txt
(Korrekturen von Dominik, z. B. «navigatur» statt «browser»). Absichtliche Treffer: i18n/verboten-ok.txt.
Lauf: python3 i18n/glossar_check.py   (Exit 1 bei Treffern; läuft auch als Teil von i18n/check.py)"""
import os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP_DIRS = {'lab', 'de', 'vendor', 'tests', 'i18n', 'worker-votaziuns', 'Clicron', 'sincronizer', 'avis-assets', 'node_modules', '__pycache__'}
SKIP_FILES = {'votEmbed_2026.html'}
COMMENT = re.compile(r'^\s*(//|/\*|\*|<!--)')

def rules():
    out = []
    for l in open(os.path.join(ROOT, 'i18n', 'verboten.txt'), encoding='utf-8'):
        if l.startswith('#') or not l.strip(): continue
        p = [x.strip() for x in l.rstrip('\n').split(';;')]
        out.append((re.compile(p[0]), p[1], p[2] if len(p) > 2 else ''))
    return out

def allowed():
    p = os.path.join(ROOT, 'i18n', 'verboten-ok.txt'); ok = set()
    if os.path.exists(p):
        for l in open(p, encoding='utf-8'):
            if l.startswith('#') or ';;' not in l: continue
            f, t = [x.strip() for x in l.split(';;', 1)]; ok.add((f, t))
    return ok

def scan():
    rs, ok, hits = rules(), allowed(), []
    for d, ds, fs in os.walk(ROOT):
        ds[:] = [x for x in ds if x not in SKIP_DIRS and not x.startswith('.')]
        for f in sorted(fs):
            if not f.endswith(('.html', '.js')) or f in SKIP_FILES: continue
            path = os.path.join(d, f); rel = os.path.relpath(path, ROOT).replace(os.sep, '/')
            for i, line in enumerate(open(path, encoding='utf-8', errors='ignore'), 1):
                if COMMENT.match(line): continue
                for r, right, note in rs:
                    for m in r.finditer(line):
                        if (rel, m.group(0)) in ok: continue
                        hits.append((rel, i, m.group(0), right, line.strip()[:120]))
    return hits

def main():
    hits = scan()
    for rel, i, wrong, right, ctx in hits: print(f'  {rel}:{i}  «{wrong}» → «{right}»   {ctx}')
    print('Glossar-Treffer gesamt:', len(hits))
    return 1 if hits else 0

if __name__ == '__main__': sys.exit(main())
