/* «Far 16:9»: Tab in /maletgs. Macht aus einem Bild 16:9, ohne zuzuschneiden (Randfarbe, Strecken oder Blur).
   Alles läuft im Browser. Schnittstelle: window.far169.handle(files) und .fromLayer(id, key, name, canvas). */
(() => {
const root = document.getElementById('farPane');
const style = document.createElement('style');
style.textContent = `#farPane .drop{margin-bottom:16px}
#farPane .f-stage{border-radius:10px;overflow:hidden;aspect-ratio:16/9;max-width:760px;margin:0 auto;background:repeating-conic-gradient(#8884 0 25%,transparent 0 50%) 0 0/20px 20px}
#farPane .f-stage canvas{display:block;width:100%;height:100%}
#farPane .f-stage.pick canvas{cursor:crosshair}
#farPane .f-status{font-size:.82rem;color:var(--muted);text-align:center;margin:8px 0 14px}
#farPane .f-warn{display:block;color:var(--err,#ff6b7d)}
#farPane .f-thumbs{display:flex;gap:8px;overflow-x:auto;padding:2px 2px 10px}
#farPane .f-thumbs button{flex:none;width:96px;height:54px;padding:0;border:2px solid var(--border);border-radius:8px;overflow:hidden;background:var(--mono)}
#farPane .f-thumbs button[aria-pressed=true]{border-color:var(--accent)}
#farPane .f-thumbs canvas{display:block;width:100%;height:100%}
#farPane .f-opts{display:flex;flex-wrap:wrap;gap:12px 20px;align-items:center}
#farPane input[type=color]{width:44px;height:34px;padding:2px;border:1px solid var(--border);border-radius:8px;background:var(--mono);cursor:pointer}
#farPane input[type=range]{width:180px;accent-color:var(--accent)}
#farPane .f-reset{padding:4px 10px;margin-left:-12px}
#farPane .f-reset:disabled{opacity:.35;cursor:default}
#farPane input[type=checkbox]{accent-color:var(--accent)}
`;
document.head.append(style);
root.innerHTML = `<div class="drop" id="fDrop" tabindex="0" role="button" aria-label="Tscherner maletgs">
  <strong>Trair qua ils maletgs</strong>
  <small>u cliccar per tscherner · era cun Ctrl/Cmd+V</small>
</div>
<input type="file" id="fFile" accept="image/*,.heic,.heif" multiple hidden>
<div id="fEditor" hidden>
  <div class="f-thumbs" id="fThumbs" hidden></div>
  <div class="f-stage" id="fStage"><canvas id="fView" width="1280" height="720"></canvas></div>
  <p class="f-status" aria-live="polite"><span id="fInfo"></span><span class="f-warn" id="fWarn" hidden>Il cuntegn tutga l'ur: controllar la transiziun.</span></p>
  <div class="f-opts">
    <div class="field">Funs
      <div class="sizeseg" role="group" aria-label="Funs" id="fMode">
        <button type="button" data-m="auto">Auto</button>
        <button type="button" data-m="color">Colur</button>
        <button type="button" data-m="stretch">Stender</button>
        <button type="button" data-m="blur">Blur</button>
      </div>
    </div>
    <div class="field">Colur dal funs
      <input type="color" id="fColor" value="#ffffff" aria-label="Colur dal funs">
      <div class="sizeseg" role="group" aria-label="Colur dal funs">
        <button type="button" id="fPick" aria-pressed="false">Pipetta</button>
        <button type="button" data-c="#ffffff">Alv</button>
        <button type="button" data-c="#000000">Nair</button>
        <button type="button" data-c="transparent">Transparent</button>
      </div>
    </div>
    <label class="field f-pos">Posiziun <input type="range" id="fPos" min="0" max="100" value="50"></label>
    <button type="button" class="ghost f-reset" id="fReset" title="Reposiziunar" aria-label="Reposiziunar">↺</button>
    <label class="field"><input type="checkbox" id="fFrame"> <span>Allontanar il rom satigl</span></label>
    <label class="field">Grondezza export
      <select id="fSize">
        <option value="1920">Full HD (1920 × 1080)</option>
        <option value="3840">4K (3840 × 2160)</option>
        <option value="0">Resoluziun originala</option>
      </select>
    </label>
    <label class="field">Format
      <select id="fType">
        <option value="image/png">PNG</option>
        <option value="image/jpeg">JPG</option>
      </select>
    </label>
  </div>
  <div class="actions">
    <button type="button" id="fOne">Telechargiar</button>
    <button type="button" class="ghost" id="fAll" hidden>Telechargiar tuts</button>
    <button type="button" class="ghost" id="fClear" data-dbz-hold>Svidar</button>
  </div>
</div>
`;
const $ = id => document.getElementById(id);
const drop = $('fDrop'), fileIn = $('fFile'), view = $('fView');
const items = [];
let cur = null, picking = false;

const canvasOf = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; return c; };

// ---------- Analyse ----------
const median = px => [0,1,2,3].map(k => px.map(p => p[k]).sort((a,b) => a-b)[px.length >> 1]);
const dist = (a, b) => Math.max(...[0,1,2,3].map(k => Math.abs(a[k] - b[k])));
// Pixelreihe im Abstand d von einer Seite (L, R, T, B)
function line(ctx, w, h, side, d){
  const vert = side === 'L' || side === 'R';
  const data = vert ? ctx.getImageData(side === 'L' ? d : w-1-d, 0, 1, h).data
                    : ctx.getImageData(0, side === 'T' ? d : h-1-d, w, 1).data;
  const px = []; for (let i = 0; i < data.length; i += 4) px.push([data[i], data[i+1], data[i+2], data[i+3]]);
  return px;
}
const share = (px, m, tol) => px.filter(p => dist(p, m) <= tol).length / px.length;

// Dünner Rahmen rundum (z. B. schwarze Linie um eine Karte): nur wenn mindestens drei Seiten einen haben
function findFrame(ctx, w, h){
  const max = Math.min(24, Math.floor(Math.min(w, h) / 20));
  const t = {};
  for (const s of 'LRTB') {
    t[s] = 0;
    if (max < 2) continue;
    const inner = line(ctx, w, h, s, max), ref = median(inner);
    if (share(inner, ref, 14) < .9) continue;
    let d = 0;
    while (d < max) { const px = line(ctx, w, h, s, d), m = median(px); if (dist(m, ref) > 24 && share(px, m, 40) > .9) d++; else break; }
    if (d > 0 && d < max) t[s] = d + 2; // + 2 px für die weiche Kante und JPEG-Saum
  }
  return Object.values(t).filter(Boolean).length >= 3 ? t : null;
}

// Wie sehen die zwei Ränder aus, an denen ergänzt wird?
function analyse(it){
  const c = content(it), ctx = c.getContext('2d', { willReadFrequently: true });
  const w = c.width, h = c.height, narrow = w / h < 16/9;
  const sides = (narrow ? ['L','R'] : ['T','B']).map(s => {
    const px = line(ctx, w, h, s, 0), m = median(px);
    let step = 0; // grösste Sprünge entlang der Kante (geglättet)
    const avg = []; for (let i = 0; i + 8 <= px.length; i += 8) avg.push(median(px.slice(i, i+8)));
    for (let i = 1; i < avg.length; i++) if (dist(avg[i], avg[i-1]) > 14) step++;
    // Farbe etwas weiter innen mitmessen (JPEG-Saum), fast Weiss bzw. fast Schwarz wird rein
    let color = median([2,4,6].flatMap(d => line(ctx, w, h, s, d)));
    if (dist(color, m) > 8) color = m;
    if (color.slice(0,3).every(v => v >= 250)) color = [255,255,255,color[3]];
    if (color.slice(0,3).every(v => v <= 5)) color = [0,0,0,color[3]];
    return { color, flat: share(px, m, 10), jumps: step / Math.max(1, avg.length) };
  });
  const flat = sides.every(s => s.flat > .96);
  it.sides = sides;
  it.auto = flat ? 'color' : sides.every(s => s.jumps < .02) ? 'stretch' : 'blur';
  it.touch = flat && sides.some(s => s.flat < .998);
}

// Bild ohne Rahmen
function content(it){
  const f = it.cut && it.found;
  if (!f) return it.src;
  if (!it.trimmed) {
    const w = it.src.width - f.L - f.R, h = it.src.height - f.T - f.B;
    it.trimmed = canvasOf(w, h);
    it.trimmed.getContext('2d').drawImage(it.src, f.L, f.T, w, h, 0, 0, w, h);
  }
  return it.trimmed;
}

// ---------- Zeichnen ----------
const css = c => `rgba(${c[0]},${c[1]},${c[2]},${c[3]/255})`;
function outSize(it, size){
  const c = content(it);
  if (+size) return [+size, +size * 9 / 16];
  let w = c.width, h = c.height;
  if (w / h < 16/9) w = Math.round(h * 16 / 9); else h = Math.round(w * 9 / 16);
  const k = Math.min(1, 8192 / w);
  return [Math.round(w*k), Math.round(h*k)];
}
function render(it, out){
  const c = content(it), W = out.width, H = out.height, x = out.getContext('2d');
  const narrow = c.width / c.height < 16/9;
  const dw = narrow ? Math.min(W, Math.round(c.width * H / c.height)) : W;
  const dh = narrow ? H : Math.min(H, Math.round(c.height * W / c.width));
  const dx = narrow ? Math.round((W - dw) * it.pos) : 0;
  const dy = narrow ? 0 : Math.round((H - dh) * it.pos);
  const mode = it.mode === 'auto' ? it.auto : it.mode;
  x.clearRect(0, 0, W, H);
  x.imageSmoothingQuality = 'high';
  // die zwei Flächen neben bzw. über und unter dem Bild
  const areas = narrow ? [[0, 0, dx, H], [dx+dw, 0, W-dx-dw, H]] : [[0, 0, W, dy], [0, dy+dh, W, H-dy-dh]];
  if (mode === 'blur') {
    // stark verkleinern und wieder vergrössern: weich in jedem Browser
    const s = canvasOf(48, 27), sx = s.getContext('2d');
    const k = Math.max(48 / c.width, 27 / c.height) * 1.1;
    sx.drawImage(c, (48 - c.width*k)/2, (27 - c.height*k)/2, c.width*k, c.height*k);
    const m = canvasOf(192, 108), mx = m.getContext('2d');
    mx.filter = 'blur(4px)'; mx.drawImage(s, -8, -5, 208, 118);
    x.drawImage(m, 0, 0, W, H);
  } else {
    areas.forEach((a, i) => {
      if (a[2] <= 0 || a[3] <= 0) return;
      if (mode === 'stretch') {
        const n = 2;
        if (narrow) x.drawImage(c, i ? c.width-n : 0, 0, n, c.height, a[0], 0, a[2], H);
        else x.drawImage(c, 0, i ? c.height-n : 0, c.width, n, 0, a[1], W, a[3]);
      } else {
        // Auto: jede Seite bekommt ihre eigene Randfarbe; von Hand gewählt: eine Farbe
        if (it.mode === 'color' && it.color === 'transparent') return;
        x.fillStyle = it.mode === 'color' && it.color ? it.color : css(it.sides[i].color);
        // 1 px unter das Bild, damit keine Fuge entsteht
        const o = 1;
        if (narrow) x.fillRect(i ? a[0]-o : 0, 0, a[2]+o, H);
        else x.fillRect(0, i ? a[1]-o : 0, W, a[3]+o);
      }
    });
  }
  // unter dem Bild bleibt bei Transparenz alles durchsichtig
  if (mode !== 'blur') x.clearRect(dx, dy, dw, dh);
  x.drawImage(c, dx, dy, dw, dh);
}

// ---------- Oberfläche ----------
const hex = c => '#' + c.slice(0,3).map(v => v.toString(16).padStart(2,'0')).join('');
function show(){
  $('fEditor').hidden = !cur;
  if (!cur) return;
  render(cur, view);
  const c = content(cur), mode = cur.mode === 'auto' ? cur.auto : cur.mode;
  [...$('fMode').children].forEach(b => b.setAttribute('aria-pressed', b.dataset.m === cur.mode));
  root.querySelectorAll('[data-c]').forEach(b => b.setAttribute('aria-pressed', cur.mode === 'color' && cur.color === b.dataset.c));
  $('fColor').value = cur.color && cur.color !== 'transparent' ? cur.color : hex(cur.sides[0].color);
  $('fPos').value = cur.pos * 100;
  $('fReset').disabled = cur.pos === .5;
  $('fFrame').checked = cur.cut;
  $('fFrame').closest('label').hidden = !cur.found;
  $('fInfo').textContent = `${c.width} × ${c.height}` + (cur.mode === 'auto' ? ' · Auto: ' + { color:'Colur', stretch:'Stender', blur:'Blur' }[mode] : '');
  $('fWarn').hidden = !(mode !== 'blur' && cur.touch);
  $('fAll').hidden = items.length < 2;
  $('fThumbs').hidden = items.length < 2;
  thumb(cur);
}
function thumb(it){ render(it, it.btn.firstChild); items.forEach(i => i.btn.setAttribute('aria-pressed', i === cur)); }
const set = o => { if (!cur) return; Object.assign(cur, o); show(); };

$('fMode').onclick = e => { const m = e.target.closest('button')?.dataset.m; if (m) set({ mode: m }); };
root.querySelectorAll('[data-c]').forEach(b => b.onclick = () => set({ mode: 'color', color: b.dataset.c }));
$('fColor').oninput = e => set({ mode: 'color', color: e.target.value });
$('fPos').oninput = e => set({ pos: e.target.value / 100 });
// zurück in die Mitte: Knopf oder Doppelklick auf den Regler
$('fReset').onclick = $('fPos').ondblclick = () => set({ pos: .5 });
$('fFrame').onchange = e => { if (!cur) return; cur.cut = e.target.checked; cur.trimmed = null; analyse(cur); show(); };

function setPick(on){ picking = on; $('fPick').setAttribute('aria-pressed', on); $('fStage').classList.toggle('pick', on); }
$('fPick').onclick = () => setPick(!picking);
view.onclick = e => {
  if (!picking || !cur) return;
  const r = view.getBoundingClientRect();
  const p = view.getContext('2d').getImageData(Math.floor((e.clientX - r.left) / r.width * view.width), Math.floor((e.clientY - r.top) / r.height * view.height), 1, 1).data;
  setPick(false);
  set({ mode: 'color', color: p[3] ? hex([...p]) : 'transparent' });
};

drop.onclick = () => fileIn.click();
drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } };
fileIn.onchange = () => { handle(fileIn.files); fileIn.value = ''; };
['dragenter','dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave','drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => handle(e.dataTransfer.files));
async function load(file){
  const url = URL.createObjectURL(file), img = new Image();
  img.src = url;
  try { await img.decode(); } finally { URL.revokeObjectURL(url); }
  const w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, 6000 / Math.max(w, h));
  const c = canvasOf(Math.round(w*k), Math.round(h*k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}
async function handle(files){
  let first = null;
  for (const f of [...files].filter(f => f.type.startsWith('image/'))) {
    let src;
    try { src = await load(f); } catch (e) { alertLine(); continue; }
    const it = { name: f.name.replace(/\.[^.]+$/, '') || 'maletg', src, mode: 'auto', color: '', pos: .5 };
    add(it); prepare(it); thumb(it);
    first = first || it;
  }
  if (first) { cur = first; show(); }
}
// Bild aus den Layers übernehmen (mit Bearbeitung); gleiche Herkunft ersetzt die frühere Fassung
function fromLayer(id, key, name, src){
  let it = items.find(i => i.layer === id);
  if (it && it.key === key) { cur = it; show(); return; }
  if (!it) { it = { layer: id, mode: 'auto', color: '', pos: .5 }; add(it); }
  Object.assign(it, { key, name: name.replace(/\.[^.]+$/, '') || 'maletg', src, trimmed: null });
  prepare(it); cur = it; show();
}
function prepare(it){
  it.found = findFrame(it.src.getContext('2d', { willReadFrequently: true }), it.src.width, it.src.height);
  it.cut = !!it.found; it.trimmed = null;
  analyse(it);
}
function add(it){
  it.btn = document.createElement('button'); it.btn.type = 'button';
  it.btn.append(canvasOf(192, 108));
  it.btn.onclick = () => { cur = it; setPick(false); show(); };
  $('fThumbs').append(it.btn);
  items.push(it);
}
function alertLine(){ $('fEditor').hidden = false; $('fInfo').textContent = "Il maletg n'ha betg pudì vegnir legì."; }

const stamp = () => new Date().toLocaleDateString('sv').replace(/-/g, '');
async function download(it){
  const out = canvasOf(...outSize(it, $('fSize').value));
  render(it, out);
  const type = $('fType').value;
  if (type === 'image/jpeg') { const x = out.getContext('2d'); x.globalCompositeOperation = 'destination-over'; x.fillStyle = '#fff'; x.fillRect(0, 0, out.width, out.height); }
  const blob = await new Promise(res => out.toBlob(res, type, .92));
  if (!blob) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${it.name}_16-9_${stamp()}.${type === 'image/png' ? 'png' : 'jpg'}`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
$('fOne').onclick = () => cur && download(cur);
$('fAll').onclick = async () => { for (const it of items) { await download(it); await new Promise(r => setTimeout(r, 300)); } };
$('fClear').onclick = () => { items.length = 0; cur = null; $('fThumbs').textContent = ''; setPick(false); show(); };
// Transparent braucht PNG
root.querySelector('[data-c=transparent]').addEventListener('click', () => $('fType').value = 'image/png');

window.far169 = { handle, fromLayer };
})();
