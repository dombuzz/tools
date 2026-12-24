/**
 * Farb- & Effektmodell: Standardwerte, Normalisierung, Blend-Formeln und eine CPU-Referenz der
 * Farbkorrektur. Der GLSL-Shader (engine/gl/shaders.ts) rechnet exakt dieselben Formeln; die Tests
 * prüfen sie hier, ohne GPU.
 *
 * Farbraum (`Project.colorSpace`):
 *  - 'srgb' (Standard): alle Operationen arbeiten auf dem sRGB-KODIERTEN Wert (0…1), ohne Linearisierung – wie
 *    einfache Videoschnitt-Korrekturen. Belichtung multipliziert also im Gamma-Raum (2^Blenden).
 *  - 'linear' (Linear-Light): Die Ebenen kommen als Lichtmenge an. Deckkraft, Überblendungen, Mischmodi, Belichtung,
 *    Vignette, Weichzeichnen und Schärfen rechnen damit, eine Blende mehr ist wirklich doppelt so viel Licht. Weissabgleich,
 *    Kontrast, Sättigung und LUT sind für kodierte Werte gemacht und bekommen sie auch hier. Zurück nach sRGB geht es erst
 *    ganz am Schluss. Werte über Weiss werden in beiden Räumen abgeschnitten.
 */
import type { BlendMode, Clip, ClipFx, ColorSpace, LutAsset, Project } from './types';
import { sampleLut, validLutAsset, type CubeLut } from './cube';

/** sRGB-Kurve (IEC 61966-2-1): kodierter Wert → Lichtmenge */
export const srgbToLinear = (c: number): number => (c < 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
/** Lichtmenge → kodierter Wert */
export const linearToSrgb = (c: number): number => (c < 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

export const BLEND_MODES: { id: BlendMode; label: string }[] = [
  { id: 'normal', label: 'Normal' },
  { id: 'multiply', label: 'Multiplizieren' },
  { id: 'screen', label: 'Negativ multiplizieren' },
  { id: 'overlay', label: 'Ineinanderkopieren' },
  { id: 'darken', label: 'Abdunkeln' },
  { id: 'lighten', label: 'Aufhellen' },
  { id: 'add', label: 'Addieren' },
  { id: 'difference', label: 'Differenz' },
];
export const BLEND_IDS: BlendMode[] = BLEND_MODES.map((b) => b.id);
/** Reihenfolge = Index im Shader */
export const blendIndex = (m: BlendMode | undefined) => Math.max(0, BLEND_IDS.indexOf(m ?? 'normal'));
export const normalizeBlend = (m: unknown): BlendMode => (BLEND_IDS.includes(m as BlendMode) ? (m as BlendMode) : 'normal');

export interface FxRange {
  key: Exclude<keyof ClipFx, 'lutId'>;
  label: string;
  min: number;
  max: number;
  step: number;
  neutral: number;
}
export const FX_RANGES: FxRange[] = [
  { key: 'exposure', label: 'Belichtung', min: -4, max: 4, step: 0.05, neutral: 0 },
  { key: 'contrast', label: 'Kontrast', min: -1, max: 1, step: 0.01, neutral: 0 },
  { key: 'saturation', label: 'Sättigung', min: -1, max: 1, step: 0.01, neutral: 0 },
  { key: 'temperature', label: 'Temperatur', min: -1, max: 1, step: 0.01, neutral: 0 },
  { key: 'tint', label: 'Tönung', min: -1, max: 1, step: 0.01, neutral: 0 },
  { key: 'lutIntensity', label: 'LUT-Stärke', min: 0, max: 1, step: 0.01, neutral: 1 },
  { key: 'blur', label: 'Weichzeichnen', min: 0, max: 1, step: 0.01, neutral: 0 },
  { key: 'vignette', label: 'Vignette', min: 0, max: 1, step: 0.01, neutral: 0 },
  { key: 'sharpen', label: 'Schärfen', min: 0, max: 1, step: 0.01, neutral: 0 },
];

/** Vollständige, geklemmte Effektwerte (alle Felder gesetzt). */
export interface ResolvedFx {
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  lutId: string | null;
  lutIntensity: number;
  blur: number;
  vignette: number;
  sharpen: number;
}

export const NEUTRAL_FX: Readonly<ResolvedFx> = Object.freeze({
  exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, lutId: null, lutIntensity: 1, blur: 0, vignette: 0, sharpen: 0,
});

const num = (v: unknown, lo: number, hi: number, def: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : def;

export function resolveFx(fx: ClipFx | undefined | null): ResolvedFx {
  const r = { ...NEUTRAL_FX } as ResolvedFx;
  if (!fx || typeof fx !== 'object') return r;
  for (const d of FX_RANGES) (r as any)[d.key] = num((fx as any)[d.key], d.min, d.max, d.neutral);
  r.lutId = typeof fx.lutId === 'string' && fx.lutId ? fx.lutId : null;
  return r;
}

const EPS = 1e-4;
/** true = Effekte haben keine sichtbare Wirkung (LUT zählt nur mit Stärke > 0 und vorhandener LUT) */
export function fxIsNeutral(fx: ResolvedFx, lutAvailable = true): boolean {
  return (
    Math.abs(fx.exposure) < EPS && Math.abs(fx.contrast) < EPS && Math.abs(fx.saturation) < EPS &&
    Math.abs(fx.temperature) < EPS && Math.abs(fx.tint) < EPS && fx.blur < EPS && fx.vignette < EPS &&
    fx.sharpen < EPS && !(fx.lutId && lutAvailable && fx.lutIntensity > EPS)
  );
}

/** Speicherform: nur abweichende Felder; leer → undefined (hält .nle.json klein, alte Dateien identisch). */
export function compactFx(fx: ClipFx | undefined | null): ClipFx | undefined {
  const r = resolveFx(fx);
  const out: ClipFx = {};
  for (const d of FX_RANGES) {
    if (d.key === 'lutIntensity') continue;
    if (Math.abs((r as any)[d.key] - d.neutral) > 1e-9) (out as any)[d.key] = (r as any)[d.key];
  }
  if (r.lutId) {
    out.lutId = r.lutId;
    if (r.lutIntensity !== 1) out.lutIntensity = r.lutIntensity;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Wird beim Laden aufgerufen: bringt blend/fx/luts jedes Clips in saubere Form. */
export function normalizeClipLook(c: Clip, luts: Record<string, LutAsset> | undefined) {
  const b = normalizeBlend(c.blend);
  if (b === 'normal') delete c.blend;
  else c.blend = b;
  const fx = compactFx(c.fx);
  if (fx?.lutId && !luts?.[fx.lutId]) delete fx.lutId, delete fx.lutIntensity; // LUT gelöscht/fehlt → ignorieren
  const f2 = fx && Object.keys(fx).length ? fx : undefined;
  if (f2) c.fx = f2;
  else delete c.fx;
}

export function normalizeLuts(p: Project) {
  if (!p.luts || typeof p.luts !== 'object') {
    delete p.luts;
    return;
  }
  const out: Record<string, LutAsset> = {};
  for (const [id, a] of Object.entries(p.luts)) {
    const v = validLutAsset({ ...(a as any), id });
    if (v) out[id] = v;
  }
  if (Object.keys(out).length) p.luts = out;
  else delete p.luts;
}

/* ---------------------------------------------------------------- CPU-Referenz (spiegelt den Shader) */

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Farbkorrektur eines (nicht vormultiplizierten) Pixels; Ein- und Ausgabe im Farbraum `space`. */
export function gradePixel(rgb: [number, number, number], fx: ResolvedFx, lut?: CubeLut | null, space: ColorSpace = 'srgb'): [number, number, number] {
  let [r, g, b] = rgb;
  const e = Math.pow(2, fx.exposure);
  r *= e; g *= e; b *= e;
  if (space === 'linear') [r, g, b] = [linearToSrgb(r), linearToSrgb(g), linearToSrgb(b)];
  r *= 1 + 0.25 * fx.temperature + 0.075 * fx.tint;
  b *= 1 - 0.25 * fx.temperature + 0.075 * fx.tint;
  g *= 1 - 0.15 * fx.tint;
  const k = 1 + fx.contrast;
  r = (r - 0.5) * k + 0.5; g = (g - 0.5) * k + 0.5; b = (b - 0.5) * k + 0.5;
  const l = luma(r, g, b);
  const s = 1 + fx.saturation;
  r = l + (r - l) * s; g = l + (g - l) * s; b = l + (b - l) * s;
  r = clamp01(r); g = clamp01(g); b = clamp01(b);
  if (lut && fx.lutIntensity > 0) {
    const [lr, lg, lb] = sampleLut(lut, r, g, b);
    const m = fx.lutIntensity;
    r += (lr - r) * m; g += (lg - g) * m; b += (lb - b) * m;
  }
  return space === 'linear' ? [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)] : [r, g, b];
}

/** Vignette-Faktor an der Ebenenposition (u,v) 0…1; multipliziert den Wert im jeweiligen Farbraum. */
export function vignetteFactor(u: number, v: number, amount: number): number {
  const d = Math.hypot((u - 0.5) * 2, (v - 0.5) * 2) / Math.SQRT2;
  const t = clamp01((d - 0.4) / 0.6);
  return 1 - amount * (t * t * (3 - 2 * t));
}

/** Blend-Funktion je Kanal (cb = Hintergrund, cs = Quelle; nicht vormultipliziert, beide im selben Farbraum). */
export function blendChannel(mode: BlendMode, cb: number, cs: number): number {
  switch (mode) {
    case 'multiply': return cb * cs;
    case 'screen': return cb + cs - cb * cs;
    case 'overlay': return cb <= 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
    case 'darken': return Math.min(cb, cs);
    case 'lighten': return Math.max(cb, cs);
    case 'add': return Math.min(1, cb + cs);
    case 'difference': return Math.abs(cb - cs);
    default: return cs;
  }
}

/**
 * Komposition eines Pixels (alle Werte NICHT vormultipliziert, Alpha getrennt) – W3C-Compositing-Formel.
 * Rückgabe: [r,g,b,a] nicht vormultipliziert.
 */
export function compositePixel(
  mode: BlendMode, backdrop: [number, number, number, number], src: [number, number, number, number],
): [number, number, number, number] {
  const [br, bg, bb, ba] = backdrop;
  const [sr, sg, sb, sa] = src;
  const ao = sa + ba - sa * ba;
  if (ao <= 0) return [0, 0, 0, 0];
  const ch = (cb: number, cs: number) => {
    const B = blendChannel(mode, cb, cs);
    return ((1 - ba) * sa * cs + sa * ba * B + (1 - sa) * ba * cb) / ao;
  };
  return [ch(br, sr), ch(bg, sg), ch(bb, sb), ao];
}
