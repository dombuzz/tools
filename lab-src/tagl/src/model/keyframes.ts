import { ANIM_PROPS, type AnimProp, type BezierPoints, type Ease, type Interpolation, type Keyframe, type KeyframeMap } from './types';

const smooth = (u: number) => u * u * (3 - 2 * u);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/* ------------------------------------------------------------ Bézier-Solver */

export const DEFAULT_BEZIER: BezierPoints = [0.42, 0, 0.58, 1];
export const BEZIER_Y_MIN = -1;
export const BEZIER_Y_MAX = 2;

/** x1/x2 auf [0,1] (sonst wäre x(s) nicht monoton), y1/y2 auf [-1,2]; ungültige Eingaben → Standardkurve */
export function clampBezier(b: readonly number[] | undefined | null): BezierPoints {
  if (!b || b.length !== 4 || b.some((n) => typeof n !== 'number' || !Number.isFinite(n))) return [...DEFAULT_BEZIER];
  const y = (v: number) => Math.min(BEZIER_Y_MAX, Math.max(BEZIER_Y_MIN, v));
  return [clamp01(b[0]), y(b[1]), clamp01(b[2]), y(b[3])];
}

/**
 * Kubische Bézier-Kurve (0,0) → (1,1) mit Kontrollpunkten (x1,y1), (x2,y2) – wie CSS `cubic-bezier()`.
 * Gibt zu u (= x, Zeitanteil 0..1) den Kurvenwert y zurück. Newton-Raphson (max. 8 Schritte) mit Bisektions-Fallback;
 * deterministisch, ohne Zufall und ohne Zustand.
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number, u: number): number {
  const [cx1, cy1, cx2, cy2] = clampBezier([x1, y1, x2, y2]);
  if (!(u > 0)) return 0;
  if (u >= 1) return 1;
  if (cx1 === cy1 && cx2 === cy2) return u; // Identität (Linear), exakt
  // Polynomkoeffizienten: B(s) = ((a·s + b)·s + c)·s
  const cxA = 1 - 3 * cx2 + 3 * cx1;
  const cxB = 3 * cx2 - 6 * cx1;
  const cxC = 3 * cx1;
  const cyA = 1 - 3 * cy2 + 3 * cy1;
  const cyB = 3 * cy2 - 6 * cy1;
  const cyC = 3 * cy1;
  const X = (s: number) => ((cxA * s + cxB) * s + cxC) * s;
  const dX = (s: number) => (3 * cxA * s + 2 * cxB) * s + cxC;
  let s = u;
  let solved = false;
  for (let i = 0; i < 8; i++) {
    const err = X(s) - u;
    if (Math.abs(err) < 1e-7) {
      solved = true;
      break;
    }
    const d = dX(s);
    if (Math.abs(d) < 1e-6) break; // zu flach (z. B. x1 = x2 = 0 am Rand): Bisektion
    s -= err / d;
    if (s < 0 || s > 1) break;
  }
  if (!solved) {
    let lo = 0;
    let hi = 1;
    s = u;
    for (let i = 0; i < 40; i++) {
      const x = X(s);
      if (Math.abs(x - u) < 1e-7) break;
      if (x < u) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
  }
  return ((cyA * s + cyB) * s + cyC) * s;
}

/* ------------------------------------------------------------ Easing-Spezifikation */

/** Alles, was eine Kurve beschreibt: Keyframes tragen genau diese Felder. */
export interface EaseSpec {
  ease?: Ease;
  interpolation?: Interpolation;
  bezier?: BezierPoints;
}

/**
 * Wirksame Interpolation. Ohne `interpolation` (alte Dateien) entscheidet das ältere `ease`:
 * `hold` → hold, `easeInOut` → Smoothstep (unverändert zum bisherigen Verhalten), sonst linear.
 */
export function interpolationOf(spec: EaseSpec): Interpolation | 'smooth' {
  if (spec.interpolation) return spec.interpolation;
  if (spec.ease === 'hold') return 'hold';
  if (spec.ease === 'easeInOut') return 'smooth';
  return 'linear';
}

/** Kurve für u in 0..1 – gemeinsam für Keyframes (auch mit Bézier) und Einblender-Animationen. */
export function applyEase(ease: Ease | EaseSpec, u: number): number {
  const spec: EaseSpec = typeof ease === 'string' ? { ease } : ease;
  const x = Math.min(1, Math.max(0, u));
  switch (interpolationOf(spec)) {
    case 'hold':
      return x >= 1 ? 1 : 0;
    case 'smooth':
      return smooth(x);
    case 'bezier': {
      const b = clampBezier(spec.bezier ?? DEFAULT_BEZIER);
      return cubicBezier(b[0], b[1], b[2], b[3], x);
    }
    default:
      return x;
  }
}

export interface EasePreset {
  id: string;
  label: string;
  interpolation: Interpolation;
  bezier?: BezierPoints;
}

export const EASE_PRESETS: EasePreset[] = [
  { id: 'linear', label: 'Linear', interpolation: 'linear' },
  { id: 'easeIn', label: 'Ease In', interpolation: 'bezier', bezier: [0.42, 0, 1, 1] },
  { id: 'easeOut', label: 'Ease Out', interpolation: 'bezier', bezier: [0, 0, 0.58, 1] },
  { id: 'easeInOut', label: 'Ease In-Out', interpolation: 'bezier', bezier: [0.42, 0, 0.58, 1] },
  { id: 'hold', label: 'Sprung/Hold', interpolation: 'hold' },
  { id: 'overshoot', label: 'Sanftes Überschwingen', interpolation: 'bezier', bezier: [0.34, 1.4, 0.64, 1] },
];

/** Welches Preset beschreibt die Kurve (oder null = eigene Kurve)? */
export function presetIdOf(spec: EaseSpec): string | null {
  const it = interpolationOf(spec);
  if (it === 'linear') return 'linear';
  if (it === 'hold') return 'hold';
  if (it === 'smooth') return null;
  const b = clampBezier(spec.bezier ?? DEFAULT_BEZIER);
  for (const p of EASE_PRESETS) if (p.bezier && p.bezier.every((v, i) => Math.abs(v - b[i]) < 1e-9)) return p.id;
  return null;
}

/** Kurvenfelder für einen Keyframe aus einem Preset (`ease` bleibt für ältere Leser auf linear/hold). */
export function specFromPreset(p: EasePreset): Required<Pick<EaseSpec, 'ease' | 'interpolation'>> & Pick<EaseSpec, 'bezier'> {
  return { ease: p.interpolation === 'hold' ? 'hold' : 'linear', interpolation: p.interpolation, ...(p.bezier ? { bezier: [...p.bezier] as BezierPoints } : {}) };
}

/** Punkte der Kurve (x = 0..1) für die Darstellung */
export function sampleCurve(spec: EaseSpec, n = 48): { x: number; y: number }[] {
  return Array.from({ length: n + 1 }, (_, i) => ({ x: i / n, y: applyEase(spec, i / n) }));
}

/** Wert einer Keyframe-Kurve zum Zeitpunkt t (Frames relativ zum Clip). Ohne Keyframes: fallback. */
export function evalKeyframes(kfs: readonly Keyframe[] | undefined, t: number, fallback: number): number {
  if (!kfs || kfs.length === 0) return fallback;
  if (t <= kfs[0].t) return kfs[0].v;
  const last = kfs[kfs.length - 1];
  if (t >= last.t) return last.v;
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (t >= a.t && t < b.t) {
      if (interpolationOf(a) === 'hold') return a.v;
      const u = applyEase(a, (t - a.t) / (b.t - a.t));
      return a.v + (b.v - a.v) * u;
    }
  }
  return last.v;
}

/** Setzt/ersetzt einen Keyframe (mutiert map – gedacht für Immer-Drafts). */
export function setKeyframe(map: KeyframeMap, prop: AnimProp, t: number, v: number, ease: Ease = 'linear') {
  const arr = (map[prop] ??= []);
  const i = arr.findIndex((k) => k.t === t);
  if (i >= 0) arr[i].v = v;
  else {
    arr.push({ t, v, ease });
    arr.sort((a, b) => a.t - b.t);
  }
}

export function removeKeyframe(map: KeyframeMap, prop: AnimProp, t: number) {
  const arr = map[prop];
  if (!arr) return;
  const i = arr.findIndex((k) => k.t === t);
  if (i >= 0) arr.splice(i, 1);
  if (arr.length === 0) delete map[prop];
}

export const hasKeyframeAt = (map: KeyframeMap, prop: AnimProp, t: number) =>
  !!map[prop]?.some((k) => k.t === t);

/** Verschiebt alle Keyframes um delta Frames (mutiert). */
export function shiftKeyframes(map: KeyframeMap, delta: number) {
  if (delta === 0) return;
  for (const prop of ANIM_PROPS) for (const k of map[prop] ?? []) k.t += delta;
}

/** Teilt Keyframe-Kurven bei `at` (relativ zum Clip). Beide Hälften behalten den Kurvenverlauf. */
export function splitKeyframes(map: KeyframeMap, at: number): [KeyframeMap, KeyframeMap] {
  const left: KeyframeMap = {};
  const right: KeyframeMap = {};
  for (const prop of ANIM_PROPS) {
    const arr = map[prop];
    if (!arr || arr.length === 0) continue;
    const v = evalKeyframes(arr, at, arr[0].v);
    // Der Schnitt liegt in einem Segment: dessen Kurve setzt sich in der rechten Hälfte fort (bei Hold exakt, bei
    // Bézier als Näherung – die Kurvenform wird auf das kürzere Teilstück gestaucht)
    const seg = [...arr].reverse().find((k) => k.t < at);
    const curve = seg && seg.t < at && arr.some((k) => k.t > at) ? { ease: seg.ease, interpolation: seg.interpolation, bezier: seg.bezier } : { ease: 'linear' as Ease };
    const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined));
    left[prop] = [...arr.filter((k) => k.t < at).map((k) => ({ ...k })), { t: at, v, ease: 'linear' }];
    right[prop] = [{ t: 0, v, ...(clean(curve) as { ease: Ease }) }, ...arr.filter((k) => k.t > at).map((k) => ({ ...k, t: k.t - at }))];
  }
  return [left, right];
}

const INTERPOLATIONS: Interpolation[] = ['linear', 'hold', 'bezier'];
const EASES: Ease[] = ['linear', 'hold', 'easeInOut'];

/** Bereinigt geladene Keyframes: Reihenfolge, gültiges `ease`, gültige `interpolation`/`bezier` (alte Dateien: unverändert). */
export function normalizeKeyframes(map: KeyframeMap) {
  for (const prop of ANIM_PROPS) {
    const arr = map[prop];
    if (!arr) continue;
    const ok = arr.filter((k) => k && Number.isFinite(k.t) && Number.isFinite(k.v));
    for (const k of ok) {
      if (!EASES.includes(k.ease)) k.ease = 'linear';
      if (k.interpolation !== undefined && !INTERPOLATIONS.includes(k.interpolation)) delete k.interpolation;
      if (k.interpolation === 'bezier') k.bezier = clampBezier(k.bezier);
      else delete k.bezier;
    }
    ok.sort((a, b) => a.t - b.t);
    if (ok.length) map[prop] = ok;
    else delete map[prop];
  }
}

export type { BezierPoints };
