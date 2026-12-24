/**
 * Nachgebaute Web-Audio-Umgebung, die wirklich Samples rechnet: genug für den Mischgraphen ohne Echo und Hall. Der Export läuft darin wie im
 * Browser; bei der Wiedergabe stellt der Test die Uhr und liest danach ab, was herausgekommen wäre.
 *
 * Vereinfacht: Der DynamicsCompressor verzögert um seine 6 ms und folgt ohne Ansprechzeit der Kennlinie, der Equalizer wirkt breitbandig.
 */
import { autoMakeup, compressorCurve } from '../../model/compressor';

type Stereo = [Float64Array, Float64Array];
interface Event {
  kind: 'set' | 'ramp' | 'target';
  v: number;
  t: number;
  tau: number;
}
class Param {
  private events: Event[] = [];
  constructor(private ctx: Context, private base: number) {}
  private add(e: Event) {
    const i = this.events.findIndex((x) => x.t > e.t);
    this.events.splice(i < 0 ? this.events.length : i, 0, e);
    return this;
  }
  get value() {
    return this.at(this.ctx.currentTime);
  }
  set value(v: number) {
    if (!this.events.length && !this.ctx.currentTime) this.base = v;
    else this.setValueAtTime(v, this.ctx.currentTime);
  }
  setValueAtTime = (v: number, t: number) => this.add({ kind: 'set', v, t, tau: 0 });
  linearRampToValueAtTime = (v: number, t: number) => {
    if (!this.events.length) this.setValueAtTime(this.base, this.ctx.currentTime);
    return this.add({ kind: 'ramp', v, t, tau: 0 });
  };
  setTargetAtTime = (v: number, t: number, tau: number) => this.add({ kind: 'target', v, t, tau });
  cancelScheduledValues = (t: number) => {
    this.events = this.events.filter((e) => e.t < t);
    return this;
  };
  /** Wert in jedem Sample von 0 bis n; null = überall `base` */
  curve(n: number, rate: number): Float64Array | null {
    if (!this.events.length) return null;
    const out = new Float64Array(n);
    let v = this.base; // Wert nach dem letzten Ereignis
    let from: Event | null = null;
    let i = 0;
    const upTo = (end: number, value: (t: number) => number) => {
      for (; i < n && i / rate < end - 1e-12; i++) out[i] = value(i / rate);
    };
    const free = (t: number) => (from?.kind === 'target' ? from.v + (v - from.v) * Math.exp(-(t - from.t) / from.tau) : v);
    let t0 = 0;
    for (const e of this.events) {
      if (e.kind === 'ramp') {
        const v0 = free(t0);
        upTo(e.t, (t) => v0 + ((e.v - v0) * (t - t0)) / (e.t - t0));
        v = e.v;
        from = null;
      } else {
        upTo(e.t, free);
        v = e.kind === 'set' ? e.v : free(e.t);
        from = e;
      }
      t0 = e.t;
    }
    upTo(Infinity, free);
    return out;
  }
  at(t: number): number {
    // auf der Stelle ausgerechnet, ohne den ganzen Verlauf
    let v = this.base;
    let from: Event | null = null;
    let t0 = 0;
    const free = (x: number) => (from?.kind === 'target' ? from.v + (v - from.v) * Math.exp(-(x - from.t) / from.tau) : v);
    for (const e of this.events) {
      if (e.t > t) return e.kind === 'ramp' ? free(t0) + ((e.v - free(t0)) * (t - t0)) / (e.t - t0) : free(t);
      v = e.kind === 'target' ? free(e.t) : e.v;
      from = e.kind === 'target' ? e : null;
      t0 = e.t;
    }
    return free(t);
  }
}

export class Buffer {
  readonly data: Float32Array[];
  constructor(readonly numberOfChannels: number, readonly length: number, readonly sampleRate: number) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  get duration() {
    return this.length / this.sampleRate;
  }
  getChannelData = (c: number) => this.data[c];
  copyToChannel = (d: Float32Array, c: number) => this.data[c].set(d.subarray(0, this.length));
}

class Node {
  channelCount = 2;
  channelCountMode = 'max';
  channelInterpretation = 'speakers';
  type = '';
  fftSize = 0;
  smoothingTimeConstant = 0;
  reduction = 0;
  onended: (() => void) | null = null;
  buffer: Buffer | null = null;
  /** Verbindungen auf diesen Knoten, mit der Zeit, in der sie bestehen */
  private inputs: { node: Node; from: number; until: number }[] = [];
  private outs: Node[] = [];
  private begin = Infinity;
  private offset = 0;
  private play = Infinity;
  private halt = Infinity;
  constructor(readonly kind: string, private ctx: Context, private params: Record<string, Param> = {}) {
    Object.assign(this, params);
  }
  connect(n: Node) {
    n.inputs.push({ node: this, from: this.ctx.currentTime, until: Infinity });
    this.outs.push(n);
    return n;
  }
  disconnect(to?: Node) {
    for (const o of to ? [to] : this.outs) for (const c of o.inputs) if (c.node === this && c.until === Infinity) c.until = this.ctx.currentTime;
    this.outs = to ? this.outs.filter((o) => o !== to) : [];
  }
  start(when = 0, offset = 0, duration = Infinity) {
    this.begin = Math.max(when, this.ctx.currentTime);
    this.offset = offset;
    this.play = duration;
  }
  stop(when = 0) {
    this.halt = Math.max(when, this.ctx.currentTime);
  }

  /** Ausgang über die ganze Länge; `done` = schon gerechnete Knoten */
  render(n: number, done: Map<Node, Stereo | null>): Stereo | null {
    if (done.has(this)) return done.get(this)!;
    const out = this.kind === 'source' ? this.play1(n) : this.process(this.sum(n, done), n);
    done.set(this, out);
    return out;
  }
  private sum(n: number, done: Map<Node, Stereo | null>): Stereo | null {
    let out: Stereo | null = null;
    const rate = this.ctx.sampleRate;
    const only = this.inputs.length === 1 && !this.inputs[0].from && this.inputs[0].until === Infinity;
    for (const { node, from, until } of this.inputs) {
      const x = node.render(n, done);
      if (!x) continue;
      if (only) return x;
      const [a, b] = [Math.ceil(from * rate - 1e-6), Math.min(n, until === Infinity ? n : Math.ceil(until * rate - 1e-6))];
      out ??= [new Float64Array(n), new Float64Array(n)];
      for (const c of [0, 1]) for (let i = Math.max(0, a); i < b; i++) out[c][i] += x[c][i];
    }
    return out;
  }
  private process(x: Stereo | null, n: number): Stereo | null {
    if (!x) return null;
    const rate = this.ctx.sampleRate;
    const times = (g: Float64Array | null, k: number): Stereo => {
      if (!g && k === 1) return x;
      return [0, 1].map((c) => {
        const y = new Float64Array(n);
        for (let i = 0; i < n; i++) y[i] = x[c][i] * (g ? g[i] : k);
        return y;
      }) as Stereo;
    };
    const late = (d: number): Stereo => [0, 1].map((c) => {
      const y = new Float64Array(n);
      y.set(x[c].subarray(0, Math.max(0, n - d)), d);
      return y;
    }) as Stereo;
    const q = (k: string) => this.params[k].value;
    switch (this.kind) {
      case 'gain': return times(this.params.gain.curve(n, rate), this.params.gain.at(0));
      case 'biquad': return times(null, 10 ** (q('gain') / 20));
      case 'panner': {
        const p = q('pan');
        if (!p) return x;
        const a = ((p <= 0 ? p + 1 : p) * Math.PI) / 2;
        const [l, r] = x;
        return p <= 0 ? [l.map((v, i) => v + r[i] * Math.cos(a)), r.map((v) => v * Math.sin(a))] : [l.map((v) => v * Math.cos(a)), r.map((v, i) => v + l[i] * Math.sin(a))];
      }
      case 'delay': return late(Math.round(q('delayTime') * rate));
      case 'comp': {
        const [threshold, ratio, knee] = ['threshold', 'ratio', 'knee'].map(q);
        const curve = compressorCurve(threshold, ratio, knee);
        const make = autoMakeup(threshold, ratio, knee);
        const y = late(Math.trunc(0.006 * rate));
        for (let i = 0; i < n; i++) {
          const m = Math.max(Math.abs(y[0][i]), Math.abs(y[1][i]));
          const g = make * (m > 1e-9 ? curve(m) / m : 1);
          y[0][i] *= g;
          y[1][i] *= g;
        }
        return y;
      }
      case 'convolver': case 'const': return null;
      default: return x;
    }
  }
  /** Puffer abspielen: auf den Bruchteil eines Samples genau, dazwischen linear wie im Browser */
  private play1(n: number): Stereo | null {
    const b = this.buffer;
    if (!b || this.begin === Infinity) return null;
    const rate = this.ctx.sampleRate;
    const step = (this.params.playbackRate.value * b.sampleRate) / rate;
    const out: Stereo = [new Float64Array(n), new Float64Array(n)];
    const first = Math.ceil(this.begin * rate - 1e-6);
    const p0 = this.offset * b.sampleRate + (first - this.begin * rate) * step;
    const last = Math.min(n, Math.ceil(this.halt * rate - 1e-6));
    const end = Math.min(b.length, (this.offset + this.play) * b.sampleRate - 1e-6);
    for (let i = first; i < last; i++) {
      const p = p0 + (i - first) * step;
      if (p >= end) break;
      const near = Math.round(p);
      const whole = Math.abs(p - near) < 1e-4;
      const k = whole ? near : Math.floor(p);
      const f = whole ? 0 : p - k;
      for (const c of [0, 1]) {
        const d = b.data[Math.min(c, b.numberOfChannels - 1)];
        out[c][i] = (d[k] ?? 0) + (f ? f * ((d[k + 1] ?? 0) - (d[k] ?? 0)) : 0);
      }
    }
    return out;
  }
}

/** Beides zugleich: AudioContext (Uhr über `currentTime`) und OfflineAudioContext */
export class Context {
  currentTime = 0;
  state = 'running';
  readonly destination: Node;
  /** Inhalt einer Datei für `decodeAudioData`; der Test füllt ihn */
  static decode: (file: ArrayBuffer) => Buffer | null = () => null;
  readonly length: number;
  readonly sampleRate: number;
  constructor(channels?: number | object, length = 0, sampleRate = 48_000) {
    this.length = typeof channels === 'number' ? length : 0;
    this.sampleRate = sampleRate;
    this.destination = new Node('dest', this);
  }
  private p = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, new Param(this, v)]));
  createGain = () => new Node('gain', this, this.p({ gain: 1 }));
  createBiquadFilter = () => new Node('biquad', this, this.p({ frequency: 350, Q: 1, gain: 0 }));
  createStereoPanner = () => new Node('panner', this, this.p({ pan: 0 }));
  createDelay = () => new Node('delay', this, this.p({ delayTime: 0 }));
  createConvolver = () => new Node('convolver', this);
  createDynamicsCompressor = () => new Node('comp', this, this.p({ threshold: -24, knee: 30, ratio: 12, attack: 0.003, release: 0.25 }));
  createConstantSource = () => new Node('const', this, this.p({ offset: 1 }));
  createBufferSource = () => new Node('source', this, this.p({ playbackRate: 1 }));
  createChannelSplitter = () => new Node('splitter', this);
  createAnalyser = () => new Node('analyser', this);
  createMediaStreamDestination = () => new Node('stream', this);
  createBuffer = (channels: number, length: number, rate: number) => new Buffer(channels, length, rate);
  decodeAudioData = async (file: ArrayBuffer) => {
    const b = Context.decode(file);
    if (!b) throw new Error('nicht lesbar');
    return b;
  };
  resume = async () => {};
  /** Was am Ausgang ankommt, vom Anfang der Uhr an */
  render(samples: number): Stereo {
    return this.destination.render(samples, new Map()) ?? [new Float64Array(samples), new Float64Array(samples)];
  }
  startRendering = async () => {
    const out = new Buffer(2, this.length, this.sampleRate);
    this.render(this.length).forEach((d, c) => out.data[c].set(d));
    return out;
  };
}
