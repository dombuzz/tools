// Kompakte Ansicht: weniger Abstand, Schrift 13,5 px, Kurzbeschreibungen der Favoriten als Tooltip. Wird von theme.js nur geladen,
// wenn die Ansicht an ist (localStorage dbz-kompakt = 1) oder der Knopf im Zahnrad-Menü sie einschaltet. window.dbzKompakt(an) schaltet um.
(function () {
  if (new URLSearchParams(location.search).has('embed')) return; // ?embed-Ansichten bleiben unverändert (das SharePoint-Overlay nicht)
  var d = document, r = d.documentElement, st = null, obs = null;
  var fs = 13.5, bp = 10, pad = 8, gap = 6, mb = 6, cell = '2px 5px', ctl = 4, fav = '4px 8px', mi = 3, k = 'html[data-k] ';
  var CSS = k + '{font-size:' + fs + 'px!important}' + k + 'body{font-size:' + fs + 'px!important;line-height:1.4!important;padding-block:' + bp + 'px!important}' +
    k + ':is(.wrap,.container,main){padding-block:0!important}' +
    k + ':is(.card,.step,.panel,.take,.nowc,.wkg,.manual){padding:' + pad + 'px!important;gap:' + gap + 'px!important;margin-bottom:' + mb + 'px!important}' +
    k + 'h1{margin-block:0 ' + mb + 'px!important}' + k + ':is(h2,h3){margin-block:' + gap + 'px ' + (gap / 2) + 'px!important}' +
    k + '.sub{margin-bottom:' + mb + 'px!important}' + k + ':is(th,td){padding:' + cell + '!important}' +
    k + ':is(select,input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]),textarea){padding-block:' + ctl + 'px!important}' +
    k + 'button:not(.themebtn):not(.subbtn){padding-block:' + ctl + 'px!important}' +
    k + '.sel-btn{padding-block:' + (ctl + 5) + 'px!important}' + k + '.select::after{top:' + (ctl + 15) + 'px!important}' +
    k + '.favgrid{gap:' + gap + 'px!important}' + k + '.favs{margin-top:' + mb + 'px!important}' + k + '.favcard{padding:' + fav + '!important}' +
    k + ':is(.mi,.ms){padding-block:' + mi + 'px!important}' + k + '.mg{margin-top:' + gap + 'px!important}' +
    k + '.ticker{margin:' + mb + 'px 0 ' + (mb / 2) + 'px!important}' + k + 'footer{margin-top:' + (bp + 8) + 'px!important}' +
    k + ':is(.sub,.favcard small,.favsort){display:none!important}' + k + '.favcard img{width:18px!important;height:18px!important}';
  // Kurzbeschreibungen der Favoriten bleiben als Tooltip erreichbar
  function tips() { [].forEach.call(d.querySelectorAll('.favcard:not([title])'), function (c) { var s = c.querySelector('small'); if (s && s.textContent) c.title = s.textContent; }); }
  window.dbzKompakt = function (on) {
    if (!st) { st = d.createElement('style'); st.textContent = CSS; (d.head || r).appendChild(st); }
    if (on) r.setAttribute('data-k', '1'); else r.removeAttribute('data-k');
    if (on && !obs && d.body) { obs = new MutationObserver(tips); obs.observe(d.body, { childList: true, subtree: true }); tips(); }
    if (!on && obs) { obs.disconnect(); obs = null; }
  };
  window.dbzKompakt(true);
  if (!d.body) d.addEventListener('DOMContentLoaded', function () { if (r.hasAttribute('data-k') && !obs) { obs = new MutationObserver(tips); obs.observe(d.body, { childList: true, subtree: true }); tips(); } });
})();
