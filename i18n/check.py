#!/usr/bin/env python3
"""Prüft die deutsche Spiegelung: öffnet jede /de/-Seite im Headless-Chrome (auch nach Öffnen von Tabs/Details) und meldet Texte,
die nicht übersetzt wurden (window.__dbzMiss, ohne Namen/Zahlen aus i18n/ignore.txt). Exit 1, wenn es Lücken gibt.
Prüft zusätzlich (ohne --only) die rumantschen Seiten auf verbotene Formen aus i18n/verboten.txt (i18n/glossar_check.py).
Lauf: CHROME_PATH=/usr/bin/google-chrome python3 i18n/check.py [--only seite] [--all]  (--all: auch ignorierte zeigen)"""
import argparse, functools, http.server, os, re, socketserver, sys, threading
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pages import PAGES
from playwright.sync_api import sync_playwright
import glossar_check

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

class H(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        f = super().translate_path(path)
        if os.path.isdir(f) and os.path.exists(os.path.join(f, 'index.html')): return os.path.join(f, 'index.html')
        if not os.path.exists(f) and not os.path.splitext(f)[1] and os.path.exists(f + '.html'): return f + '.html'
        return f
    def log_message(self, *a, **k): pass

def ignore():
    p = os.path.join(ROOT, 'i18n', 'ignore.txt')
    return [l.rstrip('\n') for l in open(p, encoding='utf-8') if l.strip() and not l.startswith('#')] if os.path.exists(p) else []

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--only', default=''); ap.add_argument('--all', action='store_true')
    a = ap.parse_args(); ign = ignore()
    srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(H, directory=ROOT)); srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start(); base = f'http://127.0.0.1:{srv.server_address[1]}'
    bad = 0
    if not a.only:
        print('== Glossar (i18n/verboten.txt)'); bad += len(glossar_check.scan()); glossar_check.main()
    with sync_playwright() as p:
        kw = {'args': ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader']}
        if os.environ.get('CHROME_PATH'): kw['executable_path'] = os.environ['CHROME_PATH']
        br = p.chromium.launch(**kw)
        ctx = br.new_context(viewport={'width': 1280, 'height': 900}); ctx.route(re.compile(r'^https?://(?!127\.0\.0\.1)'), lambda r: r.abort())
        for name in PAGES:
            if a.only and a.only != name: continue
            pg = ctx.new_page(); pg.on('dialog', lambda d: d.dismiss())
            pg.goto(f'{base}/de/' + ('' if name == 'index' else name) + '?test', wait_until='load'); pg.wait_for_timeout(1500)
            pg.evaluate("document.querySelectorAll('details').forEach(d=>d.open=true)")
            for sel in ['[role=tab]', '.seg button', '.tabs button', '.tab', 'button.ptab', '.ptabs button']:
                for i in range(min(pg.locator(sel).count(), 12)):
                    try: pg.locator(sel).nth(i).click(timeout=800); pg.wait_for_timeout(250)
                    except Exception: pass
            miss = pg.evaluate('window.__dbzMiss||{}')
            shown = {k: v for k, v in miss.items() if a.all or not any(re.fullmatch(i, k) for i in ign)}
            if shown:
                bad += len(shown); print(f'== {name}: {len(shown)} ohne Übersetzung')
                for k in sorted(shown): print('  ', shown[k], k[:160])
            pg.close()
    print('Lücken gesamt:', bad)
    sys.exit(1 if bad else 0)

if __name__ == '__main__': main()
