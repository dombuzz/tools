// Knöpfe oben rechts neben dem Zahnrad auf /background und /random: ganz links Vollbild, dazwischen der Link zur Schwesterseite.
// <script src="/topbar.js" data-to="/random|/background"></script> im <body>
(function () {
  var to = document.currentScript.getAttribute('data-to'), root = document.documentElement;
  var ICON = {
    '/random': ['Fund or d’ina cifra (/random)', '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01" stroke-width="2.8"/>'],
    '/background': ['Mussar ils funds (/background)', '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M4 18l5-5 4 4 3-3 4 4"/>']
  };
  var st = document.createElement('style');
  st.textContent = '.themebtn.linkbtn{right:52px;text-decoration:none}.themebtn.fsbtn{right:92px}.themebtn.fsbtn[hidden]{display:none}';
  document.head.appendChild(st);
  function svg(p) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + p + '</svg>'; }
  var a = document.createElement('a'); a.className = 'themebtn linkbtn'; a.href = to; a.title = ICON[to][0]; a.setAttribute('aria-label', ICON[to][0]); a.innerHTML = svg(ICON[to][1]);
  // Vollbild: wo der Browser das nicht kann (z. B. iPhone), bleibt der Knopf verborgen
  var fs = document.createElement('button'); fs.type = 'button'; fs.className = 'themebtn fsbtn'; fs.hidden = true;
  var enter = root.requestFullscreen || root.webkitRequestFullscreen, exit = document.exitFullscreen || document.webkitExitFullscreen;
  function isFull() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
  function paint() {
    var on = isFull(), t = on ? 'Bandunar il maletg entir' : 'Maletg entir';
    fs.title = t; fs.setAttribute('aria-label', t);
    fs.innerHTML = svg('<path d="' + (on ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5') + '"/>');
  }
  if (enter && (document.fullscreenEnabled || document.webkitFullscreenEnabled)) {
    fs.hidden = false; paint();
    fs.addEventListener('click', function () { var p = isFull() ? exit.call(document) : enter.call(root); if (p && p.catch) p.catch(function () {}); fs.blur(); });
    ['fullscreenchange', 'webkitfullscreenchange'].forEach(function (e) { document.addEventListener(e, paint); });
  }
  document.body.appendChild(fs); document.body.appendChild(a);
})();
