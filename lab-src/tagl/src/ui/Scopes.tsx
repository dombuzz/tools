/**
 * Video-Scopes zum Programmbild (Reiter «Scopes»): Luma-Waveform, RGB-Parade, Vektorskop.
 *
 * Hängt sich als `Mirror` an die Engine: nach jedem gezeichneten Programmbild wird ein Abzug von höchstens 320 px Kantenlänge
 * gemessen (engine/scopes.ts). Ist der Reiter zu, gibt es die Komponente nicht und es wird nichts gerechnet.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { engine } from '../engine/playback';
import {
  SKIN_ANGLE, TRACE_ROWS, VECTOR_RANGE, VECTOR_SIZE, VECTOR_TARGETS, clipped, histogram, lumaWaveform, rgbParade, scopeSize, traceColumns, traceVector, vectorscope,
  type ColumnCounts,
} from '../engine/scopes';
import { useTransport } from '../store/transportStore';
import { useUI, type ScopeId } from '../store/uiStore';

const SCOPES: { id: ScopeId; label: string; title: string }[] = [
  { id: 'wave', label: 'Waveform', title: 'Helligkeit (Luma) von links nach rechts wie im Bild; 0 % = Schwarz, 100 % = Weiss' },
  { id: 'parade', label: 'RGB-Parade', title: 'Rot, Grün und Blau einzeln, von links nach rechts wie im Bild. Neutrales Grau liegt in allen drei gleich hoch' },
  { id: 'vector', label: 'Vektorskop', title: 'Farbton (Richtung) und Sättigung (Abstand zur Mitte). Hauttöne liegen auf der gestrichelten Linie, die Felder zeigen Farbbalken mit 75 %' },
];

/** Während Wiedergabe und Scrubben höchstens alle … ms messen; das stehende Bild danach immer */
const EVERY_MS = 60;

type RGB = readonly [number, number, number];
const LUMA: RGB = [226, 238, 230];
const CHANNELS: Record<'r' | 'g' | 'b', RGB> = { r: [255, 86, 86], g: [76, 226, 112], b: [96, 146, 255] };
const GRID = 'rgba(255,255,255,.2)';
const GRID_STRONG = 'rgba(255,255,255,.42)';
const LABEL = 'rgba(226,230,242,.75)';

/** Zwischenbild einer Leuchtspur; der Puffer wird wiederverwendet */
class Trace {
  readonly canvas = document.createElement('canvas');
  private g = this.canvas.getContext('2d')!;
  private img: ImageData | null = null;
  fill(w: number, h: number, paint: (out: Uint8ClampedArray) => void): HTMLCanvasElement {
    if (this.img?.width !== w || this.img.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.img = this.g.createImageData(w, h);
    }
    paint(this.img.data);
    this.g.putImageData(this.img, 0, 0);
    return this.canvas;
  }
}

/** Canvas auf Gerätepixel bringen und leeren; Koordinaten danach in CSS-Pixeln. null = nicht zu sehen */
function begin(cv: HTMLCanvasElement | null): { g: CanvasRenderingContext2D; w: number; h: number } | null {
  const w = cv?.clientWidth ?? 0;
  const h = cv?.clientHeight ?? 0;
  if (!cv || w < 20 || h < 20) return null;
  const r = window.devicePixelRatio || 1;
  const W = Math.round(w * r);
  const H = Math.round(h * r);
  if (cv.width !== W || cv.height !== H) Object.assign(cv, { width: W, height: H });
  const g = cv.getContext('2d')!;
  g.setTransform(r, 0, 0, r, 0, 0);
  g.clearRect(0, 0, w, h);
  g.font = '9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  g.textBaseline = 'middle';
  g.lineWidth = 1;
  return { g, w, h };
}

/** Eine oder mehrere Waveforms nebeneinander über gemeinsamer Skala */
function drawColumns(cv: HTMLCanvasElement | null, parts: { counts: ColumnCounts; color: RGB; trace: Trace }[]) {
  const c = begin(cv);
  if (!c) return;
  const { g, w, h } = c;
  const left = 27;
  const top = 7;
  const plotH = h - 2 * top;
  g.textAlign = 'right';
  for (const pct of [0, 25, 50, 75, 100]) {
    const y = Math.round(top + plotH * (1 - pct / 100)) + 0.5;
    g.strokeStyle = pct % 100 ? GRID : GRID_STRONG;
    g.beginPath();
    g.moveTo(left, y);
    g.lineTo(w, y);
    g.stroke();
    g.fillStyle = LABEL;
    g.fillText(String(pct), left - 5, y);
  }
  const gap = 6;
  const pw = (w - left - gap * (parts.length - 1)) / parts.length;
  g.globalCompositeOperation = 'lighter';
  parts.forEach(({ counts, color, trace }, i) => {
    g.drawImage(trace.fill(counts.columns, TRACE_ROWS, (out) => traceColumns(counts, color, out)), left + i * (pw + gap), top, pw, plotH);
  });
  g.globalCompositeOperation = 'source-over';
}

function drawVector(cv: HTMLCanvasElement | null, counts: ReturnType<typeof vectorscope>, trace: Trace) {
  const c = begin(cv);
  if (!c) return;
  const { g, w, h } = c;
  const size = Math.min(w, h) - 4;
  const mx = w / 2;
  const my = h / 2;
  const at = (cb: number, cr: number): [number, number] => [mx + (cb / VECTOR_RANGE / 2) * size, my - (cr / VECTOR_RANGE / 2) * size];
  g.strokeStyle = GRID_STRONG;
  g.beginPath();
  g.arc(mx, my, size / 2, 0, 2 * Math.PI);
  g.stroke();
  g.strokeStyle = GRID;
  g.beginPath();
  g.moveTo(mx - size / 2, my);
  g.lineTo(mx + size / 2, my);
  g.moveTo(mx, my - size / 2);
  g.lineTo(mx, my + size / 2);
  g.stroke();
  // Hautton-Linie
  const a = (SKIN_ANGLE * Math.PI) / 180;
  g.strokeStyle = 'rgba(255,214,170,.6)';
  g.setLineDash([4, 3]);
  g.beginPath();
  g.moveTo(mx, my);
  g.lineTo(mx + (Math.cos(a) * size) / 2, my - (Math.sin(a) * size) / 2);
  g.stroke();
  g.setLineDash([]);
  g.textAlign = 'center';
  const box = Math.max(5, size * 0.05);
  for (const t of VECTOR_TARGETS) {
    const [x, y] = at(t.cb, t.cr);
    g.strokeStyle = GRID_STRONG;
    g.strokeRect(x - box / 2, y - box / 2, box, box);
    const out = 1 + (box / 2 + 8) / Math.hypot(x - mx, y - my);
    g.fillStyle = LABEL;
    g.fillText(t.label, mx + (x - mx) * out, my + (y - my) * out);
  }
  g.globalCompositeOperation = 'lighter';
  g.drawImage(trace.fill(VECTOR_SIZE, VECTOR_SIZE, (out) => traceVector(counts, out)), mx - size / 2, my - size / 2, size, size);
  g.globalCompositeOperation = 'source-over';
}

const percent = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)} %`;

/** Messung und Zeichnen verdrahten; liefert die drei Canvas-Refs und das Feld für den Anteil am Anschlag */
function useScopes() {
  const wave = useRef<HTMLCanvasElement>(null);
  const parade = useRef<HTMLCanvasElement>(null);
  const vector = useRef<HTMLCanvasElement>(null);
  const limits = useRef<HTMLSpanElement>(null);
  const shown = useUI((s) => s.scopes);
  const max = useUI((s) => s.maximized);
  const redraw = useRef<() => void>(() => {});

  useEffect(() => {
    // Abzug auf der Grafikkarte verkleinern und nur ihn zurücklesen, nicht das ganze Programmbild
    const small = document.createElement('canvas');
    const g = small.getContext('2d', { alpha: false, willReadFrequently: false })!;
    const traces = { wave: new Trace(), r: new Trace(), g: new Trace(), b: new Trace(), vector: new Trace() };
    let src: HTMLCanvasElement | null = null;
    let last = 0;

    const measure = () => {
      const { scopes, maximized } = useUI.getState();
      if (!src || document.hidden || (maximized && maximized !== 'scopes')) return;
      const s = scopeSize(src.width, src.height);
      if (small.width !== s.width || small.height !== s.height) Object.assign(small, s);
      g.imageSmoothingEnabled = false; // echte Bildpunkte messen, keine gemittelten
      g.drawImage(src, 0, 0, s.width, s.height);
      const px = g.getImageData(0, 0, s.width, s.height);
      if (scopes.includes('wave')) {
        const counts = lumaWaveform(px);
        drawColumns(wave.current, [{ counts, color: LUMA, trace: traces.wave }]);
        const c = clipped(histogram(counts));
        const text = [c.black >= 0.001 && `Schwarz ${percent(c.black)}`, c.white >= 0.001 && `Weiss ${percent(c.white)}`].filter(Boolean).join(' · ');
        if (limits.current && limits.current.textContent !== text) limits.current.textContent = text;
      }
      if (scopes.includes('parade')) {
        const p = rgbParade(px);
        drawColumns(parade.current, (['r', 'g', 'b'] as const).map((k) => ({ counts: p[k], color: CHANNELS[k], trace: traces[k] })));
      }
      if (scopes.includes('vector')) drawVector(vector.current, vectorscope(px), traces.vector);
    };
    redraw.current = measure;

    const off = engine.addMirror({
      width: () => 0, // stellt keine Ansprüche an die Auflösung der Vorschau
      draw: (canvas) => {
        src = canvas;
        const now = performance.now();
        const t = useTransport.getState();
        if ((t.playing || t.scrubbing) && now - last < EVERY_MS) return;
        last = now;
        measure();
      },
    });
    const ro = new ResizeObserver(measure);
    for (const r of [wave, parade, vector]) if (r.current) ro.observe(r.current);
    document.addEventListener('visibilitychange', measure);
    return () => {
      off();
      ro.disconnect();
      document.removeEventListener('visibilitychange', measure);
    };
  }, [shown.join()]);

  // Wieder sichtbar, nachdem ein anderes Bedienfeld maximiert war
  useEffect(() => redraw.current(), [max]);
  return { wave, parade, vector, limits };
}

function Scope({ id, canvas, children }: { id: ScopeId; canvas: RefObject<HTMLCanvasElement | null>; children?: React.ReactNode }) {
  const s = SCOPES.find((x) => x.id === id)!;
  return (
    <figure className={`scope scope-${id}`} title={s.title}>
      <figcaption>{s.label}{children}</figcaption>
      <div className="scope-plot"><canvas ref={canvas} role="img" aria-label={s.label} /></div>
    </figure>
  );
}

export function Scopes() {
  const shown = useUI((s) => s.scopes);
  const { wave, parade, vector, limits } = useScopes();
  return (
    <section className="scopes" aria-label="Video-Scopes">
      <header className="scopes-head">
        {SCOPES.map((s) => (
          <button key={s.id} className={`btn small${shown.includes(s.id) ? ' on' : ''}`} aria-pressed={shown.includes(s.id)} title={`${s.label} ein- oder ausklappen`} onClick={() => useUI.getState().toggleScope(s.id)}>{s.label}</button>
        ))}
      </header>
      <div className={`scopes-grid n${shown.length}${shown.includes('vector') ? ' has-vector' : ''}`}>
        {shown.includes('wave') && (
          <Scope id="wave" canvas={wave}><span ref={limits} className="scope-limits" title="Anteil der Bildpunkte ganz am unteren und oberen Anschlag; dort ist keine Zeichnung mehr" /></Scope>
        )}
        {shown.includes('vector') && <Scope id="vector" canvas={vector} />}
        {shown.includes('parade') && <Scope id="parade" canvas={parade} />}
      </div>
    </section>
  );
}
