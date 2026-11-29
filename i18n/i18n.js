/* Deutsche Oberfläche (/de/…): übersetzt Texte der rumantschen Originalseiten zur Laufzeit anhand des Wörterbuchs i18n/de.js.
 * Schlüssel = Originaltext (Leerraum normalisiert). Fehlt ein Eintrag, bleibt der rumantsche Text stehen (Meldung in window.__dbzMiss).
 * Wörterbuch: window.DBZ_DICT = {"*": {…}, "pages": {seite: {…}}, "@de": [seiten]}. Platzhalter wie {n} stehen für beliebigen Text. */
(function () {
  'use strict';
  var D = window.DBZ_DICT;
  if (window.DBZ_LANG !== 'de' || !D) return;
  var d = document, root = d.documentElement;
  root.lang = 'de';

  // Seitenname aus dem Pfad: /de/Plan → Plan, /de/ → index
  var PAGE = location.pathname.replace(/^\/de(\/|$)/, '/').replace(/\.html$/, '').replace(/^\/+|\/+$/g, '') || 'index';
  var G = D['*'] || {}, PG = (D.pages && D.pages[PAGE]) || {}, DE_PAGES = {};
  (D['@de'] || []).forEach(function (p) { DE_PAGES[p] = 1; });
  var norm = function (s) { return s.replace(/\s+/g, ' ').trim(); };
  var each = Array.prototype.forEach, elems = function (n) { return Array.prototype.filter.call(n.childNodes, function (c) { return c.nodeType === 1; }); };

  // Muster mit {name}-Platzhaltern vorbereiten (längste zuerst)
  var PATS = [], OUT = Object.create(null);
  function addPats(src) {
    Object.keys(src).forEach(function (k) {
      OUT[norm(String(src[k]).replace(/<[^>]+>/g, ' '))] = 1;
      if (!/\{[a-z]+\}/i.test(k)) return;
      var names = [], re = k.split(/(\{[a-z]+\})/i).map(function (p) {
        var m = /^\{([a-z]+)\}$/i.exec(p);
        if (m) { names.push(m[1]); return '([\\s\\S]+?)'; }
        return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }).join('');
      PATS.push({ re: new RegExp('^' + re + '$'), names: names, val: src[k], len: k.length });
    });
  }
  // Klassen, die theme.js erst nach dem Laden ergänzt (dbz-…), zählen für den Vergleich nicht
  var canon = function (k) { return k.indexOf('dbz-') < 0 ? k : k.replace(/ dbz-[\w-]+/g, '').replace(/class="dbz-[\w-]+ /g, 'class="'); };
  [G, PG].forEach(function (src) { Object.keys(src).forEach(function (k) { var c = canon(k); if (c !== k && src[c] === undefined) src[c] = src[k]; }); });
  addPats(G); addPats(PG);
  PATS.sort(function (a, b) { return b.len - a.len; });

  var miss = window.__dbzMiss = window.__dbzMiss || {};
  function note(k, kind) { if (/[A-Za-zÀ-ÿ]{3}/.test(k) && !OUT[k]) miss[k] = kind; }

  function look(k) { var v = PG[k]; return v !== undefined ? v : G[k]; }
  function tr(k) {
    var v = look(k);
    if (v !== undefined) return v;
    for (var i = 0; i < PATS.length; i++) {
      var m = PATS[i].re.exec(k); if (!m) continue;
      var cap = {};
      PATS[i].names.forEach(function (n, j) {
        var c = m[j + 1], t = look(c);
        cap[n] = t !== undefined && !/^[\d\s.,'’%]+$/.test(c) ? t : c;
      });
      return PATS[i].val.replace(/\{([a-z]+)\}/gi, function (x, n) { return cap[n] !== undefined ? cap[n] : x; });
    }
    return null;
  }
  // Für Skripte: window.dbzTr('Text') liefert die deutsche Fassung (oder den Text unverändert)
  window.dbzTr = function (s) { var v = tr(norm(String(s))); return v === null ? s : v; };

  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, svg: 1, SVG: 1, CANVAS: 1 };
  var INL = { A: 1, B: 1, I: 1, EM: 1, STRONG: 1, CODE: 1, KBD: 1, SMALL: 1, SPAN: 1, U: 1, BR: 1, SUP: 1, SUB: 1, MARK: 1, S: 1 };
  var ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'label'];
  var META = /^(description|og:title|og:description|og:site_name|twitter:title|twitter:description)$/;
  var lastText = new WeakMap(), lastHtml = new WeakMap(), lastAttr = new WeakMap();

  function blockOK(el) {
    if (!el.firstElementChild) return false;
    var all = el.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) { var x = all[i]; if (!INL[x.nodeName] || x.id || x.hasAttribute('onclick')) return false; }
    return true;
  }

  // Übersetztes HTML in die vorhandenen Elemente einsetzen, ohne sie zu ersetzen (Verweise und Handler bleiben erhalten)
  function same(a, b) {
    var ae = elems(a), be = elems(b);
    if (ae.length !== be.length) return false;
    for (var i = 0; i < ae.length; i++) if (ae[i].nodeName !== be[i].nodeName || !same(ae[i], be[i])) return false;
    return true;
  }
  function gaps(parent) {
    var out = [], cur = [];
    each.call(parent.childNodes, function (n) { if (n.nodeType === 1) { out.push(cur); cur = []; } else if (n.nodeType === 3) cur.push(n); });
    out.push(cur); return out;
  }
  function apply(el, src) {
    var ae = elems(el), be = elems(src), og = gaps(el), tg = gaps(src);
    for (var g = 0; g < og.length; g++) {
      var want = tg[g].map(function (n) { return n.data; }).join(''), have = og[g];
      if (have.length) { if (have[0].data !== want) have[0].data = want; for (var r = 1; r < have.length; r++) have[r].remove(); }
      else if (want) el.insertBefore(d.createTextNode(want), g < ae.length ? ae[g] : null);
    }
    for (var i = 0; i < ae.length; i++) {
      (function (o, s) { each.call(s.attributes, function (at) { if (o.getAttribute(at.name) !== at.value) o.setAttribute(at.name, at.value); }); })(ae[i], be[i]);
      apply(ae[i], be[i]);
    }
  }

  function blk(el) {
    if (!/[A-Za-zÀ-ÿ]{2}/.test(el.textContent)) return false;
    var key = canon(norm(el.innerHTML).replace(/(href|src)="\/de\/([^"]*)"/g, '$1="/$2"'));
    if (lastHtml.get(el) === key) return true;
    var v = tr(key);
    if (v === null) return false;
    var t = d.createElement('template'); t.innerHTML = v;
    if (same(el, t.content)) apply(el, t.content); else el.innerHTML = v;
    lastHtml.set(el, canon(norm(el.innerHTML).replace(/(href|src)="\/de\/([^"]*)"/g, '$1="/$2"')));
    return true;
  }

  function txt(n) {
    var raw = n.data, k = norm(raw);
    if (!k || !/[A-Za-zÀ-ÿ]{2}/.test(k) || lastText.get(n) === raw) return;
    var v = tr(k);
    if (v === null) { note(k, 't'); return; }
    var lead = /^\s*/.exec(raw)[0], trail = /\s*$/.exec(raw)[0];
    // Wortverbinder (U+2060) am Rand der Übersetzung entfernt den Leerraum an dieser Seite (z. B. «Team» + «pläne» → «Teampläne»)
    if (v.charAt(v.length - 1) === '\u2060') { v = v.slice(0, -1); trail = ''; }
    if (v.charAt(0) === '\u2060') { v = v.slice(1); lead = ''; }
    var out = lead + v + trail;
    if (out !== raw) n.data = out;
    lastText.set(n, out);
  }

  function attrs(n) {
    var i, a, v, t, k, o = lastAttr.get(n) || {};
    for (i = 0; i < ATTRS.length; i++) {
      a = ATTRS[i]; v = n.getAttribute(a);
      if (v && /[A-Za-zÀ-ÿ]{2}/.test(v) && o[a] !== v) {
        k = norm(v); t = tr(k);
        if (t !== null) { if (t !== v) n.setAttribute(a, t); o[a] = t; lastAttr.set(n, o); } else note(k, 'a');
      }
    }
    if (n.nodeName === 'INPUT' && /^(button|submit|reset)$/.test(n.type)) { v = n.getAttribute('value'); if (v) { t = tr(norm(v)); if (t !== null && t !== v) n.setAttribute('value', t); } }
    if (n.nodeName === 'META') {
      var nm = n.getAttribute('name') || n.getAttribute('property') || '';
      if (META.test(nm) && n.content) { t = tr(norm(n.content)); if (t !== null && t !== n.content) n.content = t; }
    }
  }

  // Verweise auf übersetzte Seiten zeigen auf /de/…
  function dePath(href) {
    if (!href || /^(#|javascript:|mailto:|tel:|data:|blob:)/i.test(href)) return null;
    var u; try { u = new URL(href, location.href); } catch (e) { return null; }
    if (u.origin !== location.origin || /^\/de(\/|$)/.test(u.pathname)) return null;
    var p = u.pathname.replace(/\.html$/, '').replace(/^\/+|\/+$/g, '') || 'index';
    if (!DE_PAGES[p]) return null;
    return '/de/' + (p === 'index' ? '' : p) + u.search + u.hash;
  }
  function links(n) {
    var nm = n.nodeName, at = nm === 'A' ? 'href' : nm === 'IFRAME' ? 'src' : '';
    if (!at) return;
    var h = n.getAttribute(at), np = dePath(h);
    if (np && np !== h) n.setAttribute(at, np);
  }

  function walk(n) {
    if (n.nodeType === 3) { txt(n); return; }
    if (n.nodeType !== 1 || SKIP[n.nodeName] || n.getAttribute('translate') === 'no') return;
    attrs(n); links(n);
    if (n.nodeName === 'TEXTAREA') return;
    if (blockOK(n) && blk(n)) { var l = n.querySelectorAll('a[href]'); for (var i = 0; i < l.length; i++) links(l[i]); return; }
    var c = n.firstChild, nx;
    while (c) { nx = c.nextSibling; walk(c); c = nx; }
  }
  function run(n) {
    if (n.nodeType === 3) n = n.parentNode;
    if (!n || n.nodeType !== 1 || (n.closest && n.closest('[translate="no"]'))) return;
    walk(n);
  }

  var obs = new MutationObserver(function (list) {
    var seen = new Set();
    list.forEach(function (m) {
      var t = m.type === 'characterData' ? m.target.parentNode : m.target;
      for (var a = t; a && a !== root; a = a.parentNode) if (lastHtml.has(a)) { t = a; break; } // Änderung in einem übersetzten Block: ab dem Block prüfen
      if (t && t.nodeType === 1 && !seen.has(t)) { seen.add(t); run(t); }
    });
  });
  function unhide() { var h = d.getElementById('dbz-i18n-hide'); if (h) h.remove(); }
  function start() {
    run(root);
    obs.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS.concat(['href', 'src', 'value', 'content']) });
    unhide();
    window.dispatchEvent(new Event('dbz-i18n'));
  }
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', start); else start();
  setTimeout(unhide, 1500); // Notausgang: Seite nie dauerhaft verstecken
})();
