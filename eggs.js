// Easter Eggs für tools.dombuzz.ch (von theme.js geladen). Keine Statistik, keine Töne.
// Geheimcode ↑↑↓↓←→←→ B A: zehn Sekunden lang alles in 8 Bit. Auf dem Handy: achtmal wischen, dann zweimal tippen.
(function () {
  var d = document, root = d.documentElement;
  var stay = false; // dauerhaft eingeschaltet (Schalter auf /background)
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

  var css = 'html.dbz-8bit *{font-family:ui-monospace,"Cascadia Mono",Menlo,Consolas,"Courier New",monospace!important;border-radius:0!important;letter-spacing:0!important}' +
    'html.dbz-8bit img,html.dbz-8bit canvas{image-rendering:pixelated}html.dbz-8bit h1{text-transform:uppercase;text-shadow:3px 3px 0 rgba(0,0,0,.45)}' +
    '.dbz-8bit-ov{position:fixed;inset:0;z-index:10001;pointer-events:none;background:repeating-linear-gradient(0deg,rgba(0,0,0,.17) 0 2px,transparent 2px 5px),repeating-linear-gradient(90deg,rgba(0,0,0,.09) 0 1px,transparent 1px 5px)}' +
    '.dbz-8bit-ov b{position:absolute;left:12px;top:12px;padding:6px 10px;background:#111;color:#5dfc7a;border:3px solid #5dfc7a;font:700 16px/1 ui-monospace,Menlo,Consolas,monospace}';
  function stop() {
    clearInterval(timer); root.classList.remove('dbz-8bit'); if (ov) { ov.remove(); ov = null; }
    if (window.dbzShader && window.dbzShader.pixel) window.dbzShader.pixel(false);
  }
  function run() { if (!stay) start(10); }
  function start(sec) {
    if (!d.getElementById('dbz-8bit-css')) { var s = d.createElement('style'); s.id = 'dbz-8bit-css'; s.textContent = css; d.head.appendChild(s); }
    stop(); left = sec; root.classList.add('dbz-8bit');
    ov = d.createElement('div'); ov.className = 'dbz-8bit-ov'; ov.setAttribute('aria-hidden', 'true'); ov.innerHTML = '<b></b>'; d.body.appendChild(ov);
    var b = ov.firstChild; b.textContent = sec ? '8-BIT ' + left : '8-BIT';
    if (window.dbzShader && window.dbzShader.pixel) window.dbzShader.pixel(true);
    if (sec) timer = setInterval(function () { left--; if (left <= 0) stop(); else b.textContent = '8-BIT ' + left; }, 1000);
  }
  window.dbz8bit = run;
  window.dbz8bitStay = function (on) { stay = !!on; if (stay) start(0); else stop(); return stay; };
})();
