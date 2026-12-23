/**
 * Nachgebauter AudioContext: zeichnet Knoten, Verbindungen und Parameter-Abläufe auf und rechnet sie für Gleichspannung durch. So lässt
 * sich der Mischgraph ohne Browser prüfen.
 */
import type { Project } from '../../model/types';
import { autoMakeup, compressorCurve } from '../../model/compressor';
import { MixGraph } from '../dsp';

type Ev = { kind: 'set' | 'target'; v: number; t: number; tau: number };
export class Param {
  private events: Ev[] = [];
  constructor(private ctx: Ctx, private base: number) {}
  private add(e: Ev) {
    const i = this.events.findIndex((x) => x.t > e.t);
    this.events.splice(i < 0 ? this.events.length : i, 0, e);
  }
  get value() {
    return this.at(this.ctx.currentTime);
  }
  /** wie im Browser: gilt sofort als Grundwert und als Ereignis zur jetzigen Zeit */
  set value(v: number) {
    this.base = v;
    this.setValueAtTime(v, this.ctx.currentTime);
  }
  setValueAtTime(v: number, t: number) {
    this.add({ kind: 'set', v, t, tau: 0 });
  }
  setTargetAtTime(v: number, t: number, tau: number) {
    this.add({ kind: 'target', v, t, tau });
  }
  cancelScheduledValues(t: number) {
    this.events = this.events.filter((e) => e.t < t);
  }
  at(t: number): number {
    let v = this.base;
    let run: Ev | null = null;
    const until = (to: number) => (run ? run.v + (v - run.v) * Math.exp(-(to - run.t) / run.tau) : v);
    for (const e of this.events) {
      if (e.t > t) break;
      v = until(e.t);
      run = null;
      if (e.kind === 'set') v = e.v;
      else run = e;
    }
    return until(t);
  }
}

export type LR = [number, number];
export class Node {
  inputs: Node[] = [];
  outs: Node[] = [];
  channelCount = 2;
  channelCountMode = 'max';
  channelInterpretation = 'speakers';
  /** nur Faltung */
  buffer: Buf | null = null;
  normalize = true;
  constructor(public kind: string, public ctx: Ctx, public params: Record<string, Param> = {}) {
    Object.assign(this, params);
    ctx.nodes.push(this);
  }
  connect(n: Node) {
    n.inputs.push(this);
    this.outs.push(n);
    return n;
  }
  disconnect() {
    for (const o of this.outs) o.inputs = o.inputs.filter((x) => x !== this);
    this.outs = [];
  }
  start() {}
  stop() {}
  /** Ausgang bei Gleichspannung zur Zeit t; `feed` = Quellen, `done` = in diesem Durchgang schon gerechnet */
  dc(t: number, feed: Map<Node, LR>, done = new Map<Node, LR>()): LR {
    let out = done.get(this);
    if (!out) done.set(this, (out = this.calc(t, feed, done)));
    return out;
  }
  private calc(t: number, feed: Map<Node, LR>, done: Map<Node, LR>): LR {
    const own = feed.get(this) ?? [0, 0];
    const [l, r] = this.inputs.reduce<LR>((s, n) => { const x = n.dc(t, feed, done); return [s[0] + x[0], s[1] + x[1]]; }, own);
    const q = (k: string) => this.params[k].at(t);
    const times = (g: number): LR => [l * g, r * g];
    switch (this.kind) {
      case 'gain': return times(q('gain'));
      case 'biquad': return times(10 ** (q('gain') / 20)); // für den Vergleich genügt eine breitbandige Wirkung je Band
      case 'panner': {
        const p = q('pan');
        const a = ((p <= 0 ? p + 1 : p) * Math.PI) / 2;
        return p <= 0 ? [l + r * Math.cos(a), r * Math.sin(a)] : [l * Math.cos(a), r + l * Math.sin(a)];
      }
      case 'comp': {
        const x = Math.max(Math.abs(l), Math.abs(r));
        return x ? times((compressorCurve(q('threshold'), q('ratio'), q('knee'))(x) / x) * autoMakeup(q('threshold'), q('ratio'), q('knee'))) : [l, r];
      }
      case 'const': return [0, 0];
      case 'convolver': return this.buffer ? [l * this.buffer.sum(0), r * this.buffer.sum(1)] : [0, 0];
      default: return [l, r];
    }
  }
  /** Laufzeiten (Samples) aller hörbaren Wege von `from` hierher */
  delays(from: Node, t: number): number[] {
    if (this === from) return [0];
    if (this.kind === 'gain' && Math.abs(this.params.gain.at(t)) < 1e-6) return [];
    const own = this.kind === 'delay' ? this.params.delayTime.at(t) * this.ctx.sampleRate : this.kind === 'comp' ? Math.trunc(0.006 * this.ctx.sampleRate) : 0;
    return this.inputs.flatMap((n) => n.delays(from, t)).map((d) => d + own);
  }
}
export class Buf {
  private data: Float32Array[];
  constructor(public numberOfChannels: number, public length: number, public sampleRate: number) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  get duration() {
    return this.length / this.sampleRate;
  }
  copyToChannel(d: Float32Array, c: number) {
    this.data[c].set(d);
  }
  getChannelData = (c: number) => this.data[c];
  sum = (c: number) => this.data[c].reduce((a, b) => a + b, 0);
}
export class Ctx {
  currentTime = 0;
  nodes: Node[] = [];
  destination: Node;
  constructor(public sampleRate = 48_000) {
    this.destination = new Node('dest', this);
  }
  private p = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, new Param(this, v)]));
  createGain = () => new Node('gain', this, this.p({ gain: 1 }));
  createBiquadFilter = () => new Node('biquad', this, this.p({ frequency: 350, Q: 1, gain: 0 }));
  createStereoPanner = () => new Node('panner', this, this.p({ pan: 0 }));
  createDelay = (max = 1) => {
    const n = new Node('delay', this, this.p({ delayTime: 0 }));
    const { delayTime } = n.params;
    const at = delayTime.at.bind(delayTime);
    delayTime.at = (t) => Math.min(max, at(t)); // länger als bestellt geht nicht
    return n;
  };
  createConvolver = () => new Node('convolver', this);
  createBuffer = (channels: number, length: number, rate: number) => new Buf(channels, length, rate);
  createDynamicsCompressor = () => new Node('comp', this, this.p({ threshold: -24, knee: 30, ratio: 12, attack: 0.003, release: 0.25 }));
  createConstantSource = () => new Node('const', this, this.p({ offset: 1 }));
  createChannelSplitter = () => new Node('splitter', this);
  createAnalyser = () => new Node('analyser', this);
}

/** Mischgraph eines Projekts im Nachbau: `live` wie die Wiedergabe, sonst wie der Export */
export const graphOf = (p: Project, live: boolean, rate = 48_000) => {
  const ctx = new Ctx(rate);
  const mix = new MixGraph(ctx as unknown as BaseAudioContext, ctx.destination as unknown as AudioNode, live);
  mix.sync(p, false);
  return { ctx, mix };
};
export type G = ReturnType<typeof graphOf>;
export const inputOf = (g: G, id: string) => g.mix.channel(id).input as unknown as Node;
/** Pegel am Ausgang, wenn die genannten Spuren mit Gleichspannung gespeist werden */
export const level = (g: G, feed: Record<string, LR>, t = g.ctx.currentTime): LR => g.ctx.destination.dc(t, new Map(Object.entries(feed).map(([id, x]) => [inputOf(g, id), x])));

/** kleine Pseudozufallsfolge */
export const random = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
export const between = (r: () => number, [a, b]: readonly [number, number]) => a + r() * (b - a);
