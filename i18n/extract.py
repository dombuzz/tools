#!/usr/bin/env python3
"""Sammelt alle Oberflächentexte der Seiten (im Headless-Chrome, nach dem Laden und nach dem Öffnen von Tabs/Details).
Ausgabe: JSON {seite: {"text": [...], "block": [...], "attr": [...]}} auf stdout oder in Datei.
Lauf:  CHROME_PATH=/usr/bin/google-chrome python3 i18n/extract.py [--only seite] [-o datei.json]"""
import argparse, functools, http.server, json, os, re, socketserver, sys, threading
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pages import PAGES
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

class H(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        f = super().translate_path(path)
        if not os.path.exists(f) and not os.path.splitext(f)[1] and os.path.exists(f + '.html'): return f + '.html'
        return f
    def log_message(self, *a, **k): pass

COLLECT = r"""
() => {
  const norm = s => s.replace(/\s+/g, ' ').trim();
  const INL = new Set(['A','B','I','EM','STRONG','CODE','KBD','SMALL','SPAN','U','BR','SUP','SUB','MARK','S']);
  const SKIP = new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','svg','SVG','CANVAS']);
  const out = {text: new Set(), block: new Set(), attr: new Set()};
  const ATTRS = ['title','placeholder','aria-label','alt','label'];
  const blockOK = el => {
    if (!el.firstElementChild) return false;
    for (const d of el.querySelectorAll('*')) { if (!INL.has(d.nodeName) || d.id || d.hasAttribute('onclick')) return false; }
    return true;
  };
  const walk = n => {
    if (n.nodeType === 3) { const t = norm(n.nodeValue); if (t && /[A-Za-zÀ-ÿ]{2}/.test(t)) out.text.add(t); return; }
    if (n.nodeType !== 1 || SKIP.has(n.nodeName) || n.getAttribute('translate') === 'no') return;
    for (const a of ATTRS) { const v = n.getAttribute(a); if (v && /[A-Za-zÀ-ÿ]{2}/.test(v)) out.attr.add(norm(v)); }
    if (n.nodeName === 'INPUT' && /^(button|submit|reset)$/.test(n.type)) { const v = n.getAttribute('value'); if (v) out.attr.add(norm(v)); }
    if (n.nodeName === 'META') { const k = n.getAttribute('name') || n.getAttribute('property') || ''; if (/^(description|og:title|og:description|og:site_name|twitter:title|twitter:description)$/.test(k)) out.attr.add(norm(n.content)); }
    if (blockOK(n)) { const h = norm(n.innerHTML); if (/[A-Za-zÀ-ÿ]{2}/.test(n.textContent)) out.block.add(h); return; }
    for (const c of n.childNodes) walk(c);
  };
  walk(document.documentElement);
  return {text: [...out.text], block: [...out.block], attr: [...out.attr]};
}
"""

def merge(acc, r):
    for k in ('text', 'block', 'attr'):
        for s in r[k]:
            if s not in acc[k]: acc[k].append(s)

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--only', default=''); ap.add_argument('-o', default='')
    a = ap.parse_args()
    srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(H, directory=ROOT)); srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start(); base = f'http://127.0.0.1:{srv.server_address[1]}'
    res = {}
    with sync_playwright() as p:
        kw = {'args': ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader']}
        if os.environ.get('CHROME_PATH'): kw['executable_path'] = os.environ['CHROME_PATH']
        br = p.chromium.launch(**kw)
        ctx = br.new_context(viewport={'width': 1280, 'height': 900}); ctx.route(re.compile(r'^https?://(?!127\.0\.0\.1)'), lambda r: r.abort())
        for name in PAGES:
            if a.only and a.only != name: continue
            pg = ctx.new_page(); pg.on('dialog', lambda d: d.dismiss())
            pg.goto(f'{base}/{name}.html?test', wait_until='load'); pg.wait_for_timeout(1500)
            acc = {'text': [], 'block': [], 'attr': []}
            merge(acc, pg.evaluate(COLLECT))
            # Details öffnen, Tabs und Auswahlgruppen durchklicken (ohne Downloads/Löschen)
            pg.evaluate("document.querySelectorAll('details').forEach(d=>d.open=true)"); pg.wait_for_timeout(200); merge(acc, pg.evaluate(COLLECT))
            for sel in ['[role=tab]', '.seg button', '.tabs button', '.tab', 'button.ptab', '.ptabs button']:
                n = pg.locator(sel).count()
                for i in range(min(n, 12)):
                    try:
                        pg.locator(sel).nth(i).click(timeout=800); pg.wait_for_timeout(250); merge(acc, pg.evaluate(COLLECT))
                    except Exception: pass
            res[name] = acc; pg.close()
            print(name, {k: len(v) for k, v in acc.items()}, file=sys.stderr)
    s = json.dumps(res, ensure_ascii=False, indent=1)
    if a.o: open(a.o, 'w', encoding='utf-8').write(s)
    else: print(s)

if __name__ == '__main__': main()
