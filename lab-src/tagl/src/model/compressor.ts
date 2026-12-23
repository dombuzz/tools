/**
 * Kanal-Kompressor, rein rechnerisch (Umsetzung im Audiographen: engine/dsp.ts).
 *
 * Er wird mit dem DynamicsCompressorNode des Browsers gerechnet. Der hebt sein Signal von sich aus an, je nach Schwelle und
 * Verhältnis bis über 30 dB. `autoMakeup` rechnet diese Anhebung nach derselben Kennlinie aus, damit die Kette sie wieder
 * abziehen kann: Unterhalb der Schwelle bleibt der Ton unverändert, und lauter macht nur der Regler «Makeup».
 */
import type { TrackCompressor } from './types';

/** Knie in dB oberhalb der Schwelle; fest, damit fünf Regler genügen */
export const COMP_KNEE_DB = 6;
export const COMP_RANGE = {
  threshold: [-60, 0],
  ratio: [1, 20],
  attack: [0.001, 0.2],
  release: [0.02, 1],
  makeup: [0, 24],
} as const satisfies Record<keyof TrackCompressor, readonly [number, number]>;

/** Neutral: Bei Schwelle 0 dB greift er nie ein. Die übrigen Werte passen für Sprache, sobald die Schwelle sinkt. */
export const DEFAULT_COMPRESSOR: Readonly<TrackCompressor> = { threshold: 0, ratio: 3, attack: 0.01, release: 0.2, makeup: 0 };

const KEYS = Object.keys(COMP_RANGE) as (keyof TrackCompressor)[];

/** Vollständige, geklemmte Werte; Fehlendes und Ungültiges wird Standard. */
export function normalizeCompressor(c: Partial<TrackCompressor> | null | undefined): TrackCompressor {
  const out = { ...DEFAULT_COMPRESSOR };
  for (const k of KEYS) {
    const v = c?.[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.min(COMP_RANGE[k][1], Math.max(COMP_RANGE[k][0], v));
  }
  return out;
}

/** Wie `normalizeCompressor`; undefined, wenn alles auf Standard steht (dann wird nichts gespeichert). */
export function compactCompressor(c: unknown): TrackCompressor | undefined {
  if (!c || typeof c !== 'object') return undefined;
  const n = normalizeCompressor(c as Partial<TrackCompressor>);
  return KEYS.some((k) => n[k] !== DEFAULT_COMPRESSOR[k]) ? n : undefined;
}

/** Kann er überhaupt eingreifen? Sonst umgeht ihn die Kette. */
export const isCompressing = (c: Pick<TrackCompressor, 'threshold' | 'ratio'> | undefined): boolean => !!c && c.threshold < 0 && c.ratio > 1;

/* ------------------------------------------------------------------ Kennlinie */

const lin = (db: number) => 10 ** (db / 20);
const dB = (g: number) => 20 * Math.log10(g);

/** Statische Kennlinie des DynamicsCompressorNode ohne seine Anhebung: Eingangsamplitude → Ausgangsamplitude. */
export function compressorCurve(threshold: number, ratio: number, knee: number = COMP_KNEE_DB): (x: number) => number {
  const lt = lin(threshold);
  // Knie: Exponentialkurve, die mit Steigung 1 an der Schwelle beginnt und am Ende des Knies (in dB) die Steigung 1/ratio hat
  const bend = (x: number, k: number) => lt + (1 - Math.exp(-k * (x - lt))) / k;
  const end = lin(threshold + knee);
  let lo = 0.1;
  let hi = 10_000;
  let k = 5;
  for (let i = 0; i < 15; i++) {
    const slope = (dB(bend(end * 1.001, k)) - dB(bend(end, k))) / dB(1.001);
    if (slope < 1 / ratio) hi = k;
    else lo = k;
    k = Math.sqrt(lo * hi);
  }
  const endDb = dB(bend(end, k));
  return (x) => (x < lt ? x : x < end ? bend(x, k) : lin(endDb + (dB(x) - threshold - knee) / ratio));
}

/** Anhebung (linear), die der Browser selbst zugibt: (1 / Verstärkung bei Vollaussteuerung)^0,6 laut Web-Audio-Spezifikation */
export const autoMakeup = (threshold: number, ratio: number, knee: number = COMP_KNEE_DB): number => (1 / compressorCurve(threshold, ratio, knee)(1)) ** 0.6;
