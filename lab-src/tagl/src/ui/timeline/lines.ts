/** Wertelinien in den Clips (Gummiband): Pegel bei Ton, Deckkraft bei Bildern. Lage und Rechenregeln, rein. */
import { applyEase, evalKeyframes, interpolationOf } from '../../model/keyframes';
import { clampGain, fmtDb, gainToHeight, heightToGain } from '../../model/level';
import { clampTrackGain } from '../../model/audioMix';
import type { Clip, Keyframe } from '../../model/types';

export type LineProp = 'gain' | 'opacity';

/** Skala und Rechenregeln einer Linie */
export interface LineScale {
  label: string;
  /** Wert → Höhe auf der Linie (0 = unten, 1 = oben) und zurück */
  toH: (v: number) => number;
  fromH: (h: number) => number;
  clamp: (v: number) => number;
  fmt: (v: number) => string;
  /** Wert `v` so mitziehen, wie sich `base` zu `to` ändert (Pegel: gleich viele dB, Deckkraft: gleicher Abstand) */
  shift: (v: number, base: number, to: number) => number;
}
interface LineSpec extends LineScale {
  get: (c: Clip) => number;
  set: (c: Clip, v: number) => void;
}

const unit = (v: number) => Math.max(0, Math.min(1, v));

export const LINES: Record<LineProp, LineSpec> = {
  gain: {
    label: 'Pegel', toH: gainToHeight, fromH: heightToGain, clamp: clampGain, fmt: (v) => fmtDb(v),
    get: (c) => c.gain, set: (c, v) => void (c.gain = v),
    shift: (v, base, to) => clampGain((Math.max(v, 1e-3) * to) / Math.max(base, 1e-3)),
  },
  opacity: {
    label: 'Deckkraft', toH: unit, fromH: unit, clamp: (v) => Math.round(unit(v) * 100) / 100, fmt: (v) => `${Math.round(v * 100)} %`,
    get: (c) => c.transform.opacity, set: (c, v) => void (c.transform.opacity = v),
    shift: (v, base, to) => Math.round(unit(v + to - base) * 100) / 100,
  },
};

/** Bereich der Linie im Clip: Deckkraft liegt unter der Beschriftung, der Pegel nutzt die volle Höhe wie die Wellenform */
export function lineBox(prop: LineProp, h: number): { top: number; h: number } {
  if (prop === 'gain') return { top: 0, h };
  const top = h > 44 ? 18 : 5;
  return { top, h: Math.max(8, h - top - 5) };
}

/** Pegelautomation einer Spur: dieselbe Skala wie beim Clip-Pegel, Obergrenze +6 dB */
export const TRACK_LINE: LineScale = {
  label: 'Spur-Pegel', toH: gainToHeight, fromH: heightToGain, clamp: clampTrackGain, fmt: (v) => fmtDb(v),
  shift: (v, base, to) => clampTrackGain((Math.max(v, 1e-3) * to) / Math.max(base, 1e-3)),
};

/**
 * Linienzug als Punkte (Zeit, Wert) von `from` bis `to`. Zwischen den Keyframes wird abgetastet, bei bekanntem Zoom (`ppf`) etwa
 * alle sechs Pixel; nur gerade Abschnitte einer geraden Skala (`straight`: Deckkraft) brauchen das nicht. Beim Pegel folgt die
 * Höhe dem Wert nicht geradlinig: so liegt die Linie überall dort, wo er wirklich ist. Sprünge sind senkrecht.
 */
export function curvePoints(list: readonly Keyframe[], base: number, from: number, to: number, opts: { ppf?: number; straight?: boolean } = {}): [number, number][] {
  if (!list.length) return [[from, base], [to, base]];
  const out: [number, number][] = [[from, evalKeyframes(list, from, base)]];
  list.forEach((k, i) => {
    const n = list[i + 1];
    if (k.t >= from && k.t <= to) out.push([k.t, k.v]);
    if (!n || n.t <= from || k.t >= to || n.v === k.v) return;
    const kind = interpolationOf(k);
    if (kind === 'hold') {
      if (n.t <= to) out.push([n.t, k.v]);
      return;
    }
    if (kind === 'linear' && opts.straight) return;
    const a = Math.max(from, k.t);
    const b = Math.min(to, n.t);
    const steps = opts.ppf === undefined ? 12 : Math.max(2, Math.min(200, Math.ceil(((b - a) * opts.ppf) / 6)));
    for (let j = 1; j < steps; j++) {
      const t = a + ((b - a) * j) / steps;
      out.push([t, k.v + (n.v - k.v) * applyEase(k, (t - k.t) / (n.t - k.t))]);
    }
  });
  out.push([to, evalKeyframes(list, to, base)]);
  return out;
}
/** Linienzug eines Clips */
export const linePoints = (c: Clip, prop: LineProp, ppf?: number) => curvePoints(c.keyframes[prop] ?? [], LINES[prop].get(c), 0, c.duration, { ppf, straight: prop === 'opacity' });
/** Linienzug als SVG-Pfad; `y` rechnet einen Wert in Pixel um, x beginnt bei `from` */
export const curvePath = (pts: readonly [number, number][], ppf: number, y: (v: number) => number, from = 0) => pts.map(([t, v], i) => `${i ? 'L' : 'M'}${((t - from) * ppf).toFixed(1)} ${y(v).toFixed(1)}`).join('');
