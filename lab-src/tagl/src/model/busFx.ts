/**
 * Effekte eines Aux-Busses, rein rechnerisch (Umsetzung im Audiographen: engine/busFx.ts).
 *
 * Sie liegen hintereinander: 3-Band-EQ → Echo → Hall. Echo und Hall haben je einen Regler «Mix», der vom Original (0) zum reinen
 * Effekt (1) überblendet. Neutral stehen EQ und beide Mix auf 0, dann geht der Bus unverändert durch.
 */
import { EQ_RANGE_DB, paramSet } from './params';
import type { BusFx } from './types';

export const BUS_FX_RANGE = {
  lowGainDb: [-EQ_RANGE_DB, EQ_RANGE_DB],
  midGainDb: [-EQ_RANGE_DB, EQ_RANGE_DB],
  highGainDb: [-EQ_RANGE_DB, EQ_RANGE_DB],
  echoTime: [0.03, 1],
  echoFeedback: [0, 0.8],
  echoMix: [0, 1],
  reverbTime: [0.3, 5],
  reverbTone: [1000, 10_000],
  reverbMix: [0, 1],
} as const satisfies Record<keyof BusFx, readonly [number, number]>;

export const DEFAULT_BUS_FX: Readonly<BusFx> = {
  lowGainDb: 0, midGainDb: 0, highGainDb: 0,
  echoTime: 0.3, echoFeedback: 0.35, echoMix: 0,
  reverbTime: 1.6, reverbTone: 5000, reverbMix: 0,
};

export const { normalize: normalizeBusFx, compact: compactBusFx, patch: patchBusFx } = paramSet<BusFx>(BUS_FX_RANGE, DEFAULT_BUS_FX);

/** Ändert der Bus den Ton überhaupt? Sonst umgeht ihn die Kette. */
export const isBusFxActive = (fx: BusFx | undefined): boolean => !!fx && !!(fx.lowGainDb || fx.midGainDb || fx.highGainDb || fx.echoMix || fx.reverbMix);

/** Anteile von Original und Effekt bei gleicher Leistung: In der Mitte sind beide 3 dB leiser. */
export const mixGains = (mix: number): { dry: number; wet: number } =>
  mix <= 0 ? { dry: 1, wet: 0 } : mix >= 1 ? { dry: 0, wet: 1 } : { dry: Math.cos((mix * Math.PI) / 2), wet: Math.sin((mix * Math.PI) / 2) };

/* ---------------------------------------------------------------------- Echo */

const FLOOR = 0.001; // −60 dB
/** So viele Wiederholungen, bis die nächste unter −60 dB läge */
export const echoRepeats = (feedback: number): number => (feedback <= FLOOR ? 1 : 1 + Math.floor(Math.log(FLOOR) / Math.log(feedback) + 1e-9));
/** So weit springen die Wiederholungen nach links und rechts (0 = Mitte, 1 = ganz aussen) */
export const ECHO_SPREAD = 0.6;
/** Der StereoPanner macht Mono-Material lauter, je weiter er dreht; damit bleibt jede Wiederholung gleich laut */
export const ECHO_LEVEL = 1 / Math.sqrt(1 + Math.sin((ECHO_SPREAD * Math.PI) / 2));

/* ---------------------------------------------------------------------- Hall */

/** Unterhalb davon (Hz) klingt der Hall nicht mit, sonst dröhnt er */
export const REVERB_LOW_CUT = 120;
const PULSES_PER_S = 2400;
/** Bis der Hall einsetzt (s) */
const preDelay = (time: number) => 0.01 + 0.004 * time;
/** Länge der Impulsantwort (s): bis −60 dB und ein Zehntel zum Ausblenden */
export const reverbSeconds = (time: number): number => preDelay(time) + time * 1.1;

/** kleine Pseudozufallsfolge, überall dieselbe */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/**
 * Impulsantwort des Halls, links und rechts: dichte, zufällig verteilte Pulse, die mit der Nachhallzeit leiser und dumpfer werden.
 *
 * Lage und Form der Pulse sind in Sekunden festgelegt und werden erst zum Schluss abgetastet. Darum klingt der Hall bei der Rate der
 * Wiedergabe (oft 44,1 kHz) gleich wie bei jener des Exports (48 kHz). Im Klangbereich ist er gleich laut wie sein Eingang.
 */
export function reverbImpulse(rate: number, time: number, tone: number): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const length = Math.ceil(reverbSeconds(time) * rate);
  const start = preDelay(time);
  const rise = 0.008 + 0.01 * time;
  const pulses = Math.floor(time * 1.1 * PULSES_PER_S);
  const channel = (seed: number) => {
    const out = new Float32Array(length);
    const rnd = random(seed);
    let energy = 0;
    for (let i = 0; i < pulses; i++) {
      const t = (i + rnd()) / PULSES_PER_S;
      const sign = rnd() < 0.5 ? -1 : 1;
      const env = (1 - Math.exp(-t / rise)) * 10 ** ((-3 * t) / time) * (t > time ? Math.cos(((t / time - 1) / 0.1) * (Math.PI / 2)) : 1);
      energy += env * env;
      // Gauss-Puls mit Fläche 1: tiefe Frequenzen unverändert, −3 dB bei der Grenzfrequenz, die mit der Zeit sinkt
      const sigma = (0.1325 / (tone * Math.exp((-1.2 * t) / time))) * rate;
      const centre = (start + t) * rate;
      const from = Math.max(0, Math.ceil(centre - 4 * sigma));
      const to = Math.min(length - 1, Math.floor(centre + 4 * sigma));
      const x = (from - centre) / sigma;
      let g = ((sign * env) / (sigma * Math.sqrt(2 * Math.PI))) * Math.exp((-x * x) / 2);
      let step = Math.exp(-x / sigma - 1 / (2 * sigma * sigma));
      const bend = Math.exp(-1 / (sigma * sigma));
      for (let k = from; k <= to; k++) {
        out[k] += g;
        g *= step;
        step *= bend;
      }
    }
    const norm = 1 / Math.sqrt(energy);
    for (let k = 0; k < length; k++) out[k] *= norm;
    return out;
  };
  return [channel(1), channel(2)];
}

/** So lange (s) klingen Echo und Hall nach dem letzten Ton nach */
export const busFxTail = (fx: BusFx | undefined): number =>
  !fx ? 0 : (fx.echoMix > 0 ? fx.echoTime * echoRepeats(fx.echoFeedback) : 0) + (fx.reverbMix > 0 ? reverbSeconds(fx.reverbTime) : 0);
