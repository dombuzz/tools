/**
 * Mischgraph (dsp.ts) mit nachgebautem AudioContext: Knoten, Verbindungen und Parameter-Abläufe werden aufgezeichnet und für
 * Gleichspannung durchgerechnet. So lässt sich ohne Browser prüfen, dass Wiedergabe (viele kleine, geglättete Änderungen) und Export
 * (einmal aufgebaut) auf denselben Pegel kommen und die Kette so verdrahtet ist wie beschrieben.
 */
import { describe, expect, it } from 'vitest';
import { MixGraph, chainLatencyFrames } from '../dsp';
import { BUS_IDS, TRACK_GAIN_MAX, anySolo, effectiveBusGain, sendGainOf } from '../../model/audioMix';
import { COMP_KNEE_DB, COMP_RANGE, autoMakeup, compressorCurve, normalizeCompressor } from '../../model/compressor';
import { createProject } from '../../model/defaults';
import { addTrack, removeTrack, setBus, setMasterGain, setTrackCompressor, setTrackEq, setTrackGain, setTrackPan, setTrackSend, setTrackSolo } from '../../model/ops';
import type { Project, TrackCompressor } from '../../model/types';

/* -------------------------------------------------------- Nachbau */

type Ev = { kind: 'set' | 'target'; v: number; t: number; tau: number };
class Param {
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

type LR = [number, number];
class Node {
  inputs: Node[] = [];
  outs: Node[] = [];
  channelCount = 2;
  channelCountMode = 'max';
  channelInterpretation = 'speakers';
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
  /** Ausgang bei Gleichspannung zur Zeit t; `feed` = Quellen */
  dc(t: number, feed: Map<Node, LR>): LR {
    const own = feed.get(this) ?? [0, 0];
    const [l, r] = this.inputs.reduce<LR>((s, n) => { const x = n.dc(t, feed); return [s[0] + x[0], s[1] + x[1]]; }, own);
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
      default: return [l, r];
    }
  }
  /** Laufzeiten (Samples) aller hörbaren Wege von `from` hierher */
  delays(from: Node, t: number): number[] {
    if (this === from) return [0];
    if (this.kind === 'gain' && Math.abs(this.params.gain.at(t)) < 1e-6) return [];
    const own = this.kind === 'delay' ? Math.round(this.params.delayTime.at(t) * this.ctx.sampleRate) : this.kind === 'comp' ? Math.trunc(0.006 * this.ctx.sampleRate) : 0;
    return this.inputs.flatMap((n) => n.delays(from, t)).map((d) => d + own);
  }
}
class Ctx {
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
  createDelay = () => new Node('delay', this, this.p({ delayTime: 0 }));
  createDynamicsCompressor = () => new Node('comp', this, this.p({ threshold: -24, knee: 30, ratio: 12, attack: 0.003, release: 0.25 }));
  createConstantSource = () => new Node('const', this, this.p({ offset: 1 }));
  createChannelSplitter = () => new Node('splitter', this);
  createAnalyser = () => new Node('analyser', this);
}

const graphOf = (p: Project, live: boolean, rate = 48_000) => {
  const ctx = new Ctx(rate);
  const mix = new MixGraph(ctx as unknown as BaseAudioContext, ctx.destination as unknown as AudioNode, live);
  mix.sync(p, false);
  return { ctx, mix };
};
type G = ReturnType<typeof graphOf>;
const inputOf = (g: G, id: string) => g.mix.channel(id).input as unknown as Node;
const audio = (p: Project) => p.tracks.filter((t) => t.kind === 'audio' || t.kind === 'video');
/** Pegel am Ausgang, wenn die genannten Spuren mit Gleichspannung gespeist werden */
const level = (g: G, feed: Record<string, LR>, t = g.ctx.currentTime): LR => g.ctx.destination.dc(t, new Map(Object.entries(feed).map(([id, x]) => [inputOf(g, id), x])));

/** Dieselbe Kette von Hand gerechnet (EQ wie im Nachbau breitbandig) */
function byHand(p: Project, feed: Record<string, LR>): LR {
  const sum: LR = [0, 0];
  for (const t of audio(p)) {
    let [l, r] = feed[t.id] ?? [0, 0];
    const eq = 10 ** ((t.eq.lowGainDb + t.eq.midGainDb + t.eq.highGainDb) / 20);
    const a = ((t.pan <= 0 ? t.pan + 1 : t.pan) * Math.PI) / 2;
    [l, r] = t.pan <= 0 ? [l + r * Math.cos(a), r * Math.sin(a)] : [l * Math.cos(a), r + l * Math.sin(a)];
    const c = normalizeCompressor(t.compressor);
    const x = Math.max(Math.abs(l), Math.abs(r)) * eq;
    const comp = c.threshold < 0 && c.ratio > 1 && x ? compressorCurve(c.threshold, c.ratio)(x) / x : 1;
    const open = !t.muted && (!anySolo(p) || t.solo);
    const g = eq * comp * 10 ** (c.makeup / 20) * (open ? t.gain : 0);
    const paths = 1 + BUS_IDS.reduce((s, id) => s + sendGainOf(t, id) * effectiveBusGain(p, id), 0);
    sum[0] += l * g * paths;
    sum[1] += r * g * paths;
  }
  const m = p.master?.gain ?? 1;
  const peak = Math.max(Math.abs(sum[0]), Math.abs(sum[1])) * m;
  const lim = peak ? (compressorCurve(-1, 20, 0)(peak) / peak) * m : m; // Limiter −1 dBFS, seine Anhebung ist ausgeglichen
  return [sum[0] * lim, sum[1] * lim];
}
const same = (a: LR, b: LR, digits = 6) => {
  expect(a[0]).toBeCloseTo(b[0], digits);
  expect(a[1]).toBeCloseTo(b[1], digits);
};

/** kleine Pseudozufallsfolge */
const random = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const between = (r: () => number, [a, b]: readonly [number, number]) => a + r() * (b - a);

const setup = () => {
  const p = createProject();
  const [v, a1, a2] = audio(p).map((t) => t.id);
  return { p, v, a1, a2 };
};
const COMP: Partial<TrackCompressor> = { threshold: -24, ratio: 4, makeup: 6 };

/* ---------------------------------------------------------- Tests */

describe('Kette', () => {
  it('ohne Kompressor und Sends wie bisher: nur der Limiter komprimiert, Pegel unverändert', () => {
    const { p, a1 } = setup();
    for (const live of [false, true]) {
      const g = graphOf(p, live);
      inputOf(g, a1);
      expect(g.ctx.nodes.filter((n) => n.kind === 'comp')).toHaveLength(1);
      same(level(g, { [a1]: [0.2, 0.1] }), [0.2, 0.1], 9);
    }
  });
  it('Kompressor nach EQ, Pan und Automation, vor dem festen Regler', () => {
    const { p, a1 } = setup();
    setTrackCompressor(p, a1, COMP);
    setTrackEq(p, a1, { midGainDb: 6 });
    setTrackGain(p, a1, 0.5);
    const g = graphOf(p, false);
    const ch = g.mix.channel(a1);
    ch.auto.gain.value = 0.4; // Automation drückt ihn weniger zu …
    const into = 0.3 * 10 ** (6 / 20) * 0.4;
    const want = compressorCurve(-24, 4)(into) * 10 ** (6 / 20) * 0.5; // … der Regler dahinter wirkt voll
    same(level(g, { [a1]: [0.3, 0.3] }), [want, want]);
  });
  it('unter der Schwelle ändert er nichts, darüber folgt er der Kennlinie; Makeup kommt dazu', () => {
    const { p, a1 } = setup();
    setTrackCompressor(p, a1, { threshold: -30, ratio: 8 });
    const g = graphOf(p, false);
    same(level(g, { [a1]: [0.02, 0.01] }), [0.02, 0.01]);
    const loud = level(g, { [a1]: [0.5, 0.25] });
    expect(loud[0]).toBeCloseTo(compressorCurve(-30, 8)(0.5), 6);
    expect(loud[1] / loud[0]).toBeCloseTo(0.5, 9); // beide Seiten gleich: das Stereobild bleibt
    setTrackCompressor(p, a1, { makeup: 12 });
    g.mix.sync(p, false);
    expect(level(g, { [a1]: [0.02, 0.02] })[0]).toBeCloseTo(0.02 * 10 ** (12 / 20), 6);
  });
  it('Send greift nach Kompressor und Regler ab, Bus-Pegel und Bus-Mute wirken nur auf den Bus', () => {
    const { p, a1 } = setup();
    setTrackGain(p, a1, 0.5);
    setTrackSend(p, a1, 'A', 1);
    setTrackSend(p, a1, 'B', 0.5);
    const at = () => level(graphOf(p, false), { [a1]: [0.1, 0.1] })[0];
    expect(at()).toBeCloseTo(0.1 * 0.5 * 2.5, 9);
    setBus(p, 'A', { gain: 0.25 });
    expect(at()).toBeCloseTo(0.1 * 0.5 * 1.75, 9);
    setBus(p, 'A', { muted: true });
    expect(at()).toBeCloseTo(0.1 * 0.5 * 1.5, 9);
  });
  it('Mute und Solo schliessen auch die Sends', () => {
    const { p, a1, a2 } = setup();
    for (const id of [a1, a2]) setTrackSend(p, id, 'A', 1);
    const feed = { [a1]: [0.1, 0.1] as LR, [a2]: [0.01, 0.01] as LR };
    const at = () => level(graphOf(p, false), feed)[0];
    expect(at()).toBeCloseTo(0.22, 9);
    setTrackSolo(p, a2, true);
    expect(at()).toBeCloseTo(0.02, 9); // Send der Solo-Spur bleibt hörbar, der andere nicht
    p.tracks.find((t) => t.id === a2)!.muted = true;
    expect(at()).toBe(0); // Mute schlägt Solo
    setTrackSolo(p, a2, false);
    expect(at()).toBeCloseTo(0.2, 9);
  });
  it('Master-Limiter bleibt bei −1 dBFS, auch wenn sich Spuren und Sends addieren', () => {
    const { p, a1, a2 } = setup();
    for (const id of [a1, a2]) for (const b of BUS_IDS) setTrackSend(p, id, b, 2);
    const [l] = level(graphOf(p, false), { [a1]: [0.9, 0.9], [a2]: [0.9, 0.9] });
    expect(20 * Math.log10(l)).toBeCloseTo(-1 + (20 * Math.log10(0.9 * 2 * 5) + 1) / 20, 6); // +19 dB hinein, rund 0 dBFS heraus
  });
  it.each([44_100, 48_000])('alle Wege sind gleich lang, mit und ohne Kompressor (%i Hz)', (rate) => {
    const { p, v, a1, a2 } = setup();
    setTrackCompressor(p, a1, COMP);
    for (const id of [a1, a2]) for (const b of BUS_IDS) setTrackSend(p, id, b, 0.5);
    for (const live of [false, true]) {
      const g = graphOf(p, live, rate);
      const inputs = [v, a1, a2].map((id) => inputOf(g, id));
      for (const t of [0, 0.4, 2]) for (const n of inputs) expect(new Set(g.ctx.destination.delays(n, t))).toEqual(new Set([chainLatencyFrames(rate)]));
    }
  });
});

describe('Wiedergabe und Export', () => {
  /** eine zufällige Änderung, wie sie der Mixer auslöst */
  function edit(p: Project, r: () => number) {
    const list = audio(p);
    const t = list[Math.floor(r() * list.length)];
    const bus = BUS_IDS[Math.floor(r() * 2)];
    const keys = Object.keys(COMP_RANGE) as (keyof TrackCompressor)[];
    const k = keys[Math.floor(r() * keys.length)];
    switch (Math.floor(r() * 13)) {
      case 0: case 1: case 2: return setTrackCompressor(p, t.id, { [k]: between(r, COMP_RANGE[k]) });
      case 3: return setTrackCompressor(p, t.id, { threshold: r() < 0.5 ? 0 : -r() * 50 });
      case 4: case 5: return setTrackSend(p, t.id, bus, r() < 0.3 ? 0 : r() * TRACK_GAIN_MAX);
      case 6: return setBus(p, bus, { gain: r() * TRACK_GAIN_MAX });
      case 7: return setBus(p, bus, { muted: r() < 0.5 });
      case 8: return void (r() < 0.5 ? setTrackSolo(p, t.id, r() < 0.4) : (t.muted = r() < 0.4));
      case 9: return r() < 0.5 ? setTrackPan(p, t.id, r() * 2 - 1) : setTrackEq(p, t.id, { midGainDb: r() * 24 - 12 });
      case 10: return setTrackGain(p, t.id, r() * TRACK_GAIN_MAX);
      case 11: return setMasterGain(p, r() * TRACK_GAIN_MAX);
      default: return void (r() < 0.6 ? addTrack(p, 'audio') : list.length > 2 && removeTrack(p, t.id));
    }
  }
  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('gleicher Pegel nach beliebigen Änderungen (Folge %i)', (seed) => {
    const r = random(seed * 7919);
    const { p } = setup();
    const live = graphOf(p, true);
    live.ctx.currentTime = r() * 3;
    for (let i = 0; i < 45; i++) {
      edit(p, r);
      live.mix.sync(p, true);
      live.ctx.currentTime += r() < 0.7 ? r() * 0.03 : r() * 0.6; // schnelle Reglerzüge und Pausen
    }
    live.ctx.currentTime += 1.5;
    const offline = graphOf(p, false);
    offline.ctx.currentTime = 1; // nach dem Vorlauf
    const feed = Object.fromEntries(audio(p).map((t) => [t.id, [r() * 0.8, r() * 0.8] as LR]));
    const want = byHand(p, feed);
    same(level(offline, feed), want);
    same(level(live, feed), want);
    for (const [id, x] of Object.entries(feed)) same(level(live, { [id]: x }), level(offline, { [id]: x })); // auch jede Spur für sich
  });

  it('Zuschalten: bis er eingeschwungen ist, läuft der Ton unverändert weiter, dann geht es ohne Loch über', () => {
    const { p, a1 } = setup();
    const g = graphOf(p, true);
    g.ctx.currentTime = 5;
    setTrackCompressor(p, a1, { threshold: -30, ratio: 4 });
    g.mix.sync(p, true);
    const target = compressorCurve(-30, 4)(0.25);
    let last = 0.25;
    for (let t = 5; t < 5.5; t += 0.002) {
      const [l] = level(g, { [a1]: [0.25, 0.25] }, t);
      if (t < 5.24) expect(l).toBeCloseTo(0.25, 9);
      expect(l).toBeLessThanOrEqual(last + 1e-9);
      expect(l).toBeGreaterThanOrEqual(target - 1e-6);
      last = l;
    }
    expect(last).toBeCloseTo(target, 5);
    // Ausschalten, bevor er zu hören war: es bleibt beim Original
    const q = setup();
    const h = graphOf(q.p, true);
    setTrackCompressor(q.p, q.a1, { threshold: -30 });
    h.mix.sync(q.p, true);
    h.ctx.currentTime = 0.1;
    setTrackCompressor(q.p, q.a1, { threshold: 0 });
    h.mix.sync(q.p, true);
    for (const t of [0.1, 0.2, 0.26, 0.4, 2]) expect(level(h, { [q.a1]: [0.25, 0.25] }, t)[0]).toBeCloseTo(0.25, 6);
    // dasselbe, wenn ungeglättet abgeglichen wird (Mixer geöffnet)
    const u = setup();
    const i = graphOf(u.p, true);
    setTrackCompressor(u.p, u.a1, { threshold: -30 });
    i.mix.sync(u.p, true);
    setTrackCompressor(u.p, u.a1, { threshold: 0 });
    i.mix.sync(u.p, false);
    for (const t of [0.1, 0.26, 2]) expect(level(i, { [u.a1]: [0.25, 0.25] }, t)[0]).toBeCloseTo(0.25, 6);
  });

  it('Schwelle und Verhältnis verstellen: unterhalb der Schwelle bleibt der Pegel in jedem Augenblick gleich', () => {
    const { p, a1 } = setup();
    setTrackCompressor(p, a1, { threshold: -10 });
    const g = graphOf(p, true);
    g.ctx.currentTime = 1;
    for (const c of [{ threshold: -45 }, { ratio: 20 }, { threshold: -2, ratio: 1.5 }, { threshold: -60 + 20 }]) {
      setTrackCompressor(p, a1, c);
      g.mix.sync(p, true);
      for (let i = 0; i < 100; i++) expect(level(g, { [a1]: [0.001, 0.001] }, g.ctx.currentTime + i * 0.0005)[0]).toBeCloseTo(0.001, 9);
      g.ctx.currentTime += 0.05;
    }
  });

  it('gelöschte Spuren verschwinden samt Sends aus dem Graphen', () => {
    const { p, a1, a2 } = setup();
    setTrackCompressor(p, a1, COMP);
    setTrackSend(p, a1, 'A', 1);
    const g = graphOf(p, true);
    const bus = g.mix.buses.A.gain as unknown as Node;
    expect(bus.inputs).toHaveLength(1);
    removeTrack(p, a1);
    g.mix.sync(p, true);
    expect(bus.inputs).toHaveLength(0);
    expect(g.mix.meterTap(a1)).toBeNull();
    expect(g.mix.meterTap(a2)).not.toBeNull();
    expect(g.mix.meterTap('bus:B')).not.toBeNull();
  });
  it('Knie der Kette und der Rechnung sind dasselbe', () => {
    const { p, a1 } = setup();
    setTrackCompressor(p, a1, COMP);
    const g = graphOf(p, false);
    g.mix.channel(a1);
    expect(g.ctx.nodes.filter((n) => n.kind === 'comp').map((n) => n.params.knee.value)).toEqual([0, COMP_KNEE_DB]);
  });
});
