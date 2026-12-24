/**
 * Compositor: zeichnet einen FrameState (von evaluateFrame) auf ein 2D-Canvas (DOM oder Offscreen).
 * Signatur unverändert – Vorschau und WebCodecs-Export rufen dasselbe `renderFrame` auf.
 *
 * Zwei Backends (siehe engine/backend.ts):
 *   - Canvas 2D: schnell, einfach; Mischmodi über globalCompositeOperation, Farbe über ctx.filter (Näherung).
 *   - WebGL2   : exakte Mischmodi, Farbkorrektur, 3D-LUT, Weichzeichnen/Vignette/Schärfen; auf Wunsch Linear-Light
 *                (`Project.colorSpace`, in Canvas 2D nicht möglich: dort mischt es weiter in sRGB).
 * Im Modus 'auto' wird WebGL nur benutzt, wenn eine sichtbare Ebene es braucht; bei jedem Problem
 * (kein WebGL2, Kontextverlust, Fehler) wird still auf Canvas 2D zurückgefallen.
 *
 * Verschachtelte Sequenzen gehen denselben Weg: `planFrame` plant sie rekursiv, gezeichnet werden sie für sich in ihrer eigenen Grösse
 * (Puffer bzw. Leinwand, durchsichtig) und dann als ein Bild in die äussere gelegt.
 */
import type { Project } from '../model/types';
import type { FrameState, VisualLayer } from './evaluate';
import { drawTextBlock, measureTextBlock, type Ctx2D } from '../graphics/text';
import { drawLowerThird, layoutLowerThird } from '../graphics/lowerThirds';
import { blendIndex } from '../model/color';
import { chooseBackend, stateNeedsGl, type CompositorMode } from './backend';
import { nestedSequences } from '../model/nesting';
import { clipsIn } from '../model/tabs';
import { isGpu, transitionLook } from '../model/transitions';
import { getGlCompositor, type GlCompositor, type GlGroup, type GlLayer, type GlSource } from './gl/glCompositor';
import { walkGroups } from './nesting';

export interface LayerBounds {
  clipId: string;
  /** Mittelpunkt in Projekt-Pixeln */
  cx: number;
  cy: number;
  w: number;
  h: number;
  rotation: number;
}

export interface ImageSource {
  src: CanvasImageSource;
  w: number;
  h: number;
  /** SVG: hat keine festen Bildpunkte */
  vector?: boolean;
}

/**
 * Aktuelles Bild einer Videoquelle. Abstrahiert <video>-Elemente (Vorschau) und dekodierte Einzelframes
 * (Export), damit der Compositor beides gleich zeichnet.
 */
export interface VideoSource {
  /** Bildgrösse in Pixeln (nach Rotation) */
  w: number;
  h: number;
  /** false = noch kein dekodierter Frame vorhanden (Ebene wird übersprungen) */
  ready: boolean;
  /** Zeichnet das Bild in das Rechteck (dx, dy, dw, dh) */
  draw(ctx: Ctx2D, dx: number, dy: number, dw: number, dh: number): void;
  /** Optional: direkt hochladbares Bild (spart die Zwischenkopie im WebGL-Pfad) */
  image?: CanvasImageSource;
  /** Optional: ändert sich mit jedem neuen Bild; gleiche Version = Textur nicht neu hochladen */
  version?: string | number;
}

export interface MediaAccess {
  video(clipId: string): VideoSource | null;
  image(assetId: string): ImageSource | null;
  /** Trennt GL-Ressourcen von Vorschau und Export (Standard 'preview') */
  glScope?: string;
}

/* ---------------------------------------------------------------- Betriebsart */

let mode: CompositorMode = 'auto';
export function setCompositorMode(m: CompositorMode) {
  mode = m;
}
export function getCompositorMode(): CompositorMode {
  return mode;
}

/** Was beim letzten Frame tatsächlich benutzt wurde (für Anzeige/Tests). */
export let lastBackend: 'gl' | '2d' = '2d';
/** Zähler je Backend (Diagnose) */
export const backendFrames = { gl: 0, '2d': 0 };
/**
 * Beim letzten Frame ist Canvas 2D eingesprungen, obwohl er WebGL gebraucht hätte: Effekte fehlen oder sehen anders aus.
 * 'temporary' = WebGL kommt vermutlich zurück (Kontextverlust), das Bild ist dann nicht das endgültige.
 */
export let lastFallback: false | 'temporary' | 'permanent' = false;

const CANVAS_BLEND: Record<string, GlobalCompositeOperation> = {
  normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay',
  darken: 'darken', lighten: 'lighten', add: 'lighter', difference: 'difference',
};

/** Raster-Rand um Text/Grafik für Schlagschatten (Ebenen-Einheiten) */
const RASTER_MARGIN = 24;
const RASTER_MAX = 4096;

interface Plan {
  L: VisualLayer;
  ox: number;
  oy: number;
  w: number;
  h: number;
  /** auf Canvas 2D zeichnen: aufs Bild oder auf die Leinwand einer Gruppe */
  draw: ((c: Ctx2D) => void) | null;
  /** WebGL-Quelle (Skalierung des Bildes steckt in w/h) */
  gl: ((scale: number) => { source: GlSource; w: number; h: number; snap: boolean }) | null;
  /** Einstellungsebene (kein eigenes Bild) */
  adjust?: boolean;
}

/**
 * Zeichnet einen Frame in Projektkoordinaten (W × H). `q` verkleinert die Ausgabe (Vorschau in Monitorauflösung): das
 * Canvas ist dann W·q × H·q gross.
 */
export function renderFrame(
  ctx: Ctx2D,
  W: number,
  H: number,
  state: FrameState,
  media: MediaAccess,
  q = 1,
): LayerBounds[] {
  ctx.setTransform(q, 0, 0, q, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);

  // WebGL genau wie Canvas 2D beliefern: SVG in Zielauflösung gerastert, auch das erste Bild eines Videos mit denselben Farbrändern.
  // Nur mit Linear-Light oder GPU-Übergängen, damit ältere Projekte mit Effekten auf den Bildpunkt gleich bleiben
  const exact = !!state.linear || state.visual.some((L) => L.gpu);
  const { plans, bounds } = planFrame(ctx, W, H, state, media, q, exact);

  const needsGl = stateNeedsGl(state);
  const gc = mode === 'gl' || (mode === 'auto' && needsGl) ? getGlCompositor(W * q, H * q, media.glScope ?? 'preview', state.linear) : null;
  lastFallback = false;
  if (gc && chooseBackend(mode, needsGl, gc.health) === 'gl' && gc.usable && tryGl(gc, ctx, W, H, plans, state, q)) {
    lastBackend = 'gl';
    backendFrames.gl++;
  } else {
    if (gc && needsGl) lastFallback = gc.health.recoverable ? 'temporary' : 'permanent';
    lastBackend = '2d';
    backendFrames['2d']++;
    draw2D(ctx, plans, state.groups, q, true);
  }
  tidyCanvases();
  return bounds;
}

/** Ebenen eines Bildes von W × H Projektpunkten: wo sie liegen und wie sie gezeichnet werden. `ctx` dient nur zum Ausmessen von Text. */
function planFrame(ctx: Ctx2D, W: number, H: number, state: FrameState, media: MediaAccess, q: number, exact: boolean): { plans: Plan[]; bounds: LayerBounds[] } {
  const bounds: LayerBounds[] = [];
  const plans: Plan[] = [];

  for (const L of state.visual) {
    const tf = L.transform;
    let ox = W / 2;
    let oy = H / 2;
    let w = 0;
    let h = 0;
    let draw: Plan['draw'] = null;
    let gl: Plan['gl'] = null;

    switch (L.kind) {
      case 'video': {
        const v = L.clipId ? media.video(L.clipId) : null;
        if (!v || v.w === 0) break;
        const s = Math.min(W / v.w, H / v.h);
        w = v.w * s;
        h = v.h * s;
        if (v.ready) {
          draw = (c) => v.draw(c, -w / 2, -h / 2, w, h);
          gl = () => ({
            source: { type: 'video', id: L.clipId, w: v.w, h: v.h, image: v.image, version: v.version, exact, draw: (c, dw, dh) => v.draw(c as Ctx2D, 0, 0, dw, dh) },
            w, h, snap: false,
          });
        }
        break;
      }
      case 'image': {
        const im = L.assetId ? media.image(L.assetId) : null;
        if (!im) break;
        const s = Math.min(1, W / im.w, H / im.h);
        w = im.w * s;
        h = im.h * s;
        draw = (c) => c.drawImage(im.src, -w / 2, -h / 2, w, h);
        gl = im.vector && exact
          ? (scale) => raster(`i|${(im.src as HTMLImageElement).src}`, w, h, scale, draw!, 0)
          : () => ({ source: { type: 'image', id: L.assetId!, src: im.src, w: im.w, h: im.h }, w, h, snap: false });
        break;
      }
      case 'adjustment': {
        // Vollbild-Effekt: keine eigenen Pixel, Auswahlrahmen entfällt
        if (L.transform.opacity > 0.001) plans.push({ L, ox, oy, w: W, h: H, draw: null, gl: () => ({ source: { type: 'backdrop' }, w: W, h: H, snap: false }), adjust: true });
        continue;
      }
      case 'text': {
        const m = measureTextBlock(ctx, L.text!);
        w = m.w;
        h = m.h;
        if (L.anchor) {
          // Block hängt an seiner Kante: Mitte um die halbe Breite versetzen (mit Skalierung und Drehung)
          const d = ((L.anchor === 'left' ? 1 : -1) * w * tf.scale) / 2;
          const a = (tf.rotation * Math.PI) / 180;
          ox += d * Math.cos(a);
          oy += d * Math.sin(a);
        }
        const t = L.text!;
        draw = (c) => drawTextBlock(c, t, m);
        gl = (scale) => raster(`t|${JSON.stringify(t)}`, w, h, scale, draw!);
        break;
      }
      case 'lowerThird': {
        const lt = L.lowerThird!;
        const m = layoutLowerThird(ctx, lt, W, H);
        ox = m.cx;
        oy = m.cy;
        w = m.w;
        h = m.h;
        draw = (c) => drawLowerThird(c, lt, m, L.pin, L.pout);
        gl = (scale) => raster(`l|${JSON.stringify(lt)}|${L.pin.toFixed(3)}|${L.pout.toFixed(3)}|${W}x${H}`, w, h, scale, draw!);
        break;
      }
      case 'sequence': {
        // Wie ein Medium: eingepasst, in ihrer eigenen Grösse gerechnet (in der Vorschau ebenso verkleinert wie das ganze Bild)
        const { width, height, state: own } = L.nested!;
        const s = Math.min(W / width, H / height);
        w = width * s;
        h = height * s;
        const inner = planFrame(ctx, width, height, own, media, q, true).plans;
        if (!inner.length) break;
        const [pw, ph] = [width, height].map((v) => Math.max(1, Math.round(v * q)));
        draw = (c) => {
          const g = takeCanvas(pw, ph);
          g.setTransform(q, 0, 0, q, 0, 0);
          draw2D(g, inner, own.groups, q, false);
          c.drawImage(g.canvas as CanvasImageSource, -w / 2, -h / 2, w, h);
          giveCanvas(g);
        };
        gl = () => ({ source: { type: 'nested', w: pw, h: ph, linear: !!own.linear, ...glScene(inner, own, q) }, w, h, snap: false });
        break;
      }
    }
    if (w > 0) bounds.push({ clipId: L.clipId, cx: ox + tf.x, cy: oy + tf.y, w: w * tf.scale, h: h * tf.scale, rotation: tf.rotation });
    const visible = w > 0 && !!draw && tf.opacity > 0.001;
    // Die kommende Seite eines Übergangs zählt auch leer: Die abgehende muss trotzdem weichen
    if (visible || L.transition) plans.push({ L, ox, oy, w, h, draw: visible ? draw : null, gl: visible ? gl : null });
  }
  return { plans, bounds };
}

/** Im Stillstand: WebGL für die GPU-Übergänge des Projekts bereitstellen */
export function prepareTransitions(p: Project) {
  const clips = [p.clips, ...nestedSequences(p).map((id) => clipsIn(p, id) ?? {})].flatMap((x) => Object.values(x));
  if (mode === '2d' || !clips.some((c) => isGpu(c.transitionIn?.kind))) return;
  try {
    getGlCompositor(p.width, p.height, 'preview', p.colorSpace === 'linear').warm();
  } catch {
    /* was hier scheitert, meldet das Zeichnen selbst */
  }
}

/** Text/Grafik: mit Rand und in Zielauflösung rastern (scharf, kein Hochskalieren). */
function raster(id: string, w: number, h: number, scale: number, paint: (c: Ctx2D) => void, margin = RASTER_MARGIN) {
  const sc = Math.max(0.05, Math.min(scale, RASTER_MAX / (w + 2 * margin), RASTER_MAX / (h + 2 * margin)));
  const cw = Math.max(1, Math.ceil((w + 2 * margin) * sc));
  const ch = Math.max(1, Math.ceil((h + 2 * margin) * sc));
  const source: GlSource = {
    type: 'raster', id: `${id}|${cw}x${ch}`, w: cw, h: ch,
    paint: (c) => {
      c.setTransform(sc, 0, 0, sc, cw / 2, ch / 2);
      paint(c as Ctx2D);
      c.setTransform(1, 0, 0, 1, 0, 0);
    },
  };
  // Ebenengrösse so wählen, dass Textur bei tf.scale exakt 1:1 auf Pixel fällt
  return { source, w: cw / sc, h: ch / sc, snap: true };
}


/** Ebenen und Gruppen für den WebGL-Compositor, bei verschachtelten Sequenzen samt deren Ebenen */
function glScene(plans: Plan[], state: FrameState, q: number): { layers: GlLayer[]; groups: Record<string, GlGroup> } {
  const layers = plans.map((p): GlLayer => {
    const tf = p.L.transform;
    const g = p.gl?.(tf.scale * q) ?? { source: { type: 'none' as const }, w: 1, h: 1, snap: false };
    const f = p.L.fx;
    return {
      cx: (p.ox + tf.x) * q, cy: (p.oy + tf.y) * q, w: g.w, h: g.h, scale: (p.adjust ? 1 : tf.scale) * q, rotation: p.adjust ? 0 : tf.rotation,
      opacity: tf.opacity, blend: blendIndex(p.L.blend), snap: g.snap, group: p.L.group,
      fx: f, lut: f.lutId ? (state.luts?.[f.lutId] ?? null) : null, source: g.source,
      run: p.L.run, transition: p.L.transition && transitionLook(p.L.transition.kind, p.L.transition.t),
    };
  });
  return { layers, groups: Object.fromEntries(Object.entries(state.groups ?? {}).map(([id, d]) => [id, { ...d, blend: blendIndex(d.blend) }])) };
}

function tryGl(gc: GlCompositor, ctx: Ctx2D, W: number, H: number, plans: Plan[], state: FrameState, q: number): boolean {
  try {
    const { layers, groups } = glScene(plans, state, q);
    gc.render(layers, groups);
    ctx.setTransform(q, 0, 0, q, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(gc.canvas as CanvasImageSource, 0, 0, W, H);
    gc.health.recordSuccess();
    return true;
  } catch (e) {
    gc.health.recordFailure();
    if (typeof console !== 'undefined') console.warn('[compositor] WebGL-Fehler, Canvas 2D springt ein:', (e as Error).message);
    // 2D-Ziel für den Fallback sauber neu beginnen
    ctx.setTransform(q, 0, 0, q, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    return false;
  }
}

/** Leinwände zum Zwischenrechnen im 2D-Pfad: offene Gruppen, verschachtelte Sequenzen. Sie bleiben liegen, solange jedes Bild sie braucht. */
let canvases: { g: Ctx2D; busy: boolean; used: boolean }[] = [];
/** Leere, durchsichtige Leinwand holen; `giveCanvas` gibt sie zurück */
function takeCanvas(width: number, height: number): Ctx2D {
  const have = canvases.find((x) => !x.busy && x.g.canvas.width === width && x.g.canvas.height === height);
  if (have) {
    have.g.setTransform(1, 0, 0, 1, 0, 0);
    have.g.clearRect(0, 0, width, height);
    have.busy = have.used = true;
    return have.g;
  }
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height });
  const g = (c as any).getContext('2d') as Ctx2D;
  canvases.push({ g, busy: true, used: true });
  return g;
}
function giveCanvas(g: Ctx2D) {
  const x = canvases.find((o) => o.g === g);
  if (x) x.busy = false;
}
/** Nach jedem Bild: freigeben, was es nicht gebraucht hat */
function tidyCanvases() {
  canvases = canvases.filter((x) => x.used);
  for (const x of canvases) x.busy = x.used = false;
}

function filterString(fx: VisualLayer['fx'], H: number): string {
  const parts: string[] = [];
  if (Math.abs(fx.exposure) > 1e-4) parts.push(`brightness(${Math.pow(2, fx.exposure).toFixed(4)})`);
  if (Math.abs(fx.contrast) > 1e-4) parts.push(`contrast(${(1 + fx.contrast).toFixed(4)})`);
  if (Math.abs(fx.saturation) > 1e-4) parts.push(`saturate(${(1 + fx.saturation).toFixed(4)})`);
  if (fx.blur > 1e-4) parts.push(`blur(${(fx.blur * 0.05 * H).toFixed(2)}px)`);
  return parts.join(' ');
}

/**
 * Canvas-2D-Pfad: Näherung für Mischmodi und Farbe (ctx.filter, falls vorhanden). Einstellungsebenen zeichnen das
 * bisherige Bild gefiltert über sich selbst; isolierte Gruppen laufen je über ein eigenes transparentes Canvas, innere vor äusseren.
 * `solid` = `ctx` ist das deckende Hauptbild, nicht die durchsichtige Leinwand einer verschachtelten Sequenz.
 */
function draw2D(ctx: Ctx2D, plans: Plan[], groups: FrameState['groups'], q: number, solid: boolean) {
  const { width, height } = ctx.canvas;
  const targets = [ctx];
  walkGroups(plans.map((p) => p.L.group), groups, {
    open: () => {
      const g = takeCanvas(width, height);
      g.setTransform(q, 0, 0, q, 0, 0);
      targets.push(g);
    },
    draw: (i, j) => {
      const out = targets.at(-1)!;
      for (const plan of plans.slice(i, j)) {
        if (plan.adjust && plan.L.blend === 'normal' && !(solid && out === ctx)) adjustClear2D(out, plan.L);
        else drawPlan2D(out, plan);
      }
    },
    close: ({ blend, opacity }) => {
      const done = targets.pop()!;
      const out = targets.at(-1)!;
      out.save();
      out.setTransform(1, 0, 0, 1, 0, 0);
      out.globalAlpha = opacity;
      out.globalCompositeOperation = CANVAS_BLEND[blend] ?? 'source-over';
      out.drawImage(done.canvas as CanvasImageSource, 0, 0);
      out.restore();
      giveCanvas(done);
    },
  });
}

/**
 * Einstellungsebene über durchsichtigem Grund (Gruppe, verschachtelte Sequenz): Sie tauscht das Bild darunter anteilig aus. Einfach
 * darübergezeichnet (wie auf dem deckenden Hauptbild) würde sie alles Halbtransparente deckender machen.
 */
function adjustClear2D(ctx: Ctx2D, L: VisualLayer) {
  const filter = 'filter' in ctx ? filterString(L.fx, ctx.canvas.height) : '';
  if (!filter) return;
  const { width, height } = ctx.canvas;
  const { opacity } = L.transform;
  const changed = takeCanvas(width, height);
  changed.save();
  changed.globalAlpha = opacity;
  changed.filter = filter;
  changed.drawImage(ctx.canvas as CanvasImageSource, 0, 0);
  changed.restore();
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = opacity;
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillRect(0, 0, width, height);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'lighter';
  ctx.drawImage(changed.canvas as CanvasImageSource, 0, 0);
  ctx.restore();
  giveCanvas(changed);
}

function drawPlan2D(ctx: Ctx2D, { L, ox, oy, draw, adjust }: Plan) {
  if (!draw && !adjust) return;
  const hasFilter = 'filter' in ctx;
  const tf = L.transform;
  const filter = hasFilter ? filterString(L.fx, ctx.canvas.height) : '';
  ctx.save();
  ctx.globalAlpha = tf.opacity * (L.transition?.t ?? 1); // GPU-Übergänge werden hier zur Überblendung
  ctx.globalCompositeOperation = CANVAS_BLEND[L.blend] ?? 'source-over';
  if (adjust) {
    if (filter) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      (ctx as any).filter = filter;
      ctx.drawImage(ctx.canvas as CanvasImageSource, 0, 0); // Bild darunter, gefiltert, mit Deckkraft zurück
    }
    ctx.restore();
    return;
  }
  if (filter) (ctx as any).filter = filter;
  ctx.translate(ox + tf.x, oy + tf.y);
  ctx.rotate((tf.rotation * Math.PI) / 180);
  ctx.scale(tf.scale, tf.scale);
  draw!(ctx);
  ctx.restore();
}

// Diagnosezugang für Tests im Browser (keine Produktfunktion)
import { debugGlStats, debugLoseContext } from './gl/glCompositor';
(globalThis as any).__nleCompositor = {
  get backend() { return lastBackend; },
  frames: backendFrames,
  setMode: setCompositorMode,
  loseContext: debugLoseContext,
  stats: debugGlStats,
};
