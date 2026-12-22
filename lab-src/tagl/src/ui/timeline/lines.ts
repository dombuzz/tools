/** Wertelinien in den Clips (Gummiband): Pegel bei Ton, Deckkraft bei Bildern. Lage und Rechenregeln, rein. */
import { applyEase, evalKeyframes, interpolationOf } from '../../model/keyframes';
import { clampGain, fmtDb, gainToHeight, heightToGain } from '../../model/level';
import type { Clip } from '../../model/types';

export type LineProp = 'gain' | 'opacity';

interface LineSpec {
  label: string;
  /** Wert → Höhe auf der Linie (0 = unten, 1 = oben) und zurück */
  toH: (v: number) => number;
  fromH: (h: number) => number;
  clamp: (v: number) => number;
  fmt: (v: number) => string;
  get: (c: Clip) => number;
  set: (c: Clip, v: number) => void;
  /** Wert `v` so mitziehen, wie sich `base` zu `to` ändert (Pegel: gleich viele dB, Deckkraft: gleicher Abstand) */
  shift: (v: number, base: number, to: number) => number;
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

/** Linienzug: Punkte (Frame im Clip, Wert); gekrümmte Abschnitte werden abgetastet, Sprünge senkrecht gezeichnet */
export function linePoints(c: Clip, prop: LineProp): [number, number][] {
  const list = c.keyframes[prop] ?? [];
  const base = LINES[prop].get(c);
  if (!list.length) return [[0, base], [c.duration, base]];
  const out: [number, number][] = [[0, evalKeyframes(list, 0, base)]];
  list.forEach((k, i) => {
    out.push([k.t, k.v]);
    const n = list[i + 1];
    if (!n) return;
    const kind = interpolationOf(k);
    if (kind === 'hold') out.push([n.t, k.v]);
    else if (kind !== 'linear') for (let j = 1; j < 12; j++) out.push([k.t + ((n.t - k.t) * j) / 12, k.v + (n.v - k.v) * applyEase(k, j / 12)]);
  });
  out.push([c.duration, list[list.length - 1].v]);
  return out;
}
