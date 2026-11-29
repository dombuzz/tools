// Prototyp «Kompakte Ansicht»: drei Stufen, nur aktiv mit ?kompakt=1|2|3 (0 = aus). Die Wahl bleibt im Tab (sessionStorage).
// Wirkt über allgemeine Selektoren auf alle Seiten; unten links sitzt zum Vergleichen ein kleiner Umschalter (nur im Prototyp).
(function () {
  if (window.top !== window) return; // eingebettete Ansichten bleiben unverändert
  var d = document, r = d.documentElement, st = null;
  // Stufe 1: Abstände knapper · Stufe 2: Abstände knapp und Schrift 14 px · Stufe 3: wie 2, dazu Kurzbeschreibungen weg und noch dichter
  var L = {
    1: { fs: '', bp: 24, pad: 14, gap: 10, mb: 12, cell: '5px 7px', ctl: 7, fav: '7px 11px', mi: 6 },
    2: { fs: 14, bp: 14, pad: 10, gap: 7, mb: 8, cell: '3px 6px', ctl: 5, fav: '5px 9px', mi: 4 },
    3: { fs: 13.5, bp: 10, pad: 8, gap: 6, mb: 6, cell: '2px 5px', ctl: 4, fav: '4px 8px', mi: 3 }
  };
  function css(n) {
    var v = L[n]; if (!v) return '';
    var k = 'html[data-k="' + n + '"] ', c = '';
    if (v.fs) c += k + '{font-size:' + v.fs + 'px!important}' + k + 'body{font-size:' + v.fs + 'px!important;line-height:1.4!important}';
    c += k + 'body{padding-block:' + v.bp + 'px!important}';
    c += k + ':is(.wrap,.container,main){padding-block:0!important}';
    c += k + ':is(.card,.step,.panel,.take,.nowc,.wkg,.manual){padding:' + v.pad + 'px!important;gap:' + v.gap + 'px!important;margin-bottom:' + v.mb + 'px!important}';
    c += k + 'h1{margin-block:0 ' + v.mb + 'px!important}' + k + ':is(h2,h3){margin-block:' + v.gap + 'px ' + Math.round(v.gap / 2) + 'px!important}';
    c += k + '.sub{margin-bottom:' + v.mb + 'px!important}';
    c += k + ':is(th,td){padding:' + v.cell + '!important}';
    c += k + ':is(select,input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]),textarea){padding-block:' + v.ctl + 'px!important}';
    c += k + 'button:not(.themebtn):not(.subbtn){padding-block:' + v.ctl + 'px!important}';
    c += k + ':is(.seg button,.ctog button,.wseg button,.ratio-seg button){padding-block:' + v.ctl + 'px!important}';
    c += k + '.sel-btn{padding-block:' + (v.ctl + 5) + 'px!important}' + k + '.select::after{top:' + (v.ctl + 15) + 'px!important}';
    c += k + '.favgrid{gap:' + v.gap + 'px!important}' + k + '.favs{margin-top:' + v.mb + 'px!important}' + k + '.favcard{padding:' + v.fav + '!important}';
    c += k + ':is(.mi,.ms){padding-block:' + v.mi + 'px!important}' + k + '.mg{margin-top:' + v.gap + 'px!important}';
    c += k + '.ticker{margin:' + v.mb + 'px 0 ' + Math.round(v.mb / 2) + 'px!important}' + k + 'footer{margin-top:' + (v.bp + 8) + 'px!important}';
    if (n === 3) c += k + ':is(.sub,.favcard small,.favsort,.favhint){display:none!important}' + k + '.favcard img{width:18px!important;height:18px!important}';
    return c;
  }
  function apply(n) {
    n = L[n] ? +n : 0;
    try { sessionStorage.setItem('dbz-kompakt', n); } catch (e) {}
    if (!st) { st = d.createElement('style'); (d.head || r).appendChild(st); }
    st.textContent = css(n);
    if (n) r.setAttribute('data-k', n); else r.removeAttribute('data-k');
    var bar = d.getElementById('dbz-kbar');
    if (bar) [].forEach.call(bar.querySelectorAll('button'), function (b) { b.setAttribute('aria-pressed', +b.dataset.n === n ? 'true' : 'false'); });
  }
  function bar() {
    if (d.getElementById('dbz-kbar') || !d.body) return;
    var b = d.createElement('div'); b.id = 'dbz-kbar'; b.setAttribute('translate', 'no');
    b.innerHTML = '<span>Kompakt</span>' + [[0, 'aus'], [1, '1'], [2, '2'], [3, '3']].map(function (x) { return '<button type="button" data-n="' + x[0] + '">' + x[1] + '</button>'; }).join('');
    var s = d.createElement('style');
    s.textContent = '#dbz-kbar{position:fixed;left:12px;bottom:12px;z-index:60;display:flex;align-items:center;gap:4px;padding:4px 6px;border-radius:16px;border:1px solid var(--line,#2f2f34);background:var(--card,#1c1c1f);font:600 12px/1 system-ui,sans-serif;color:var(--muted,#9a9aa2)}' +
      '#dbz-kbar span{padding:0 4px}#dbz-kbar button{all:unset;cursor:pointer;min-width:22px;padding:5px 6px;border-radius:12px;text-align:center;color:inherit}' +
      '#dbz-kbar button:hover{color:var(--text,#ececef)}#dbz-kbar button[aria-pressed="true"]{background:var(--accent,#ff4d64);color:#fff}';
    d.head.appendChild(s); d.body.appendChild(b);
    b.addEventListener('click', function (e) { var t = e.target.closest('button'); if (t) apply(t.dataset.n); });
    apply(r.getAttribute('data-k') || 0);
  }
  var q = new URLSearchParams(location.search).get('kompakt'), cur = q !== null ? q : (function () { try { return sessionStorage.getItem('dbz-kompakt'); } catch (e) { return ''; } })();
  apply(cur);
  if (d.body) bar(); else d.addEventListener('DOMContentLoaded', bar);
})();
