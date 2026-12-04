// Easter Eggs für tools.dombuzz.ch (von theme.js geladen). Keine Statistik, keine Töne.
// Geheimcode ↑↑↓↓←→←→ B A: zehn Sekunden lang alles in 8 Bit. Auf dem Handy: achtmal wischen, dann zweimal tippen.
// Dauerhaft (ganze Website, in localStorage «dbz-8bit»): Häkchen auf /background oder ?8bit in der Adresse. Aus: ?8bit=0 oder das ✕ oben.
// Die Dauerfassung ist zurückhaltender, damit die Tools brauchbar bleiben: Vorschauen und Bilder werden nicht verpixelt.
(function () {
  var d = document, root = d.documentElement;
  var stay = false; // dauerhaft eingeschaltet
  var SEQ = ['up', 'up', 'down', 'down', 'left', 'right', 'left', 'right', 'b', 'a'], pos = 0, idle = 0, timer = 0, left = 0, ov = null;
  var KEYS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', b: 'b', B: 'b', a: 'a', A: 'a' };
  function tell() { window.dispatchEvent(new CustomEvent('dbz-code', { detail: pos })); }
  function step(k) {
    clearTimeout(idle);
    if (k === SEQ[pos]) pos++;
    else if (k === 'up') pos = pos === 2 ? 2 : 1; // ein zusätzliches ↑ wirft nicht ganz zurück
    else pos = 0;
    tell();
    if (pos === SEQ.length) { pos = 0; run(); setTimeout(tell, 600); return; }
    idle = setTimeout(function () { pos = 0; tell(); }, 6000);
  }
  function typing(t) { return t && t.closest && t.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])'); }
  d.addEventListener('keydown', function (e) { if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || typing(e.target)) return; var k = KEYS[e.key]; if (k) step(k); else if (e.key !== 'Shift') { pos = 0; tell(); } });
  var sx = 0, sy = 0, on = false;
  d.addEventListener('touchstart', function (e) { on = e.touches.length === 1 && !typing(e.target); if (on) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; } }, { passive: true });
  function end(e) {
    if (!on) return; on = false;
    var t = e.changedTouches[0], x = t.clientX - sx, y = t.clientY - sy, ax = Math.abs(x), ay = Math.abs(y);
    if (Math.max(ax, ay) > 40) step(ax > ay ? (x > 0 ? 'right' : 'left') : (y > 0 ? 'down' : 'up'));
    else if (Math.max(ax, ay) < 12 && pos >= 8 && e.type === 'touchend') step(SEQ[pos]); // Tippen steht für B und A
  }
  d.addEventListener('touchend', end, { passive: true });
  d.addEventListener('touchcancel', end, { passive: true }); // beim Scrollen bricht der Browser die Berührung ab

  var FONT = 'font-family:ui-monospace,"Cascadia Mono",Menlo,Consolas,"Courier New",monospace!important;letter-spacing:0!important';
  var S = 'html.dbz-8bit-stay ';
  var css = '@media screen{html.dbz-8bit:not(.dbz-8bit-stay) *{' + FONT + ';border-radius:0!important}' +
    'html.dbz-8bit:not(.dbz-8bit-stay) img,html.dbz-8bit:not(.dbz-8bit-stay) canvas{image-rendering:pixelated}' +
    // Dauerfassung: nur Oberfläche; Elemente mit eigener Schrift (Vorschauen) behalten sie
    ['body', 'h1', 'h2', 'h3', 'h4', 'button', 'input', 'select', 'textarea', 'label', 'summary', 'a'].map(function (t) { return S + t; }).join(',') + '{' + FONT + '}' +
    ['button', 'input:not([type=radio])', 'select', 'textarea', 'summary', 'details', 'section', 'nav', '.card', '.box', '.panel'].map(function (t) { return S + t; }).join(',') + '{border-radius:0!important}' +
    'html.dbz-8bit h1{text-transform:uppercase;text-shadow:3px 3px 0 rgba(0,0,0,.45)}}' +
    '.dbz-8bit-ov{position:fixed;inset:0;z-index:10001;pointer-events:none}' +
    '.dbz-8bit-ov i{position:absolute;inset:0;background:repeating-linear-gradient(0deg,rgba(0,0,0,.17) 0 2px,transparent 2px 5px),repeating-linear-gradient(90deg,rgba(0,0,0,.09) 0 1px,transparent 1px 5px)}' +
    S + '.dbz-8bit-ov i{opacity:.35}' +
    '.dbz-8bit-ov b{position:absolute;left:12px;top:12px;padding:6px 10px;background:#111;color:#5dfc7a;border:3px solid #5dfc7a;font:700 16px/1 ui-monospace,Menlo,Consolas,monospace}' +
    '.dbz-8bit-ov button{position:absolute;left:50%;top:4px;transform:translateX(-50%);pointer-events:auto;cursor:pointer;padding:3px 8px;background:#111;color:#5dfc7a;border:2px solid #5dfc7a;font:700 11px/1.2 ui-monospace,Menlo,Consolas,monospace!important;white-space:nowrap}' +
    '@media print{.dbz-8bit-ov{display:none}}';
  function pixel(on) { window.dbzPixel = on; if (window.dbzShader && window.dbzShader.pixel) window.dbzShader.pixel(on); } // dbzPixel: falls shader.js erst später kommt
  function stop() {
    clearInterval(timer); root.classList.remove('dbz-8bit', 'dbz-8bit-stay'); if (ov) { ov.remove(); ov = null; }
    pixel(false);
  }
  function run() { if (!stay) start(10); }
  function start(sec) {
    if (!d.getElementById('dbz-8bit-css')) { var s = d.createElement('style'); s.id = 'dbz-8bit-css'; s.textContent = css; d.head.appendChild(s); }
    stop(); left = sec; root.classList.add('dbz-8bit'); if (!sec) root.classList.add('dbz-8bit-stay');
    ov = d.createElement('div'); ov.className = 'dbz-8bit-ov'; ov.innerHTML = '<i aria-hidden="true"></i>';
    var b = d.createElement(sec ? 'b' : 'button'); ov.appendChild(b); d.body.appendChild(ov);
    if (sec) { b.textContent = '8-BIT ' + left; timer = setInterval(function () { left--; if (left <= 0) stop(); else b.textContent = '8-BIT ' + left; }, 1000); }
    else { b.type = 'button'; b.textContent = '8-BIT ✕'; b.title = 'Deactivar 8-Bit'; b.addEventListener('click', function () { setStay(false); }); }
    pixel(true);
  }
  function apply(on) {
    stay = on; if (on) start(0); else stop();
    window.dispatchEvent(new CustomEvent('dbz-8bit', { detail: on }));
  }
  function setStay(on) {
    try { if (on) localStorage.setItem('dbz-8bit', '1'); else localStorage.removeItem('dbz-8bit'); } catch (e) {}
    if (!on && /[?&]8bit(=|&|$)/.test(location.search)) { var q = location.search.slice(1).split('&').filter(function (p) { return !/^8bit(=|$)/.test(p); }).join('&'); history.replaceState(history.state, '', location.pathname + (q ? '?' + q : '') + location.hash); } // sonst schaltet Neuladen wieder ein
    apply(!!on); return !!on;
  }
  window.addEventListener('storage', function (e) { if (e.key === 'dbz-8bit' && (e.newValue === '1') !== stay) apply(e.newValue === '1'); }); // andere Tabs
  var m = /[?&]8bit(?:=([^&]*))?(?:&|$)/.exec(location.search), saved = false;
  try { saved = localStorage.getItem('dbz-8bit') === '1'; } catch (e) {}
  if (m) { if (/^(0|off)$/.test(m[1] || '')) setStay(false); else setStay(true); } else if (saved) apply(true);
  window.dbz8bit = run;
  window.dbz8bitStay = setStay;
  window.dbz8bitOn = function () { return stay; };
})();
