// Modus test: eigene Funktionstests nicht in der Statistik zählen (gilt pro Browser, bis man ihn ausschaltet)
// Einschalten: eine beliebige Seite mit ?test öffnen (z. B. tools.dombuzz.ch/visual?test), ausschalten mit ?test=0
// oder mit dem ✕ am Hinweis unten links. Im Testmodus werden Aufrufe, Nutzungen, Likes und Favoriten nicht an den Worker geschickt.
(function () {
  var K = 'dbz-test', u = new URL(location.href), p = u.searchParams.get('test');
  try {
    if (p !== null) {
      if (p === '0' || p === 'off') localStorage.removeItem(K); else localStorage.setItem(K, '1');
      u.searchParams.delete('test'); history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    }
    if (localStorage.getItem(K) !== '1') return;
  } catch (e) { return; }
  window.dbzTest = true;
  var f = window.fetch;
  // Gerät beim Worker als Test-Gerät melden: alle bisherigen Einträge dieses Browsers fallen aus der Statistik (auch rückwirkend)
  setTimeout(function () { var c = window.dbzCid && dbzCid(); if (c) f('https://fragrant-grass-c193.zappa-pfadi.workers.dev/exclude?c=' + encodeURIComponent(c), { method: 'POST', keepalive: true }).catch(function () {}); }, 0);
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var m = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    if (m === 'POST' && /\.workers\.dev\//.test(url) && !/\/(feedback|backup|game|plan-alias)(\/|$|\?)/.test(url)) // Feedback, Backup und Plan-Aliase sind keine Statistik und gehen auch im Testmodus durch
      return Promise.resolve(new Response('{"ok":true,"test":true}', { headers: { 'Content-Type': 'application/json' } }));
    return f.apply(this, arguments);
  };
  var show = function () {
    if (document.getElementById('dbz-testbadge')) return;
    var b = document.createElement('div'); b.id = 'dbz-testbadge';
    b.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:9999;display:flex;align-items:center;gap:8px;padding:5px 6px 5px 11px;border-radius:var(--r-pill,999px);background:#ffb86b;color:#121214;border:2px solid #ff4d64;font:600 12px/1.2 system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.3)';
    var onDash = /^\/(dashboard|stats)(\.html)?\/?$/.test(location.pathname);
    b.innerHTML = '<span>Conturn da test – naginas statisticas</span>' +
      (onDash ? '' : '<a href="/dashboard" title="Avrir il dashboard" style="color:inherit;font-weight:700;text-decoration:underline;text-underline-offset:2px;white-space:nowrap">Dashboard →</a>') +
      '<button type="button" title="Terminar il conturn da test" aria-label="Terminar il conturn da test" style="border:0;background:rgba(0,0,0,.15);color:inherit;border-radius:var(--r-pill,999px);width:20px;height:20px;padding:0;font:700 12px/1 system-ui;cursor:pointer">✕</button>';
    b.querySelector('button').onclick = function () { try { localStorage.removeItem(K); } catch (e) {} location.reload(); };
    document.body.appendChild(b);
  };
  if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
})();

// Hell/Dunkel für tools.dombuzz.ch – an einem Ort für alle Tools
// Einbinden: <script src="/theme.js"></script> ganz oben im <head> (ohne defer, damit nichts aufblitzt)
// Wählt anhand des Gerätemodus (prefers-color-scheme) und bietet oben rechts einen kleinen Umschalter.
// Die Wahl wird im Browser gespeichert (dbz-theme). Pages lesen die Farben aus CSS-Variablen; Seiten mit Canvas/Charts
// hören auf das Ereignis «dbz-theme» (window.dbzTheme() liefert 'light' oder 'dark').
(function () {
  var d = document, r = d.documentElement, mq = matchMedia('(prefers-color-scheme: light)');
  var saved = function () { try { var t = localStorage.getItem('dbz-theme'); return t === 'light' || t === 'dark' ? t : null; } catch (e) { return null; } };
  r.dataset.theme = saved() || (mq.matches ? 'light' : 'dark');
  window.dbzTheme = function () { return r.dataset.theme; };
  // Farbstärke: «soft» = alle Akzent- und Statusfarben weniger kräftig (Sättigung auf zwei Drittel); gespeichert in dbz-tone
  var savedTone = function () { try { return localStorage.getItem('dbz-tone') === 'soft' ? 'soft' : ''; } catch (e) { return ''; } };
  if (savedTone()) r.dataset.tone = 'soft';

  var css = ':root{--r-xs:6px;--r-s:8px;--r-m:12px;--r-l:14px;--r-pill:999px;--t-fast:.15s;--t-slow:.5s;--font-ui:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--font-code:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--elev:0 8px 24px var(--shadow);--on-accent:#121214;--on-sel:#fff;--surface2:#18181b;--surface3:#202024;--dim:#6a6a72;--shadow:rgba(0,0,0,.55);--lab:#ff9a3c;--wash:rgba(255,77,100,.08);--warn-text:#ffd2a8;--ok-text:#8fd9a8}' +
    ':root[data-theme="light"]{color-scheme:light;' +
    '--bg:#f4f4f7;--card:#fff;--panel:#fff;--field:#ececf1;--text:#1c1c20;--ink:#1c1c20;--fg:#1c1c20;' +
    '--muted:#686872;--mute:#686872;--line:#dcdce3;--border:#dcdce3;' +
    '--accent:#d02843;--acc:#d02843;--accent-dark:#ad1c34;--acc2:#ad1c34;--link:#c4243f;--accent-ink:#fff;--on-accent:#fff;' +
    '--mono:#e9e9ef;--code:#e9e9ef;--ok:#2a8a50;--warn:#a8650a;--err:#c81d3a;--bad:#c81d3a;' +
    '--ok-bg:#dff3e6;--warn-bg:#faedd2;--err-bg:#fadde1;--lab:#c9650a;' +
    '--surface2:#f0f0f4;--surface3:#e6e6ec;--dim:#8a8a94;--shadow:rgba(30,30,40,.18);--wash:rgba(208,40,67,.08);--warn-text:#7a4208;--ok-text:#1c6b3a}' +
    /* Auswahl-Elemente: bei Hover und Auswahl weisser Text, sonst dunkel */
    '.seg button,.ratio-seg button,.ptab,.tab,.tabs button,.ctog button,.wseg button,.tool,.seg input+label{color:var(--text)}' +
    '.seg button:hover,.seg button[aria-pressed="true"],.ratio-seg button:hover,.ratio-seg button.active,.ptab:hover,.ptab[aria-selected="true"],.tab:hover,.tab[aria-selected="true"],' +
    '.tabs button:hover,.tabs button[aria-selected="true"],.ctog button:hover,.ctog button[aria-pressed="true"],' +
    '.wseg button:hover,.wseg button[aria-pressed="true"],.tool:hover,.tool[aria-pressed="true"],.seg input:checked+label,.seg input+label:hover' +
    '{background:var(--accent)!important;border-color:var(--accent)!important;color:#fff!important}' +
    'html.dbz-sh .card:not([style*="background"]),html.dbz-sh .panel{background:color-mix(in srgb,var(--card,#1c1c1f) 80%,transparent)}html.dbz-sh .card{-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px)}' +
    '.themebtn{position:fixed;top:12px;right:12px;z-index:50;width:32px;height:32px;padding:0;display:grid;place-items:center;border-radius:50%;' +
    'border:1px solid var(--line,#2f2f34);background:var(--card,#1c1c1f);color:var(--muted,#9a9aa2);cursor:pointer;opacity:.7;transition:opacity var(--t-fast,.15s),border-color var(--t-fast,.15s),color var(--t-fast,.15s);box-shadow:none}' +
    '.themebtn:hover,.themebtn:focus-visible{opacity:1;color:var(--text,#ececef);border-color:var(--accent,#ff4d64);background:var(--field,#26262a)}' +
    '.themebtn svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
    '.themebtn.optbtn{top:52px;--dy:-40px}.themebtn.tonebtn{top:92px;--dy:-80px}.themebtn.fontbtn{top:132px;--dy:-120px;font:600 12px/1 system-ui,sans-serif;letter-spacing:-.02em}.themebtn.fontbtn[aria-expanded="true"]{opacity:1;color:var(--accent,#ff4d64);border-color:var(--accent,#ff4d64)}.themebtn.bgbtn{top:172px;--dy:-160px}.themebtn.bgbtn[aria-pressed="true"]{opacity:1;color:var(--accent,#ff4d64);border-color:var(--accent,#ff4d64)}.fanline{position:fixed;top:187.25px;right:28px;width:var(--r,52px);height:2px;margin:0;border-radius:1px;transform-origin:100% 50%;transform:rotate(var(--a,0deg));background:var(--c,var(--accent,#ff4d64));opacity:.55;transition:opacity var(--t-fast,.15s);z-index:49;pointer-events:none}.fanline[hidden]{display:none}.fanline.on,.fanline.hov{opacity:1}.fanline.opening{animation:dbz-line .5s cubic-bezier(.3,.7,.3,1) backwards;animation-delay:calc(var(--i,0)*.06s + .12s)}.fanline.closing{animation:dbz-line .3s cubic-bezier(.3,.7,.3,1) reverse forwards}.themebtn.subbtn{top:172px;right:12px;transform:translate(var(--fx,0),var(--fy,0));font:600 13px/1 system-ui,sans-serif}.themebtn.subbtn:hover,.themebtn.subbtn:focus-visible{opacity:1;color:var(--c);border-color:var(--c);background:color-mix(in srgb,var(--c) 14%,var(--card,#1c1c1f))}.themebtn.subbtn[aria-pressed="true"]{opacity:1;color:#fff;background:var(--c);border-color:var(--c)}html .themebtn.bgbtn[aria-pressed="true"]{color:var(--c,var(--accent,#ff4d64));border-color:var(--c,var(--accent,#ff4d64))}.themebtn.bgbtn[aria-pressed="true"]{opacity:1;color:var(--accent,#ff4d64);border-color:var(--accent,#ff4d64)}.themebtn[hidden]{display:none}.themebtn.tonebtn[aria-pressed="true"]{opacity:1;color:var(--accent,#ff4d64);border-color:var(--accent,#ff4d64)}' +
    '.themebtn.gearbtn svg{transition:transform .5s cubic-bezier(.3,.7,.3,1)}.themebtn.gearbtn[aria-expanded="true"]{opacity:1}.themebtn.gearbtn[aria-expanded="true"] svg{transform:rotate(90deg)}' +
    /* Zellteilung nach unten: der Tropfen löst sich aus dem Modus-Knopf, dieser streckt sich dabei kurz; beim Schliessen läuft alles rückwärts */
    '@keyframes dbz-split{0%{transform:translateY(var(--dy,-40px)) scale(.9);opacity:0}25%{transform:translateY(calc(var(--dy,-40px)*.675)) scale(.82,1.32);opacity:.7}68%{transform:translateY(5px) scale(1.12,.9)}}' +
    '@keyframes dbz-line{0%{transform:rotate(var(--a)) scaleX(0);opacity:0}100%{transform:rotate(var(--a)) scaleX(1);opacity:1}}' +
    '@keyframes dbz-fan{0%{transform:translate(0,0) scale(.8);opacity:0}30%{opacity:.8}65%{transform:translate(calc(var(--fx)*1.14),calc(var(--fy)*1.14)) scale(1.08,.94)}100%{transform:translate(var(--fx),var(--fy))}}' +
    '@keyframes dbz-parent{0%{transform:none}30%{transform:scale(.93,1.16)}62%{transform:scale(1.05,.95)}100%{transform:none}}' +
    '.themebtn.opening{animation:dbz-split .5s cubic-bezier(.3,.7,.3,1) backwards}.themebtn.tonebtn.opening{animation-delay:.07s}' +
    '.themebtn.closing{animation:dbz-split .45s cubic-bezier(.3,.7,.3,1) reverse forwards}.themebtn.optbtn.closing{animation-delay:.05s}' +
    '@keyframes dbz-splitx{0%{transform:translateX(var(--dx,40px)) scale(.9);opacity:0}25%{transform:translateX(calc(var(--dx,40px)*.675)) scale(1.32,.82);opacity:.7}68%{transform:translateX(-5px) scale(.9,1.12)}}' +
    '.themebtn.langbtn{right:var(--lr,52px);text-decoration:none;font:600 11px/1 system-ui,sans-serif;letter-spacing:.03em}.themebtn.langbtn.opening{animation-name:dbz-splitx;animation-delay:.03s}.themebtn.langbtn.closing{animation-name:dbz-splitx}' +
    '.themebtn.subbtn.opening{animation:dbz-fan .5s cubic-bezier(.3,.7,.3,1) backwards;animation-delay:calc(var(--i,0)*.06s)}.themebtn.subbtn.closing{animation:dbz-fan .38s cubic-bezier(.3,.7,.3,1) reverse forwards}.themebtn.dividing{transform-origin:50% 0;animation:dbz-parent .5s ease-in-out}.themebtn.dividing-rev{transform-origin:50% 0;animation:dbz-parent .45s ease-in-out reverse}' +
    /* Zufalls-Knopf im Shader-Fächer: Regenbogenring mit «?», Linie als Regenbogenverlauf */
    '.fanline.rnd{background:linear-gradient(90deg,#ff3b3b,#ffa629,#ffe14d,#4cd964,#2ec4ff,#6a5cff,#c04bff)}.fanline.rnd.hov{opacity:1}' +
    /* Schrift und Grösse: Auswahlfeld neben dem Knopf «Aa» */
    '.fontpn{position:fixed;top:132px;right:56px;z-index:51;width:min(264px,calc(100vw - 76px));padding:12px;border-radius:14px;border:1px solid var(--border,#2f2f34);background:color-mix(in srgb,var(--card,#1c1c1f) 90%,transparent);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);color:var(--text,#ececef);font-size:13px;line-height:1.4;box-shadow:var(--elev,0 8px 24px rgba(0,0,0,.4))}.fontpn[hidden]{display:none}' +
    '.fontpn b{display:block;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--muted,#9a9aa2);margin:0 0 6px}.fontpn .fo{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 12px}' +
    '.fontpn button{padding:6px 10px;font:inherit;font-weight:500;border-radius:8px;border:1px solid var(--border,#2f2f34);background:var(--mono,#26262a);color:var(--text,#ececef);cursor:pointer;width:auto}.fontpn button[aria-pressed="true"]{border-color:var(--accent,#ff4d64);background:color-mix(in srgb,var(--accent,#ff4d64) 14%,transparent)}' +
    '.fontpn .fz{display:flex;align-items:center;gap:8px;margin:0 0 10px}.fontpn .fz input{flex:1;min-width:0;accent-color:var(--accent,#ff4d64)}.fontpn .fz output{min-width:38px;text-align:right}' +
    '.fontpn .ff{display:flex;justify-content:space-between;align-items:center;gap:8px;color:var(--muted,#9a9aa2);font-size:12px}.fontpn .ff button{border:none;background:none;padding:2px;text-decoration:underline;color:inherit;font-weight:400}' +
    /* Tastatur: sichtbarer Fokus-Rahmen überall (nur bei Tastaturbedienung), einheitlich */
    ':where(a,button,input,select,textarea,summary,[tabindex]):focus-visible{outline:2px solid var(--accent,#ff4d64)!important;outline-offset:2px}' +
    '.themebtn:focus-visible{outline-offset:2px}' +
    /* Wer am Gerät «Bewegung reduzieren» eingestellt hat, bekommt keine Animationen */
    '@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}' +
    /* Stil «Rotverlauf + Milchglas» für alle Tools: Verlauf von etwas dunklerer Akzentfarbe zur Akzentfarbe, Karten halbdurchsichtig */
    ':root{--bar0:color-mix(in srgb,var(--accent,#ff4d64) 82%,#000);--rgrad:linear-gradient(90deg,var(--bar0),var(--accent,#ff4d64) 70%);--glass:rgba(255,255,255,.045);--glass-line:rgba(255,255,255,.09)}' +
    ':root[data-theme="light"]{--bar0:color-mix(in srgb,var(--accent,#d02843) 85%,#000);--glass:rgba(255,255,255,.62);--glass-line:rgba(28,28,32,.09)}' +
    'body::before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background:radial-gradient(55% 35% at 0% 0%,color-mix(in srgb,var(--accent,#ff4d64) 13%,transparent),transparent 70%),radial-gradient(45% 30% at 100% 35%,color-mix(in srgb,var(--accent,#ff4d64) 7%,transparent),transparent 70%),radial-gradient(60% 35% at 40% 100%,color-mix(in srgb,var(--accent,#ff4d64) 8%,transparent),transparent 70%)}' +
    '.card,.step,.panel,.take,.tw{background-color:var(--glass)!important;-webkit-backdrop-filter:blur(14px) saturate(1.2);backdrop-filter:blur(14px) saturate(1.2);border-color:var(--glass-line)!important}' +
    /* Weitere Boxen als Milchglas (Rahmenfarbe bleibt, z. B. der rote Balken links bei .nowc) */
    '.nowc,.wkg,.stage,.manual{background-color:var(--glass)!important;-webkit-backdrop-filter:blur(14px) saturate(1.2);backdrop-filter:blur(14px) saturate(1.2)}' +
    'a.tool{background-color:color-mix(in srgb,var(--card,#1c1c1f) 55%,transparent)!important;-webkit-backdrop-filter:blur(14px) saturate(1.2);backdrop-filter:blur(14px) saturate(1.2)}' +
    /* Mit aktivem Shader-Hintergrund: Textfelder, Auswahlfelder und grau hinterlegte Schaltflächen halbdurchsichtig */
    'html.dbz-sh :is(select,textarea,input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]):not([type=hidden]):not([type=button]):not([type=submit])),' +
    'html.dbz-sh :is(.seg,.ctog,.wseg,.ratio-seg,.ghost,.btn-secondary,.btn-sm,details.more,.toplink,.recbtn,.sizeseg){background-color:color-mix(in srgb,var(--mono,#26262a) 50%,transparent)!important}' +
    'html.dbz-sh :is(.ghost,.btn-secondary,.btn-sm,.toplink,.recbtn):hover{background-color:color-mix(in srgb,var(--mono,#26262a) 72%,transparent)!important}' +
    /* Shader aktiv: Format-Pillen (Data), Wappen-Kacheln (Avis), Kantons-/Gemeindelisten (Votaziuns), Ergebnisbox (Hockey) durchsichtiger */
    'html.dbz-sh .ratio-seg button:not(.active){background-color:color-mix(in srgb,var(--mono,#26262a) 40%,transparent)!important}' +
    'html.dbz-sh .cgrid .cc{background-color:color-mix(in srgb,var(--field,#26262a) 30%,transparent)!important}' +
    'html.dbz-sh #cSel{background-color:color-mix(in srgb,var(--card,#1c1c1f) 45%,transparent)!important}' +
    'html.dbz-sh .xlist{background-color:color-mix(in srgb,var(--field,#26262a) 28%,transparent)!important}' +
    'html.dbz-sh .out{background-color:color-mix(in srgb,var(--surface2,#18181b) 50%,transparent)!important}' +
    /* Zellen leicht durchsichtig: Wochenende, leer/ausserhalb, Lücke, heute – statt voller Flächen, die aus dem Glas herausfallen */
    '.we,.d.we{background-color:color-mix(in srgb,var(--surface2) 55%,transparent)!important}' +
    'td.off,td.off.we,.d.out-plan{background-color:color-mix(in srgb,var(--bg) 40%,transparent)!important}' +
    'td.gapc{background-color:color-mix(in srgb,var(--gap,var(--err)) 55%,transparent)!important}' +
    'td.today,th.today,.d.today{background-color:color-mix(in srgb,var(--accent,#ff4d64) 14%,transparent)!important}' +
    'h1 .acc,h1 em,.kw{background-image:var(--rgrad);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent}' +
    '.dbz-g{background-image:var(--rgrad)!important}.dbz-g:hover{filter:brightness(1.07)}' +
    /* Einheitliche Ablagefelder (Trair qua … / u cliccar per tscherner) in allen Tools */
    '.drop,#drop,#de-drop{border:2px dashed color-mix(in srgb,var(--muted,#9a9aa2) 45%,transparent)!important;border-radius:var(--r-l,14px)!important;padding:28px 16px!important;text-align:center!important;cursor:pointer;background-color:var(--glass)!important;color:var(--muted,#9a9aa2)!important;font-size:.85rem!important;line-height:1.45;transition:border-color var(--t-fast,.15s),background-color var(--t-fast,.15s)}' +
    '.drop>b,.drop>strong,#drop>b,#de-drop>b{display:block;font-size:1rem;font-weight:600;color:var(--text,#ececef);margin:0 0 3px}' +
    '.drop>small,.drop>span,#drop>small,#de-drop>small{display:block;margin:0;color:var(--muted,#9a9aa2);font-size:.8rem}' +
    '.drop:hover,.drop.over,.drop.drag,#drop:hover,#drop.over,#drop.drag,#de-drop:hover,#de-drop.over{border-color:var(--accent,#ff4d64)!important;background-color:color-mix(in srgb,var(--accent,#ff4d64) 7%,transparent)!important}' +
    /* Download-Knöpfe: einheitlich mit ↓ */
    '.dbz-dl::before{content:"↓";display:inline-block;margin-right:.4em;font-weight:700}' +
    '.seg button[aria-pressed="true"],.ratio-seg button.active,.ptab[aria-selected="true"],.tab[aria-selected="true"],.tabs button[aria-selected="true"],.ctog button[aria-pressed="true"],.wseg button[aria-pressed="true"],.tool[aria-pressed="true"],.seg input:checked+label{background-image:var(--rgrad)!important}' +
    '@media print{.themebtn{display:none}}';
  var s = d.createElement('style'); s.id = 'dbz-theme-css'; s.textContent = css; (d.head || r).appendChild(s);
  // Flächen in Akzentfarbe (Knöpfe, Nummern) bekommen den Rotverlauf: per Klasse dbz-g, weil CSS die Farbe nicht abfragen kann
  var acc = '', painting = 0;
  // ein einziges, dauerhaftes Mess-Element (sonst löst jedes Messen den MutationObserver erneut aus)
  var probe;
  function accent() { if (!probe) { probe = d.createElement('i'); probe.setAttribute('aria-hidden', 'true'); probe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;color:var(--accent)'; d.body.appendChild(probe); } return getComputedStyle(probe).color; }
  function grad() {
    painting = 0; if (!d.body) return; acc = accent();
    d.querySelectorAll('button,a[class],.num,.btn,[class*="btn"]').forEach(function (el) {
      if (el.classList.contains('themebtn')) return;
      // nur ändern, wenn nötig – sonst entstünde über den Observer eine Endlosschleife
      var g = getComputedStyle(el).backgroundColor === acc; if (g !== el.classList.contains('dbz-g')) el.classList.toggle('dbz-g', g);
      // Knöpfe «Telechargiar …» bekommen einheitlich ein ↓
      var dl = /^Telechargiar\b/.test((el.textContent || '').trim()); if (dl !== el.classList.contains('dbz-dl')) el.classList.toggle('dbz-dl', dl);
    });
  }
  window.dbzGrad = function () { if (!painting) painting = requestAnimationFrame(grad); };
  var startGrad = function () { grad(); new MutationObserver(function (ms) { for (var i = 0; i < ms.length; i++) if (ms[i].type === 'childList' || ms[i].attributeName !== 'style') { dbzGrad(); return; } })
    .observe(d.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'disabled', 'aria-pressed', 'aria-selected'] }); };
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', startGrad); else startGrad();
  window.addEventListener('dbz-theme', function () { dbzGrad(); });

  // ---- Farbstärke: Variablen der Seite lesen, Sättigung halbieren, als Überschreibung an <html> setzen ----
  var TV = ['--hi', '--accent', '--acc', '--accent-dark', '--acc2', '--link', '--lab', '--ok', '--warn', '--err', '--bad'], tprobe;
  function parseCol(c) {
    var m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(c); if (m) return [+m[1], +m[2], +m[3]];
    m = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(c); return m ? [m[1] * 255, m[2] * 255, m[3] * 255] : null;
  }
  function soften(c) {
    var R = c[0] / 255, G = c[1] / 255, B = c[2] / 255, mx = Math.max(R, G, B), mn = Math.min(R, G, B), l = (mx + mn) / 2, h = 0, sat = 0;
    if (mx !== mn) {
      var dd = mx - mn; sat = l > .5 ? dd / (2 - mx - mn) : dd / (mx + mn);
      h = mx === R ? (G - B) / dd + (G < B ? 6 : 0) : mx === G ? (B - R) / dd + 2 : (R - G) / dd + 4; h /= 6;
    }
    sat *= 2 / 3; // ein Drittel des Unterschieds (Original − halbe Sättigung) kommt zur halben Sättigung zurück
    var q = l < .5 ? l * (1 + sat) : l + sat - l * sat, p = 2 * l - q;
    var f = function (t) { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < .5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
    var hex = function (v) { return ('0' + Math.round(v * 255).toString(16)).slice(-2); };
    return sat === 0 && mx === mn ? '#' + hex(l) + hex(l) + hex(l) : '#' + hex(f(h + 1 / 3)) + hex(f(h)) + hex(f(h - 1 / 3));
  }
  function applyTone() {
    TV.forEach(function (v) { r.style.removeProperty(v); }); // zuerst zurücksetzen, damit die ursprünglichen Seitenwerte gelesen werden
    if (r.dataset.tone === 'soft' && d.body) {
      if (!tprobe) { tprobe = d.createElement('i'); tprobe.setAttribute('aria-hidden', 'true'); tprobe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden'; d.body.appendChild(tprobe); }
      var cs = getComputedStyle(r);
      TV.forEach(function (v) {
        var raw = cs.getPropertyValue(v).trim(); if (!raw) return;
        tprobe.style.color = ''; tprobe.style.color = raw;
        var c = parseCol(getComputedStyle(tprobe).color); if (c) r.style.setProperty(v, soften(c));
      });
    }
    if (window.dbzGrad) dbzGrad();
    window.dispatchEvent(new CustomEvent('dbz-tone', { detail: r.dataset.tone === 'soft' ? 'soft' : 'normal' }));
  }
  window.dbzTone = function () { return r.dataset.tone === 'soft' ? 'soft' : 'normal'; };
  window.addEventListener('dbz-theme', function () { if (r.dataset.tone === 'soft') applyTone(); });

  var SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  var btn;
  function paint() {
    var light = r.dataset.theme === 'light';
    // Beschriftung nennt die Darstellung, zu der ein Klick wechselt
    var label = light ? 'Empernaivel' : 'Tschorventar';
    if (btn) { btn.innerHTML = light ? MOON : SUN; btn.title = label; btn.setAttribute('aria-label', label); }
    var m = d.querySelector('meta[name="theme-color"]'); if (m) m.content = light ? '#f4f4f7' : '#121214';
    window.dispatchEvent(new CustomEvent('dbz-theme', { detail: r.dataset.theme }));
  }
  var tbtn, DROP = 'M12 3.5C12 3.5 5.5 10 5.5 14.5a6.5 6.5 0 0 0 13 0C18.5 10 12 3.5 12 3.5z', HALF = 'M12 3.5C12 3.5 5.5 10 5.5 14.5a6.5 6.5 0 0 0 6.5 6.5z';
  function paintTone() {
    var soft = r.dataset.tone === 'soft', label = soft ? 'Colurs normalas' : 'Colurs main intensivas';
    if (!tbtn) return;
    tbtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + DROP + '"/>' + (soft ? '<path d="' + HALF + '" fill="currentColor"/>' : '') + '</svg>';
    tbtn.title = label; tbtn.setAttribute('aria-label', label); tbtn.setAttribute('aria-pressed', soft ? 'true' : 'false');
  }
  // Zahnrad: zeigt nach einem Klick Hell/Dunkel und den Tropfen (Zellteilung nach unten); schliesst nach 6 s ohne Bedienung oder per Klick aufs Zahnrad
  // Hintergrund-Shader (nur Seiten mit data-shader-set): schaltet durch die Auswahl und «aus»
  var bbtn, sbtns = [], lines = [], bgOpen = false, BGC = { soA: '#ff4d64', soT: '#22b8aa', labA: '#ff9a3c', soK: '#8660ee', soS: '#58c4e8', soW: '#e8a62c', soN: '#2fd08a', soH: '#c99a5b', soR: '#ff3d8a', soU: '#e0603c', soG: '#f0861c', soV: '#3a6cff', soF: '#e8566a', soL: '#f2c56a', gen: '#8d7bd8', soM: '#ff4d64' }, BGN = { gen: 'Fund or d’ina cifra', soA: 'Rrrred', soT: 'Petrol ed aur', labA: 'Glut', soK: 'Tinte', soS: 'Blubbers', soW: 'Glischs da Nadal', soU: 'Mar profunda', soN: 'Glisch dal nord', soH: 'Curvas d’autezza', soR: 'Orizont retro', soG: 'Strivlas dals 70', soV: 'Videocassetta', soF: 'Collascha da colurs', soL: 'Glisch', soM: 'Marmor ruber' };
  window.dbzBgNames = BGN; // für die Ansichtsseite /background
  var DICE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M8.5 8.5h.01M12 12h.01M15.5 15.5h.01" stroke-width="3"/></svg>';
  var STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4z"/></svg>', CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  // Shader-Knopf: Stern = Fund aus (Klick fächert die Auswahl 1, 2, … im Halbkreis nach links auf), ✕ = Fund an (Klick schaltet aus)
  function paintBg() {
    if (!bbtn || !window.dbzShader) return;
    var c = window.dbzShader.current(), on = c !== 'off', label = on ? 'Fund deactivar (' + (BGN[c] || c) + ')' : 'Fund (shader) tscherner';
    bbtn.innerHTML = on ? CROSS : STAR;
    bbtn.title = label; bbtn.setAttribute('aria-label', label); bbtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on) bbtn.style.setProperty('--c', BGC[c] || '#ff4d64'); else bbtn.style.removeProperty('--c');
    var set = window.dbzShader.choices();
    sbtns.forEach(function (b, i) {
      if (b.rnd) { var ro = window.dbzShader.random(), rt = ro ? 'Fund casual activ – cliccar per deactivar' : 'Fund casual: auter fund a mintga visita'; b.title = rt; b.setAttribute('aria-label', rt); b.setAttribute('aria-pressed', ro ? 'true' : 'false'); b.style.setProperty('--c', '#7a7a84'); if (lines[i]) lines[i].classList.toggle('on', ro); return; }
      if (b.fav) {
        var fn = window.dbzShader.activeFav(), fc = window.dbzShader.favs().length, fo = c === 'gen' && window.dbzShader.seed() === fn && !!fn, ft = !fc ? 'Fund d’ina cifra: avrir /random' : (fo ? 'Fund favurit ' + fn + (fc > 1 ? ' – cliccar per il proxim' : '') : 'Fund favurit') + ' · clic dretg: /random';
        b.title = ft; b.setAttribute('aria-label', ft); b.setAttribute('aria-pressed', fo ? 'true' : 'false'); b.style.setProperty('--c', BGC.gen); if (lines[i]) { lines[i].style.setProperty('--c', BGC.gen); lines[i].classList.toggle('on', fo); } return;
      }
      var k = set[i], t = 'Fund ' + (k === 'soW' ? '★' : i + 1) + ': ' + (BGN[k] || k);
      b.title = t; b.setAttribute('aria-label', t); b.setAttribute('aria-pressed', k === c ? 'true' : 'false');
      b.style.setProperty('--c', BGC[k] || '#ff4d64'); if (lines[i]) { lines[i].style.setProperty('--c', BGC[k] || '#ff4d64'); lines[i].classList.toggle('on', k === c); }
    });
  }
  function openBg() {
    if (bgOpen || !bbtn) return; bgOpen = true; bbtn.setAttribute('aria-expanded', 'true');
    sbtns.concat(lines).forEach(function (b) { b.hidden = false; b.classList.remove('closing'); b.classList.add('opening'); });
    setTimeout(function () { sbtns.concat(lines).forEach(function (b) { b.classList.remove('opening'); }); }, 700);
  }
  function closeBg(now) {
    if (!bgOpen || !bbtn) return; bgOpen = false; bbtn.setAttribute('aria-expanded', 'false');
    if (now) { sbtns.concat(lines).forEach(function (b) { b.hidden = true; b.classList.remove('opening', 'closing'); }); return; }
    sbtns.concat(lines).forEach(function (b) { b.classList.remove('opening'); b.classList.add('closing'); });
    setTimeout(function () { if (!bgOpen) sbtns.concat(lines).forEach(function (b) { b.hidden = true; b.classList.remove('closing'); }); }, 420);
  }
  var extraBtns = []; window.dbzMenuAdd = function (el) { extraBtns.push(el); };
  function btns() { return [btn, tbtn, fbtn, bbtn].concat(extraBtns).filter(Boolean); }
  function bgInit() { if (bbtn && window.dbzShader && window.dbzShader.current() !== 'off') openBg(); }
  var gbtn, tTimer = 0, tOpen = false, GEAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
  function paintGear() { if (gbtn) { gbtn.setAttribute('aria-expanded', tOpen ? 'true' : 'false'); gbtn.title = 'Parameters'; gbtn.setAttribute('aria-label', 'Parameters'); } }
  function openMenu() {
    if (!gbtn) return; clearTimeout(tTimer);
    if (!tOpen) {
      tOpen = true; paintGear();
      btns().forEach(function (b) { b.hidden = false; b.classList.remove('closing'); b.classList.add('opening'); });
      gbtn.classList.remove('dividing-rev'); gbtn.classList.add('dividing'); setTimeout(bgInit, 450);
      setTimeout(function () { gbtn.classList.remove('dividing'); btns().forEach(function (b) { b.classList.remove('opening'); }); }, 620);
    }
    tTimer = setTimeout(autoClose, 6000);
  }
  function closeMenu() {
    clearTimeout(tTimer); if (!gbtn || !tOpen) return; tOpen = false; paintGear(); closeBg(true); setFPanel(false);
    btns().forEach(function (b) { b.classList.remove('opening'); b.classList.add('closing'); });
    gbtn.classList.remove('dividing'); gbtn.classList.add('dividing-rev');
    setTimeout(function () { gbtn.classList.remove('dividing-rev'); if (!tOpen) btns().forEach(function (b) { b.hidden = true; b.classList.remove('closing'); }); }, 520);
  }
  // Bedienung eines der Knöpfe verlängert die Anzeige um weitere 6 s
  function keepMenu() { if (tOpen) { clearTimeout(tTimer); tTimer = setTimeout(autoClose, 6000); } }
  function setTone(on, store) {
    if (on) r.dataset.tone = 'soft'; else delete r.dataset.tone;
    if (store) { try { if (on) localStorage.setItem('dbz-tone', 'soft'); else localStorage.removeItem('dbz-tone'); } catch (e) {} }
    applyTone(); paintTone();
  }
  function set(t, store) {
    r.dataset.theme = t;
    if (store) { try { localStorage.setItem('dbz-theme', t); } catch (e) {} }
    paint();
  }
  // Hintergrund-Auswahl auf allen Seiten (Seiten mit eigenem Shader, data-shader, bleiben wie sie sind); shader.js wird bei Bedarf nachgeladen
  // Weihnachtszeit für den Hintergrund «Glischs da Nadal»: 24.–26. Dezember (Gerätedatum); ?xmas zeigt ihn zur Vorschau
  window.dbzXmas = function () { var t = new Date(); return /[?&]xmas(=|&|$)/.test(location.search) || (t.getMonth() === 11 && t.getDate() >= 24 && t.getDate() <= 26); };
  // Hintergründe ohne eigenen Nummernknopf: kommen nur über «Fund casual» (?) ins Spiel. Wer den Zufall dort ausschaltet, behält den gezeigten.
  window.dbzRndOnly = ['labA', 'soU', 'soN', 'soH', 'soR', 'soG', 'soV', 'soF'];
  window.dbzBg = function () {
    var b = d.body; if (!b || b.hasAttribute('data-shader')) return '';
    var set = (b.getAttribute('data-shader-set') || 'soA,soT,soK,soS').split(','), v = '', x = ''; try { v = localStorage.getItem('dbz-bg') || ''; x = localStorage.getItem('dbz-xmas') || ''; } catch (e) {}
    if (window.dbzXmas()) { set.push('soW'); if (v !== 'rnd' && x !== 'done') return 'soW'; }
    set = set.concat(window.dbzRndOnly);
    var g = /^gen:(\d+)$/.exec(v); if (g) { try { if (JSON.parse(localStorage.getItem('dbz-rnd-favs') || '[]').indexOf(g[1]) >= 0) return 'gen'; } catch (e) {} }
    return v === 'off' || set.indexOf(v) >= 0 ? v : (b.getAttribute('data-shader-default') || 'off');
  };
  // Schrift und Darstellungsgrösse: pro Browser in localStorage (dbz-font, dbz-fsize, dbz-fown); ohne Wahl ändert sich nichts. Nicht in /social/ (Exporte) und bei ?embed
  var FF = { sys: 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif', arial: 'Arial,Helvetica,sans-serif', verdana: 'Verdana,Geneva,sans-serif', trebuchet: '"Trebuchet MS",Helvetica,sans-serif' };
  var FM = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace'; // Code-Felder bleiben immer Monospace
  var fbtn, fpn, fOpen = false;
  function fget(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function fput(k, v) { try { if (v === '' || v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function applyFont() {
    var st = d.getElementById('dbz-font-css'), css = '';
    if (!/[?&]embed(=|&|$)/.test(location.search) && !/^\/(de\/)?social\//.test(location.pathname)) {
      var f = fget('dbz-font'), z = parseInt(fget('dbz-fsize'), 10), own = fget('dbz-fown');
      var fam = f === 'own' ? (own ? '"DbzEigen",' + FF.sys : '') : (f !== 'sys' ? FF[f] || '' : '');
      if (f === 'own' && own) css += '@font-face{font-family:"DbzEigen";src:url(' + own + ')}';
      if (fam) css += 'html body,html :is(button,input,select,textarea):not(.themebtn){font-family:' + fam + '!important}html :is(code,pre,kbd,samp,.url-display){font-family:' + FM + '!important}';
      if (z >= 80 && z <= 150 && z !== 100) css += 'html{font-size:' + z + '%}';
    }
    if (!css) { if (st) st.remove(); return; }
    if (!st) { st = d.createElement('style'); st.id = 'dbz-font-css'; (d.head || d.documentElement).appendChild(st); }
    st.textContent = css;
  }
  applyFont();
  function setFPanel(on) {
    if (!fpn) return; fOpen = on; fpn.hidden = !on; fbtn.setAttribute('aria-expanded', on ? 'true' : 'false');
  }
  function autoClose() { if (fOpen) { tTimer = setTimeout(autoClose, 6000); return; } closeMenu(); }
  function mount() {
    if (!/[?&]embed(=|&|$)/.test(location.search) && !d.body.hasAttribute('data-shader') && !d.body.hasAttribute('data-shader-set')) d.body.setAttribute('data-shader-set', 'soA,soT,soK,soS');
    if (window.dbzShader && window.dbzShader.init && d.body.hasAttribute('data-shader-set')) window.dbzShader.init();
    if (!/[?&]embed(=|&|$)/.test(location.search) && !window.dbz8bit) { var eg = d.createElement('script'); eg.src = '/eggs.js'; d.head.appendChild(eg); } // Easter Eggs
    if (d.body.hasAttribute('data-shader-set') && !window.dbzShader && !d.querySelector('script[src*="shader.js"]')) { var ss = d.createElement('script'); ss.src = '/shader.js'; d.head.appendChild(ss); }
    gbtn = d.createElement('button'); gbtn.type = 'button'; gbtn.className = 'themebtn gearbtn'; gbtn.innerHTML = GEAR;
    gbtn.addEventListener('click', function () { if (tOpen) closeMenu(); else openMenu(); });
    d.body.appendChild(gbtn);
    btn = d.createElement('button'); btn.type = 'button'; btn.className = 'themebtn optbtn'; btn.hidden = true;
    btn.addEventListener('click', function () { set(r.dataset.theme === 'light' ? 'dark' : 'light', true); keepMenu(); });
    d.body.appendChild(btn); paint();
    tbtn = d.createElement('button'); tbtn.type = 'button'; tbtn.className = 'themebtn tonebtn'; tbtn.hidden = true;
    tbtn.addEventListener('click', function () { setTone(r.dataset.tone !== 'soft', true); keepMenu(); });
    d.body.appendChild(tbtn); paintTone(); paintGear(); applyTone();
    fbtn = d.createElement('button'); fbtn.type = 'button'; fbtn.className = 'themebtn fontbtn'; fbtn.hidden = true; fbtn.textContent = 'Aa';
    fbtn.title = 'Scrittira e grondezza'; fbtn.setAttribute('aria-label', 'Scrittira e grondezza'); fbtn.setAttribute('aria-expanded', 'false');
    fbtn.addEventListener('click', function () { setFPanel(!fOpen); keepMenu(); });
    d.body.appendChild(fbtn);
    fpn = d.createElement('div'); fpn.className = 'fontpn'; fpn.hidden = true;
    fpn.innerHTML = '<b>Scrittira</b><div class="fo"><button type="button" data-f="sys">Sistem</button><button type="button" data-f="arial">Arial</button><button type="button" data-f="verdana">Verdana</button><button type="button" data-f="trebuchet">Trebuchet MS</button><button type="button" data-f="own">Atgna scrittira…</button></div>' +
      '<input type="file" accept=".ttf,.otf,.woff,.woff2" hidden><b>Grondezza</b><div class="fz"><input type="range" min="80" max="150" step="5" aria-label="Grondezza"><output></output></div>' +
      '<div class="ff"><span class="fn">Memorisà en quest browser</span><button type="button" class="fr">Standard</button></div>';
    d.body.appendChild(fpn);
    var fin = fpn.querySelector('input[type=file]'), frg = fpn.querySelector('input[type=range]'), fout = fpn.querySelector('output'), fnote = fpn.querySelector('.fn');
    function fpaint() {
      var f = fget('dbz-font') || 'sys', z = parseInt(fget('dbz-fsize'), 10) || 100;
      [].forEach.call(fpn.querySelectorAll('[data-f]'), function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-f') === f ? 'true' : 'false'); });
      frg.value = z; fout.textContent = z + '%';
    }
    fpn.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button') : null; if (!b) return;
      if (b.classList.contains('fr')) { fput('dbz-font', ''); fput('dbz-fsize', ''); fput('dbz-fown', ''); fnote.textContent = 'Memorisà en quest browser'; }
      else {
        var k = b.getAttribute('data-f');
        if (k === 'own' && !(fget('dbz-fown') && fget('dbz-font') !== 'own')) { fin.click(); return; }
        fput('dbz-font', k === 'sys' ? '' : k);
      }
      applyFont(); fpaint();
    });
    frg.addEventListener('input', function () { fput('dbz-fsize', frg.value === '100' ? '' : frg.value); fout.textContent = frg.value + '%'; applyFont(); });
    fin.addEventListener('change', function () {
      var fl = fin.files && fin.files[0]; fin.value = ''; if (!fl) return;
      if (fl.size > 2000000) { fnote.textContent = 'Il file è memia grond (max. 2 MB)'; return; }
      var rd = new FileReader();
      rd.onload = function () {
        if (!fput('dbz-fown', String(rd.result))) { fnote.textContent = 'Memorisar betg pussaivel'; return; }
        fput('dbz-font', 'own'); fnote.textContent = 'Il file resta sin quest apparat'; applyFont(); fpaint();
      };
      rd.onerror = function () { fnote.textContent = 'Il file n’è betg legibel'; };
      rd.readAsDataURL(fl);
    });
    fpaint();
    if (d.body.hasAttribute('data-shader-set')) {
      bbtn = d.createElement('button'); bbtn.type = 'button'; bbtn.className = 'themebtn bgbtn'; bbtn.hidden = true;
      bbtn.addEventListener('click', function () {
        if (!window.dbzShader) return;
        if (window.dbzShader.current() !== 'off') { window.dbzShader.pick('off'); closeBg(); } else if (bgOpen) closeBg(); else openBg();
        keepMenu();
      });
      d.body.appendChild(bbtn);
      var set0 = d.body.getAttribute('data-shader-set').split(',').concat(window.dbzXmas() ? ['soW'] : []), nSet = set0.length;
      var nFav = nSet, nAll = nSet + 2; // Würfel = gemerkte Zahl aus /random (rechte oder mittlere Maustaste: Seite /random), letzter Knopf = Zufall (kein eigener Shader)
      for (var i = 0; i < nAll; i++) (function (i) {
        var rnd = i === nAll - 1, fav = i === nFav;
        var sb = d.createElement('button'); sb.type = 'button'; sb.className = 'themebtn subbtn' + (rnd ? ' rnd' : ''); sb.hidden = true; sb.textContent = rnd ? '?' : set0[i] === 'soW' ? '★' : i + 1; sb.rnd = rnd; sb.fav = fav; if (fav) sb.innerHTML = DICE;
        // Halbkreis nach links um den Shader-Knopf: 1 oben, letzte Nummer unten (bei drei und vier Nummern von Hand gesetzte Lage)
        var P3 = [[-41, -26], [-54, 10], [-33, 43]], P4 = [[-40, -29], [-56, 4], [-47, 39], [-22, 62]], P5 = P4.concat([[8, 70]]), P6 = [[-38, -34], [-57, -4], [-60, 31], [-47, 64], [-25, 89], [8, 99]], P7 = [[-40, -36], [-62, -8], [-72, 26], [-70, 61], [-55, 93], [-29, 116], [5, 128]], P8 = [[-40, -36], [-66, -12], [-80, 20], [-84, 55], [-76, 89], [-58, 119], [-31, 141], [3, 152]], fx, fy;
        if (nAll === 3) { fx = P3[i][0]; fy = P3[i][1]; } else if (nAll === 4) { fx = P4[i][0]; fy = P4[i][1]; } else if (nAll === 5) { fx = P5[i][0]; fy = P5[i][1]; } else if (nAll === 6) { fx = P6[i][0]; fy = P6[i][1]; } else if (nAll === 7) { fx = P7[i][0]; fy = P7[i][1]; } else if (nAll === 8) { fx = P8[i][0]; fy = P8[i][1]; } else { var an = nAll === 1 ? 0 : (-40 + 80 * i / (nAll - 1)) * Math.PI / 180; fx = -50 * Math.cos(an); fy = 50 * Math.sin(an) + 8; }
        var R = Math.hypot(fx, fy), ang = Math.atan2(fy, -fx);
        sb.style.setProperty('--fx', fx.toFixed(1) + 'px'); sb.style.setProperty('--fy', fy.toFixed(1) + 'px'); sb.style.setProperty('--i', i);
        sb.addEventListener('click', function () {
          if (!window.dbzShader) return;
          if (rnd) window.dbzShader.setRandom(!window.dbzShader.random());
          else if (fav) { var fl = window.dbzShader.favs(), at = fl.indexOf(window.dbzShader.activeFav()); if (!fl.length) { location.href = '/random'; return; } window.dbzShader.useFav(at >= 0 && window.dbzShader.seed() ? fl[(at + 1) % fl.length] : ''); } // erneuter Klick: nächste gemerkte Zahl; noch keine gemerkt: zu /random
          else window.dbzShader.pick(set0[i]);
          keepMenu();
        });
        if (fav) {
          sb.addEventListener('contextmenu', function (e) { e.preventDefault(); location.href = '/random'; });
          sb.addEventListener('mousedown', function (e) { if (e.button === 1) e.preventDefault(); }); // kein Auto-Scrollen beim Drücken des Scrollrads
          sb.addEventListener('auxclick', function (e) { if (e.button === 1) { e.preventDefault(); window.open('/random', '_blank', 'noopener'); } });
        }
        var ln = d.createElement('span'); ln.className = 'fanline' + (rnd ? ' rnd' : ''); ln.hidden = true; ln.setAttribute('aria-hidden', 'true');
        ln.style.setProperty('--r', R + 'px'); ln.style.setProperty('--a', (-ang).toFixed(4) + 'rad'); ln.style.setProperty('--i', i);
        d.body.appendChild(ln); lines.push(ln);
        sb.addEventListener('mouseenter', function () { ln.classList.add('hov'); }); sb.addEventListener('mouseleave', function () { ln.classList.remove('hov'); });
        sb.addEventListener('focus', function () { ln.classList.add('hov'); }); sb.addEventListener('blur', function () { ln.classList.remove('hov'); });
        d.body.appendChild(sb); sbtns.push(sb);
      })(i);
      paintBg();
      window.addEventListener('dbz-bg', paintBg); window.addEventListener('load', paintBg);
    }
    d.addEventListener('keydown', function (e) { if (e.key === 'Escape' && tOpen) { closeMenu(); gbtn.focus(); } });
    addEventListener('load', function () { if (r.dataset.tone === 'soft') applyTone(); });
  }
  if (d.body) mount(); else d.addEventListener('DOMContentLoaded', mount);
  // Pfeiltasten in Tab-Leisten und Auswahlgruppen (role=tablist / radiogroup): links/rechts wechselt und wählt, Pos1/Ende springen
  d.addEventListener('keydown', function (e) {
    var k = e.key; if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].indexOf(k) < 0) return;
    var t = e.target; if (!t || !t.closest) return;
    var grp = t.closest('[role="tablist"],[role="radiogroup"]'); if (!grp) return;
    var items = [].slice.call(grp.querySelectorAll('button,[role="tab"],[role="radio"]')).filter(function (x) { return !x.disabled && x.offsetParent !== null; });
    var i = items.indexOf(t); if (i < 0) return;
    var n = k === 'Home' ? 0 : k === 'End' ? items.length - 1 : (i + (k === 'ArrowLeft' || k === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    e.preventDefault(); items[n].focus(); items[n].click();
  });
  // Installierbar + offline: Service Worker (sw.js) anmelden
  if ('serviceWorker' in navigator && location.protocol === 'https:') addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });
  var onChange = function (e) { if (!saved()) set(e.matches ? 'light' : 'dark', false); };
  if (mq.addEventListener) mq.addEventListener('change', onChange); else if (mq.addListener) mq.addListener(onChange);
})();

// Kurze Hilfe pro Tool: «?» neben dem Titel, Text klappt darunter auf. Texte hier zentral pflegen (Rumantsch Grischun).
// Schlüssel = Pfad der Seite; Aliase zeigen auf denselben Text. Seiten mit eigener Hilfe (#help) bleiben unverändert.
(function () {
  var HELP = {
    '/rtr-picture': ['Sin rtr.ch: clic dretg sin il maletg → «Copiar l’adressa dal maletg», u simplamain copiar il link da l’artitgel.', 'Integrar il link qua – il tool tschertga sez la versiun la pli gronda e la mussa en la prevista.', 'Tip: En il tab «Plirs maletgs» pos ti integrar in link d’artitgel u plirs links ina giada e chargiar giu tut ils maletgs.'],
    '/visual': ['Tscherner il visual: Magazin u Il di.', 'Trair la foto en la surfatscha, integrar cun Ctrl/Cmd+V u inditgar in link da maletg RTR.', 'Spustar e zoomar la foto, lura «Telechargiar il maletg». Tip: La foto emplenescha adina l’entira surfatscha.'],
    '/social/profil': ['Metter il maletg directamain en la surfatscha (trair, zoomar), endatar il citat, il num ed il text.', 'Exportar omaduas paginas sco PNG (1080 × 1350).'],
    '/social/newsdaldi': ['Metter il maletg directamain en la surfatscha (trair, zoomar), endatar ils texts e tscherner la colur.', 'Exportar sco PNG (1080 × 1350).'],
    '/social/mument': ['Trair la foto en la surfatscha, tscherner il visual e fixar il retagl.', 'Exportar sco PNG (1080 × 1350).'],
    '/maletgs': ['«Clerezza + colurs» curregia clerezza e colurs, «Rotar + drizzar» drizza l’orizont e la perspectiva.', '«Collascha» unescha 2 u 3 maletgs en 16:9 u 1:1, «Layers» metta overlays e logos sur il maletg.', '«Far 16:9» fa 16:9 or d’in maletg senza tagliar: il funs vegn schlargià automaticamain u cun ina colur tschernida.', 'Tip: Ils maletgs chargiads restan en il «Parcadi» e stattan a disposiziun en tut ils tabs.'],
    '/Resizer2000': ['Trair in u plirs maletgs en la surfatscha u cliccar per tscherner.', 'Tscherner format e qualitad – ils maletgs vegnan reducids sin 2000 px a la vart lunga e telechargiads.', 'Tip: Maletgs che èn gia pli pitschens na vegnan betg engrondids.'],
    '/Plan': ['Chargiar il plan da lavur actual (PDF) – dal computer u cun il bookmarklet directamain da SharePoint.', 'Tscherner la redacziun e la perioda; opziunalmain marcar ina persuna per vesair ses servetschs.', 'Il plan na vegn betg memorisà – chargiar mintga giada la versiun actuala.'],
    '/artitgel': ['Integrar in link dal CMS, in link URN u l’URL d’in artitgel publitgà.', 'Il tool mussa ils auters links – era per artitgels che n’èn anc betg publitgads.', 'Tip: Uschia pos ti trametter links che funcziunan per il newsletter u social media gia avant la publicaziun.'],
    '/audio-recorder': ['Tscherner la funtauna: in tab dal browser, il tun dal sistem u in apparat audio, lura «Colliar la funtauna».', 'Mono u stereo tscherner e cumenzar la registraziun – ella vegn arcunada sco WAV (48 kHz, 16 bit).', 'Tip: Tar in tab dal browser en il dialog activar «Tab-Audio teilen» e betg serrar il tab durant la registraziun.'],
    '/social/verticals': ['Trair in u plirs videos en la surfatscha u cliccar per tscherner, lura tscherner la variante d’export.', 'Ils «Parameters» (qualitad, audio, maletgs/s) èn serrads, ma pon vegnir avrids. Preset «Videos verticals»: H.264, max. 25 maletgs/s, AAC stereo.', '«Convertar tut» e lura «Telechargiar» – tut vegn elavurà en il browser, ils videos na vegnan betg chargiads online.', 'Tip: Duvrar Chrome u Edge.'],
    '/srt2ttml': ['Trair in file SRT en la surfatscha u cliccar per tscherner.', 'Il tool convertescha il file en TTML tenor il model da RTR (sco en Subtitle Edit) e ta dat el per telechargiar.'],
    '/UTstudio': ['«Spustar temps» sposta tut ils suttitels per in temp fix (uras, minutas, secundas u maletgs).', '«Cumparegliar» mussa differenzas tranter dus files (A e B): temps, suttitels che mancan.', '«RM → DE»: «Copiar & avrir ALAS», translatar, copiar il resultat e «Integrar dal clipboard» – il tool reparta il text automaticamain sin ils timecodes.', '«Sincronisar»: cun «⧉ Atgna fanestra» va il video en ina fanestra separada – la glista da text survegn tut la ladezza. Esc = play/pausa, era durant scriver.'],
    '/data': ['Integrar il link d’ina grafica Datawrapper u d’in artitgel RTR cun grafica.', 'Tscherner format, resoluziun e tge che duai esser visibel (titel, descripziun, byline, funtauna).', 'Lura telechargiar sco PNG – per Magazin e Il di è 16:9 il format adattà.'],
    '/votgr': ['Tscherner la votaziun – las chartas da las vischnancas vegnan chargiadas directamain da VeWork (vework-public.gr.ch).', 'Telechargiar sco PNG en 4K (16:9). Era per votaziuns futuras, senza tschertgar links.']
  };
  var ALIAS = { '/mument': '/social/mument', '/layers': '/maletgs', '/collascha': '/maletgs', '/colurs': '/maletgs', '/rotar': '/maletgs', '/spustar': '/UTstudio', '/cumparegliar': '/UTstudio', '/subs': '/UTstudio', '/studio': '/UTstudio' };
  function mount() {
    var d = document, k = location.pathname.replace(/^\/de(?=\/|$)/, '').replace(/\.html$/, '').replace(/\/+$/, '') || '/';
    k = ALIAS[k] || k; var t = HELP[k], h1 = d.querySelector('h1');
    if (!t || !h1 || d.getElementById('help') || h1.querySelector('.dbz-help')) return;
    var b = d.createElement('button'); b.type = 'button'; b.className = 'dbz-help'; b.textContent = '?';
    b.setAttribute('aria-expanded', 'false'); b.title = 'Co funcziuna quai?'; b.setAttribute('aria-label', 'Co funcziuna quai?');
    var box = d.createElement('div'); box.className = 'dbz-helpbox'; box.hidden = true; box.id = 'dbz-helpbox'; b.setAttribute('aria-controls', box.id);
    box.innerHTML = '<ol>' + t.filter(function (x) { return x.indexOf('Tip:') !== 0 && x.charAt(0) !== '!'; }).map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ol>' +
      t.filter(function (x) { return x.indexOf('Tip:') === 0; }).map(function (x) { return '<p><b>Tip:</b>' + x.slice(4) + '</p>'; }).join('') +
      t.filter(function (x) { return x.charAt(0) === '!'; }).map(function (x) { return '<p class="dbz-hot">' + x.slice(1) + '</p>'; }).join('');
    // Tipps können auch am Ende eines Schritts stehen («… Tip: …»): abtrennen
    box.querySelectorAll('li').forEach(function (li) { var i = li.innerHTML.indexOf(' Tip: '); if (i > 0) { var p = d.createElement('p'); p.innerHTML = '<b>Tip:</b> ' + li.innerHTML.slice(i + 6); li.innerHTML = li.innerHTML.slice(0, i); box.appendChild(p); } });
    h1.appendChild(b);
    var after = h1.nextElementSibling && h1.nextElementSibling.tagName === 'P' ? h1.nextElementSibling : h1;
    after.insertAdjacentElement('afterend', box);
    b.addEventListener('click', function () { box.hidden = !box.hidden; b.setAttribute('aria-expanded', !box.hidden); });
  }
  var css = '.dbz-help{display:inline-grid;place-items:center;width:24px;height:24px;margin-left:10px;padding:0;border-radius:50%;border:1px solid var(--line,var(--border,#2f2f34));background:transparent!important;color:var(--muted,#9a9aa2);font:600 13px/1 system-ui,sans-serif;vertical-align:5px;cursor:pointer;-webkit-text-fill-color:currentColor}' +
    '.dbz-help:hover,.dbz-help[aria-expanded="true"]{color:var(--text,#ececef);border-color:var(--accent,#ff4d64)}' +
    '.dbz-helpbox{margin:4px 0 18px;padding:12px 16px;border:1px solid color-mix(in srgb,var(--accent,#ff4d64) 40%,transparent);border-radius:var(--r-m,12px);background:var(--glass,rgba(255,255,255,.045));-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);font-size:.88rem;line-height:1.5;color:var(--text,#ececef);max-width:640px}' +
    '.dbz-helpbox[hidden]{display:none}.dbz-helpbox ol{margin:0;padding-left:1.2em}.dbz-helpbox li{margin:2px 0}.dbz-helpbox p{margin:8px 0 0;color:var(--muted,#9a9aa2)}.dbz-helpbox b{color:var(--text,#ececef)}.dbz-helpbox p.dbz-hot{color:var(--accent,#ff4d64);font-weight:400;font-style:italic}';
  var st = document.createElement('style'); st.textContent = css; (document.head || document.documentElement).appendChild(st);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();

// Anonyme Zufalls-Kennung pro Browser (nur zum Zählen verschiedener Besucher; gilt für alle Seiten gemeinsam)
window.dbzCid = function () {
  var c = ''; try {
    c = localStorage.getItem('dbz-cid') || '';
    if (!/^[A-Za-z0-9-]{8,40}$/.test(c)) { c = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('dbz-cid', c); }
  } catch (e) { c = ''; }
  return c;
};

// Sprachwahl Rumantsch ⇄ Deutsch: runder Knopf in der oberen Reihe neben dem Zahnrad (klappt mit den übrigen Knöpfen aus),
// nur auf Seiten mit deutscher Fassung (/de/…). Die Liste muss mit i18n/pages.py übereinstimmen (build_de.py prüft das).
(function () {
  var DE_PAGES = ['index', 'info', 'versiuns', 'rtr-picture', 'visual', 'maletgs', 'Resizer2000', 'Plan', 'persunal', 'artitgel', 'artitgel-challenge', 'revistas', 'previstas', 'audio-recorder', 'srt2ttml', 'UTstudio', 'data', 'votaziuns', 'votgr', 'avis-votelec', 'segnapaginas', 'votEmbed'];
  var d = document, p = location.pathname, isDe = /^\/de(\/|$)/.test(p);
  var rest = p.replace(/^\/de(?=\/|$)/, '') || '/', page = rest.replace(/\.html$/, '').replace(/^\/+|\/+$/g, '') || 'index';
  if (DE_PAGES.indexOf(page) < 0) return;
  if (new URLSearchParams(location.search).has('embed') || window.top !== window) return; // eingebettete Ansichten ohne Knopf
  // Sprache merken: wer einmal «DE» gewählt hat (localStorage dbz-lang = de), wird auf den Originalseiten gleich auf /de/ weitergeleitet.
  // Gespeichert wird nur beim Klick auf den Sprachknopf, nie beim blossen Aufruf einer /de/-Seite.
  if (!isDe) { var pref = ''; try { pref = localStorage.getItem('dbz-lang') || ''; } catch (e) {}
    if (pref === 'de') { location.replace((page === 'index' ? '/de/' : '/de' + rest) + location.search + location.hash); return; } }
  function mount() {
    if (d.getElementById('dbz-lang') || !window.dbzMenuAdd) return;
    var a = d.createElement('a'); a.id = 'dbz-lang'; a.className = 'themebtn langbtn'; a.hidden = true; a.textContent = isDe ? 'RM' : 'DE'; a.translate = false;
    a.setAttribute('translate', 'no'); a.hreflang = isDe ? 'rm' : 'de';
    a.title = isDe ? 'Rumantsch Grischun' : 'Deutsch'; a.setAttribute('aria-label', a.title);
    a.href = isDe ? (rest === '/' ? '/' : rest) : (page === 'index' ? '/de/' : '/de' + rest);
    // Auf der Startseite sitzt der Statistik-Knopf (rechts 52 px) schon neben dem Zahnrad: Sprachknopf links davon
    var hasTop = !!d.getElementById('toplink');
    a.style.setProperty('--lr', hasTop ? '92px' : '52px'); a.style.setProperty('--dx', hasTop ? '80px' : '40px');
    // Ziel erst beim Klick berechnen (Suche und # bleiben erhalten)
    a.addEventListener('click', function () { a.href = a.getAttribute('href').split(/[?#]/)[0] + location.search + location.hash; try { localStorage.setItem('dbz-lang', isDe ? 'rm' : 'de'); } catch (e) {} });
    d.body.appendChild(a); window.dbzMenuAdd(a);
  }
  if (d.body) mount(); else d.addEventListener('DOMContentLoaded', mount);
})();
