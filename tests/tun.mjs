// Prüft den Rechenkern von lab/tun.html (Block <script id="core">) ohne Browser: Schnitte, Blenden, Ducking, Lautheit, Begrenzer, Textzuordnung.
// Lauf: node tests/tun.mjs
import fs from 'fs'; import vm from 'vm';
const page = fs.readFileSync(new URL('../lab/tun.html', import.meta.url), 'utf8'), src = page.match(/<script id="core">([\s\S]*?)<\/script>/)[1];
const K = vm.runInThisContext(`(()=>{${src};return {SR,Peaks,Loudness,Limiter,planTrack,lineAt,voiceSpans,duckCurve,zeroCross,splitClip,cutOut,rippleScope,SUBS,alignWords,ctcWords,ctcAlign,speechParts,sniff,db2a,a2db,endOf}})()`);
const { SR } = K; let fails = 0;
const ok = (name, good, info = '') => { console.log((good ? 'ok    ' : 'FEHLER') + ' ' + name, info); if (!good) fails++; };
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const near = (a, b, d) => Math.abs(a - b) <= d;

/* Hilfen: sprachähnlicher Ton, Clip, Projekt, Spur ausrechnen wie beim Export */
function speech(sec, f0 = 150, amp = 0.5) {
  const d = new Float32Array(sec * SR); let y = 0;
  for (let i = 0; i < d.length; i++) { const t = i / SR, e = Math.min(1, Math.max(0, Math.sin(2 * Math.PI * 0.23 * t) * 3)) * (0.35 + 0.65 * Math.abs(Math.sin(2 * Math.PI * 2.7 * t + Math.sin(3 * t)))); y += 0.2 * ((rnd() - 0.5) - y); d[i] = amp * e * (Math.sin(2 * Math.PI * f0 * t) + 0.4 * Math.sin(2 * Math.PI * 3 * f0 * t) + y) / 1.6; }
  return d;
}
const clip = o => ({ id: String(rnd()), asset: 'a', track: 't', start: 0, in: 0, dur: 5, gain: 0, fadeIn: 0, fadeOut: 0, ch: 'st', env: [], ...o });
const project = () => ({ tracks: [{ id: 't', role: 'voice' }, { id: 'u', role: 'voice' }, { id: 'b', role: 'bed' }], clips: [clip({ dur: 20 })], markers: [] });
const render = (clips, len, S) => { const o = new Float64Array(Math.round(len * SR)); for (const g of K.planTrack(clips, () => S.length / SR)) { const s = Math.round(g.s * SR), e = Math.round(g.e * SR), a = Math.round(g.src * SR); for (let i = Math.max(0, s); i < Math.min(e, o.length); i++) o[i] += (S[a + i - s] || 0) * K.lineAt(g.pts, i / SR); } return o; };
const kink = (o, a, b) => { let m = 0; for (let i = Math.max(2, a); i < Math.min(o.length, b); i++) m = Math.max(m, Math.abs(o[i] - 2 * o[i - 1] + o[i - 2])); return m; };      // Knick im Verlauf = hörbarer Knacks

/* ---------- Schnitt ---------- */
{ const S = speech(20), P = project(), ref = render(P.clips, 20, S); for (const t of [3.1, 7.7, 7.9, 12.345]) K.splitClip(P, P.clips.find(c => c.start < t && K.endOf(c) > t), t);
  const o = render(P.clips, 20, S); let d = 0; for (let i = 0; i < o.length; i++) d = Math.max(d, Math.abs(o[i] - ref[i])); ok('Teilen ändert nichts am Ton', d === 0 && P.clips.length === 5, d); }
{ const S = new Float32Array(20 * SR).map((_, i) => 0.6 * Math.sin(2 * Math.PI * 220 * i / SR) + 0.2 * Math.sin(2 * Math.PI * 1310 * i / SR)), base = kink(S, 0, S.length); let worst = 0, hard = 0;
  for (let n = 0; n < 40; n++) { const P = project(), a = 2 + rnd() * 10, b = a + 0.05 + rnd() * 4, ia = Math.round(a * SR), ib = Math.round(b * SR), h = new Float64Array(S.length); h.set(S.subarray(0, ia)); h.set(S.subarray(ib), ia); hard = Math.max(hard, kink(h, ia - 3, ia + 3)); K.cutOut(P, ['t'], a, b); worst = Math.max(worst, kink(render(P.clips, 20 - (b - a), S), ia - 1000, ia + 1000)); }
  ok('Schnitt mitten im Ton knackt nicht', worst < base * 1.6 && worst < hard / 80, `Ton selbst ${base.toFixed(4)}, Tun ${worst.toFixed(4)}, harter Schnitt ${hard.toFixed(4)}`); }
{ const P = project(), r = K.splitClip(P, P.clips[0], 10); r.gain = 6; const o = render(P.clips, 20, new Float32Array(20 * SR).fill(0.25)).slice(9.99 * SR, 10.01 * SR); let up = true; for (let i = 1; i < o.length; i++) if (o[i] < o[i - 1] - 1e-9) up = false; ok('Pegelsprung an der Naht läuft glatt', up && near(o[0], 0.25, 1e-6) && near(o[o.length - 1], 0.25 * K.db2a(6), 1e-6)); }
{ const cs = [clip({}), clip({ start: 4, in: 10 })], g = K.planTrack(cs, () => 20), v = g.map(x => K.lineAt(x.pts, 4.5)); ok('Überlappung wird zum Crossfade mit gleicher Leistung', near(v[0] ** 2 + v[1] ** 2, 1, 0.01)); cs[1].start = 6; const h = K.planTrack(cs, () => 20)[0]; ok('… und verschwindet beim Auseinanderziehen', h.fo[1] - h.fo[0] < 0.005); }
{ const g = K.planTrack([clip({ dur: 10, fadeIn: 2, curveIn: 'log', fadeOut: 2, curveOut: 'exp', gain: -6, env: [[4, 0], [5, -12], [6, 0]] })], () => 20)[0], v = t => K.lineAt(g.pts, t) / K.db2a(-6); ok('Kurven log/exp und Pegelpunkte', near(v(1), Math.log10(5.5), 0.01) && near(v(9), (10 ** 0.5 - 1) / 9, 0.01) && near(K.a2db(v(5)), -12, 0.05) && near(K.a2db(v(4.5)), -6, 0.3)); }
{ const P = project(); P.clips.push(clip({ id: 'sp', track: 'u', start: 21, dur: 3 }), clip({ id: 'atmo', track: 'b', dur: 20 })); P.markers = [{ t: 5 }, { t: 11 }, { t: 15, end: 16 }]; const z = K.rippleScope(P, 't', 'voice'), d = K.cutOut(P, z.take, 10, 12, z.shift);
  ok('Lücke schliessen: Stimmen rücken nach, Atmo bleibt, Marker wandern', d === 2 && P.clips.find(c => c.id === 'sp').start === 19 && P.clips.find(c => c.id === 'atmo').dur === 20 && P.markers.map(m => m.t).join() === '5,10,13'); }
{ let bad = 0; for (let n = 0; n < 300; n++) { const P = project(); let len = 20, t = 0; for (let k = 0; k < 12; k++) if (rnd() < 0.4) { const x = rnd() * len, c = P.clips.find(c => c.start < x && K.endOf(c) > x); if (c) K.splitClip(P, c, x); } else if (len > 2) { const a = rnd() * (len - 1); len -= K.cutOut(P, ['t'], a, a + rnd() * Math.min(3, len - a)); }
    for (const c of P.clips.sort((a, b) => a.start - b.start)) { if (!near(c.start, t, 2.2e-3) || c.in < 0 || c.in + c.dur > 20 + 1e-6 || c.dur <= 0) bad++; t = K.endOf(c); } if (!near(t, len, 3e-3)) bad++; } ok('300 zufällige Schnittfolgen: keine Lücken, keine Überlappungen', bad === 0, bad); }
{ const S = new Float32Array(SR).map((_, i) => Math.sin(2 * Math.PI * 100 * i / SR + 0.4)); let m = 0; for (let f = 5000; f < 6000; f += 37) { const z = K.zeroCross([S], f); m = Math.max(m, Math.abs(z - f) > 240 ? 9 : Math.abs(S[z])); } ok('Nulldurchgang gefunden', m < 0.015); }

/* ---------- Ducking ---------- */
{ const p = K.duckCurve([[2, 4], [4.5, 6], [10, 11]], { db: 12, attack: 0.3, release: 0.8 }), v = t => K.a2db(K.lineAt(p, t)); ok('Ducking: rechtzeitig unten, danach wieder oben', near(v(1.7), 0, 0.01) && near(v(2), -12, 0.01) && near(v(3), -12, 0.01) && near(v(4.5), -12, 0.01) && near(v(6.4), -6, 0.1) && near(v(6.8), 0, 0.01), [1.7, 2, 4.36, 6.4, 6.8].map(t => v(t).toFixed(1)).join(' ')); }
{ const L = speech(20), p = new K.Peaks(1, L.length); p.push([L]); const r = p.finish(), s = K.voiceSpans([{ start: 3, in: 0, dur: 20, gate: r.gate, rms: r.levels[0].ch[0].rms }], 0.4); ok('Stimme erkannt', s.length === 5 && near(s[0][0], 3.05, 0.05), s.map(x => x.map(y => y.toFixed(1)).join('–')).join(' ')); }

/* ---------- Lautheit (EBU R 128, Prüftöne nach EBU Tech 3341) ---------- */
const sine = (sec, f, amp, ph = 0) => new Float32Array(sec * SR).map((_, i) => amp * Math.sin(2 * Math.PI * f * i / SR + ph)), measure = (...ch) => { const m = new K.Loudness(ch.length); m.push(ch); return m.finish(); };
{ const s = sine(20, 1000, K.db2a(-23)), r = measure(s, s); ok('1 kHz mit −23 dBFS in Stereo = −23 LUFS', near(r.I, -23, 0.1) && near(r.M, -23, 0.1) && near(r.S, -23, 0.1), r.I.toFixed(2)); }
{ const cat = (...a) => { const o = new Float32Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; }, s = cat(sine(10, 1000, K.db2a(-72)), sine(10, 1000, K.db2a(-36)), sine(60, 1000, K.db2a(-23)), sine(10, 1000, K.db2a(-36)), sine(10, 1000, K.db2a(-72))), r = measure(s, s); ok('Leise Teile zählen nicht mit (Gate)', near(r.I, -23, 0.1), r.I.toFixed(2)); }
{ const r = measure(sine(2, SR / 4, 0.5, Math.PI / 4)); ok('True Peak findet Spitzen zwischen den Samples', near(r.tp, -6, 0.2) && near(r.sp, -9, 0.1), `${r.tp.toFixed(2)} dBTP, Samples ${r.sp.toFixed(2)}`); }
{ const L = speech(15, 220, 2.5), l = new K.Limiter(1, -1), out = []; for (let i = 0; i < L.length; i += SR) out.push(l.push([L.slice(i, i + SR)])[0]); out.push(l.push([new Float32Array(l.D)])[0]); const all = Float32Array.from(out.flatMap(x => Array.from(x))).slice(l.D), r = measure(all); ok('Begrenzer hält −1 dBTP', r.tp <= -0.95 && all.length === L.length, `${r.tp.toFixed(2)} dBTP`); }

/* ---------- Text ---------- */
const parse = K.SUBS.parse; let r = parse('\uFEFF1\r\n00:00:01,200 --> 00:00:03,400\r\nBun di &amp; bainvegni\r\n<i>a Cuira</i>\r\n\r\n2\r\n00:00:03,500 --> 00:00:05,000\r\n- Grazia fitg.\r\n'); ok('SRT', r.cues.length === 2 && r.cues[0].text === 'Bun di & bainvegni a Cuira' && r.cues[1].b === 5);
r = parse('WEBVTT\n\nNOTE x\n\n00:01.000 --> 00:02.500 align:start\n<v Anna>Hallo <c.y>du</c>\n'); ok('VTT', r.cues.length === 1 && r.cues[0].text === 'Hallo du');
r = parse('<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="00:00:01.000" xml:id="p1" end="00:00:02.900"><span>L&apos;emprima lingia</span><br></br><span>e la segunda</span></p><p begin="75f" end="100f">Trais</p></div></body></tt>'); ok('TTML', r.cues.length === 2 && r.cues[0].text === "L'emprima lingia e la segunda" && r.cues[1].a === 3);
r = parse(JSON.stringify({ chunks: [{ text: ' Hallo', timestamp: [0, 0.4] }, { text: ' du', timestamp: [0.4, 0.8] }] })); ok('JSON mit Wortzeiten', r.words && r.cues.length === 2);
r = parse('Quest è in text senza temps.\nCun duas lingias.'); ok('Nur Text', r.text && !r.cues);
{ const tok = ['', 'a', 'b', ' ', 'c'], V = 5, seq = [0, 1, 1, 0, 2, 0, 3, 0, 4, 4, 0, 4, 0], T = seq.length, L = new Float32Array(T * V).fill(-5); seq.forEach((k, t) => L[t * V + k] = 5); const w = K.ctcWords(L, T, V, tok, [0, 1, 2, 3, 4], 0.02), em = L.map((x, i) => { let s = 0; for (let k = 0; k < V; k++) s += Math.exp(L[i - i % V + k]); return x - Math.log(s); });
  ok('Modellausgabe lesen und ausrichten', w.map(x => x.text).join('|') === 'ab|cc' && JSON.stringify(K.ctcAlign(em, T, V, [1, 2, 3, 4, 4])) === '[[1,2],[4,4],[6,6],[8,9],[11,11]]'); }
{ const err = []; for (let n = 0; n < 20; n++) { const words = [], truth = [], seg = []; let t = 0.3; for (let i = 0; i < 14; i++) { const syl = 1 + Math.floor(rnd() * 4), end = i % 6 === 5, a = t; words.push('xyz'.repeat(syl) + (end ? '.' : '')); for (let k = 0; k < syl; k++) { const d = 0.13 + rnd() * 0.06; seg.push([t, t + d]); t += d; } truth.push(a); t += end ? 0.35 + rnd() * 0.3 : 0.02 + rnd() * 0.03; }
    const lv = new Float32Array(Math.ceil((t + 0.3) * 100)).fill(-70); for (const [a, b] of seg) for (let f = Math.floor(a * 100); f < b * 100; f++) lv[f] = Math.max(lv[f], -14 - 16 * (2 * (f / 100 - a) / (b - a) - 1) ** 4 + rnd() * 3); K.alignWords(words, lv).forEach((x, i) => err.push(Math.abs(x[0] - truth[i]))); }
  err.sort((a, b) => a - b); ok('Wortzeiten ohne Modell geschätzt', err[err.length >> 1] < 0.06 && err[Math.floor(err.length * 0.9)] < 0.25, `Median ${(err[err.length >> 1] * 1000).toFixed(0)} ms`); }
{ const L = speech(90), p = new K.Peaks(1, L.length); p.push([L]); const k = p.finish(), s = K.speechParts(k.levels[0].ch[0].rms, k.gate, 0, 90, 22); ok('Stücke für die Erkennung höchstens 22 s', s.length >= 4 && s.every(([a, b]) => b - a <= 22.5)); }
ok('Formate für Fehlermeldungen benannt', K.sniff(new Uint8Array([0x30, 0x26, 0xb2, 0x75, 0, 0, 0, 0, 0, 0, 0, 0])) === 'WMA' && K.sniff(new Uint8Array([0xff, 0xfd, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])) === 'MPEG Layer II');
console.log(fails ? `${fails} Fehler` : 'alles gut'); process.exitCode = fails ? 1 : 0;
