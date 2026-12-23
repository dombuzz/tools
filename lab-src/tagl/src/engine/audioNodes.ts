/** Kleine Bausteine des Audiographen, gemeinsam für Kanalzüge (dsp.ts) und Bus-Effekte (busFx.ts). */
import type { TrackEq } from '../model/types';

/** Zeitkonstante für klickfreie Parameteränderungen im Live-Betrieb (s) */
const SMOOTH_S = 0.015;

/** Wert setzen: geglättet ab `at` oder sofort. Was noch bevorstand, gilt nicht mehr. */
export function setParam(ctx: BaseAudioContext, p: AudioParam, v: number, smooth: boolean, at = ctx.currentTime, tau = SMOOTH_S) {
  p.cancelScheduledValues(ctx.currentTime);
  if (smooth || at > ctx.currentTime) p.setTargetAtTime(v, at, tau);
  else p.value = v;
}
/** Nächster Beginn eines Rechenblocks (128 Werte): Was hier gesetzt wird, gilt in allen Knoten ab demselben Sample */
export const nextBlock = (ctx: BaseAudioContext) => (Math.ceil(((ctx.currentTime + 0.01) * ctx.sampleRate) / 128) * 128 - 0.5) / ctx.sampleRate;

export function disconnectAll(nodes: (AudioNode | null | undefined)[]) {
  for (const n of nodes) {
    try {
      n?.disconnect();
    } catch {
      /* schon getrennt */
    }
  }
}

/** Immer zwei Kanäle: Mono wird verdoppelt, und am Ende eines Clips schaltet der Knoten nicht um */
export function stereo<T extends AudioNode>(g: T): T {
  g.channelCount = 2;
  g.channelCountMode = 'explicit';
  g.channelInterpretation = 'speakers';
  return g;
}
export function gainNode(ctx: BaseAudioContext, value: number): GainNode {
  const g = ctx.createGain();
  g.gain.value = value;
  return g;
}

export const EQ_BANDS = {
  low: { type: 'lowshelf' as const, frequency: 120, q: 0.707 },
  mid: { type: 'peaking' as const, frequency: 1000, q: 0.9 },
  high: { type: 'highshelf' as const, frequency: 8000, q: 0.707 },
};
export interface EqNodes {
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
}
/** Drei Bänder hintereinander, `low` ist der Eingang und `high` der Ausgang; neutral, bis `setEq` sie einstellt */
export function createEq(ctx: BaseAudioContext): EqNodes {
  const mk = (b: (typeof EQ_BANDS)[keyof typeof EQ_BANDS]) => {
    const f = ctx.createBiquadFilter();
    f.type = b.type;
    f.frequency.value = b.frequency;
    f.Q.value = b.q;
    f.gain.value = 0;
    return f;
  };
  const eq = { low: mk(EQ_BANDS.low), mid: mk(EQ_BANDS.mid), high: mk(EQ_BANDS.high) };
  eq.low.connect(eq.mid).connect(eq.high);
  return eq;
}
export function setEq(ctx: BaseAudioContext, eq: EqNodes, v: TrackEq, smooth: boolean, at?: number) {
  setParam(ctx, eq.low.gain, v.lowGainDb, smooth, at);
  setParam(ctx, eq.mid.gain, v.midGainDb, smooth, at);
  setParam(ctx, eq.high.gain, v.highGainDb, smooth, at);
}
