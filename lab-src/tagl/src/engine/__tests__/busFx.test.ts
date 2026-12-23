/**
 * Bus-Effekte im Mischgraphen (Nachbau in fakeAudio.ts): Lage und Pegel aller Wege, Mute und Solo, gleiche Schaltung bei Wiedergabe und
 * Export, Wechsel und Nachklang während der Wiedergabe.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chainLatencyFrames } from '../dsp';
import { BUS_IDS, TRACK_GAIN_MAX, busAudible, busOf } from '../../model/audioMix';
import { BUS_FX_RANGE, ECHO_LEVEL, ECHO_SPREAD, busFxTail, echoRepeats, isBusFxActive, mixGains } from '../../model/busFx';
import { createProject } from '../../model/defaults';
import { setBus, setBusFx, setTrackCompressor, setTrackSend, setTrackSolo } from '../../model/ops';
import type { BusFx, Project } from '../../model/types';
import { between, graphOf, inputOf, level, random, type G, type LR, type Node } from './fakeAudio';

const setup = () => {
  const p = createProject();
  const [a1, a2] = p.tracks.filter((t) => t.kind === 'audio').map((t) => t.id);
  setTrackSend(p, a1, 'A', 1);
  return { p, a1, a2 };
};
const count = (g: G, kind: string) => g.ctx.nodes.filter((n) => n.kind === kind).length;
/** Laufzeiten aller hörbaren Wege einer Spur zum Ausgang in ganzen Samples, sortiert */
const delays = (g: G, id: string, t = g.ctx.currentTime) => g.ctx.destination.delays(inputOf(g, id), t).map((d) => Math.round(d)).sort((a, b) => a - b);
/** Uhr des Audiographen und der Seite gemeinsam vorstellen */
const wait = (g: G, s: number) => {
  g.ctx.currentTime += s;
  vi.advanceTimersByTime(s * 1000);
};
/** Knoten, die vom Eingang des Busses aus noch zu erreichen sind */
const reachable = (g: G, from: Node) => {
  const seen = new Set<Node>();
  const go = (n: Node) => void (!seen.has(n) && (seen.add(n), n.outs.forEach(go)));
  go(from);
  return [...seen].filter((n) => g.ctx.nodes.includes(n));
};
const KEYS = Object.keys(BUS_FX_RANGE) as (keyof BusFx)[];

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('Schaltung', () => {
  it('ohne wirksame Effekte entsteht kein einziger zusätzlicher Knoten', () => {
    const { p, a1 } = setup();
    for (const live of [false, true]) {
      const before = graphOf(p, live);
      setBusFx(p, 'A', { echoTime: 0.9, reverbTime: 5 }); // verstellt, aber beide Mix auf 0
      const after = graphOf(p, live);
      expect(after.ctx.nodes.map((n) => n.kind)).toEqual(before.ctx.nodes.map((n) => n.kind));
      same(level(after, { [a1]: [0.1, 0.05] }), level(before, { [a1]: [0.1, 0.05] }));
      setBusFx(p, 'A', { echoTime: 0.3, reverbTime: 1.6 });
    }
  });
  it('im Export entstehen Effekte nur für Busse, durch die Ton geht', () => {
    const { p, a1 } = setup();
    for (const id of BUS_IDS) setBusFx(p, id, { reverbMix: 0.5 });
    expect(count(graphOf(p, false), 'convolver')).toBe(1); // Bus B wird nicht gespeist
    setBus(p, 'A', { muted: true });
    expect(count(graphOf(p, false), 'convolver')).toBe(0);
    setBus(p, 'A', { muted: false });
    p.tracks.find((t) => t.id === a1)!.muted = true;
    expect(count(graphOf(p, false), 'convolver')).toBe(0);
  });
  it.each([44_100, 48_000])('das Original kommt über den Bus gleich spät wie über die Spur (%i Hz)', (rate) => {
    const { p, a1 } = setup();
    setBusFx(p, 'A', { lowGainDb: 6, echoMix: 0.5, echoTime: 0.25, echoFeedback: 0.3, reverbMix: 0.5 });
    setTrackCompressor(p, a1, { threshold: -20 });
    for (const live of [false, true]) {
      const g = graphOf(p, live, rate);
      inputOf(g, a1);
      const d = delays(g, a1, 2);
      const step = Math.round(0.25 * rate);
      // Spur · Bus durch Original und durch Hall · jede Wiederholung durch Original und durch Hall. Mit dem Kompressor dazu kommen gleich lange Wege
      expect([...new Set(d)]).toEqual([0, ...Array.from({ length: echoRepeats(0.3) }, (_, i) => (i + 1) * step)].map((x) => x + chainLatencyFrames(rate)));
    }
  });
  it('Echo: Abstand auf ganze Samples, Pegel je Wiederholung, abwechselnd links und rechts', () => {
    const { p, a1 } = setup();
    p.tracks.find((t) => t.id === a1)!.gain = 0.1; // unter dem Limiter
    setBusFx(p, 'A', { echoMix: 1, echoTime: 0.1234, echoFeedback: 0.5 });
    const g = graphOf(p, false);
    const dry = g.ctx.nodes.filter((n) => n.kind === 'delay' && n.params.delayTime.value > 0.05);
    expect(dry).toHaveLength(10);
    for (const d of dry) expect(d.params.delayTime.value * 48_000).toBeCloseTo(Math.round(0.1234 * 48_000), 6);
    const a = (ECHO_SPREAD * Math.PI) / 2;
    const near = 1 + Math.sin(a);
    const far = Math.cos(a);
    const [odd, even] = [0, 1].map((k) => Array.from({ length: 5 }, (_, i) => 0.5 ** (2 * i + k)).reduce((x, y) => x + y));
    const [l, r] = level(g, { [a1]: [0.4, 0.4] });
    // Mono: nach links gedreht erhält links l + r·cos, rechts r·sin (StereoPanner)
    const left = 1 + Math.cos(((1 - ECHO_SPREAD) * Math.PI) / 2);
    const right = Math.sin(((1 - ECHO_SPREAD) * Math.PI) / 2);
    expect(left).toBeCloseTo(near, 9);
    expect(right).toBeCloseTo(far, 9);
    same([l, r], [0.04 * (1 + ECHO_LEVEL * (odd * left + even * right)), 0.04 * (1 + ECHO_LEVEL * (odd * right + even * left))]);
    expect((left ** 2 + right ** 2) * ECHO_LEVEL ** 2).toBeCloseTo(2, 9); // jede Wiederholung gleich laut wie das Original (zwei Kanäle)
  });
  it('Hall: unveränderte Impulsantwort, darunter kein Dröhnen, danach der Limiter', () => {
    const { p } = setup();
    setBusFx(p, 'A', { reverbMix: 1 });
    const g = graphOf(p, false);
    const conv = g.ctx.nodes.find((n) => n.kind === 'convolver')!;
    expect(conv.normalize).toBe(false);
    expect(conv.channelCountMode).toBe('explicit');
    expect((conv.outs[0] as any).type).toBe('highpass');
    const limiter = g.ctx.nodes.find((n) => n.kind === 'comp')!;
    expect(reachable(g, conv)).toContain(limiter);
    expect(reachable(g, limiter)).not.toContain(conv);
  });
  it('Mix 100 %: vom Original kommt über den Bus nichts mehr', () => {
    const { p, a1 } = setup();
    setBusFx(p, 'A', { echoMix: 1, echoFeedback: 0, echoTime: 0.5 });
    expect(delays(graphOf(p, false), a1)).toEqual([576, 576 + 24_000]);
  });
});

describe('Mute und Solo', () => {
  it('Bus-Mute schliesst den Eingang; was schon im Effekt steckt, klingt aus', () => {
    const { p, a1 } = setup();
    setBusFx(p, 'A', { reverbMix: 0.8, echoMix: 0.5 });
    const g = graphOf(p, true);
    inputOf(g, a1);
    wait(g, 1);
    setBus(p, 'A', { muted: true });
    g.mix.sync(p, true);
    wait(g, 0.5);
    same(level(g, { [a1]: [0.1, 0.1] }), [0.1, 0.1]); // nur noch die Spur
    const conv = g.ctx.nodes.find((n) => n.kind === 'convolver')!;
    expect(g.ctx.destination.delays(conv, g.ctx.currentTime)).not.toHaveLength(0); // der Weg vom Hall zum Ausgang bleibt offen
  });
  it('Solo und Mute einer Spur gelten auch für das, was sie in die Effekte schickt', () => {
    const { p, a1, a2 } = setup();
    setTrackSend(p, a2, 'A', 1);
    setBusFx(p, 'A', { echoMix: 1, echoFeedback: 0 });
    const heard = (id: string) => delays(graphOf(p, false), id).length;
    expect([heard(a1), heard(a2)]).toEqual([2, 2]);
    setTrackSolo(p, a2, true);
    expect([heard(a1), heard(a2)]).toEqual([0, 2]);
    p.tracks.find((t) => t.id === a2)!.muted = true;
    expect([heard(a1), heard(a2)]).toEqual([0, 0]);
  });
});

describe('Wiedergabe und Export', () => {
  const edit = (p: Project, r: () => number) => {
    const bus = BUS_IDS[Math.floor(r() * 2)];
    const tracks = p.tracks.filter((t) => t.kind === 'audio');
    const t = tracks[Math.floor(r() * tracks.length)];
    const k = KEYS[Math.floor(r() * KEYS.length)];
    switch (Math.floor(r() * 12)) {
      case 0: return setTrackSend(p, t.id, bus, r() < 0.3 ? 0 : r() * TRACK_GAIN_MAX);
      case 1: return setBus(p, bus, { gain: r() * TRACK_GAIN_MAX });
      case 2: return setBus(p, bus, { muted: r() < 0.4 });
      case 3: return void (r() < 0.5 ? setTrackSolo(p, t.id, r() < 0.4) : (t.muted = r() < 0.4));
      case 4: return setBus(p, bus, { fx: undefined });
      case 5: case 6: return setBusFx(p, bus, { [r() < 0.5 ? 'echoMix' : 'reverbMix']: r() < 0.3 ? 0 : r() });
      default: return setBusFx(p, bus, { [k]: between(r, BUS_FX_RANGE[k]) });
    }
  };
  it.each(Array.from({ length: 30 }, (_, i) => i + 1))('dieselben Wege und Pegel nach beliebigen Änderungen (Folge %i)', (seed) => {
    const r = random(seed * 6007);
    const { p } = setup();
    const live = graphOf(p, true);
    wait(live, r());
    for (let i = 0; i < 40; i++) {
      edit(p, r);
      live.mix.sync(p, true);
      if (r() < 0.1) live.mix.flushFx();
      wait(live, r() < 0.7 ? r() * 0.03 : r() * 0.6);
    }
    wait(live, 40); // alles Alte ist verklungen
    const offline = graphOf(p, false);
    offline.ctx.currentTime = 1;
    for (const t of p.tracks.filter((x) => x.kind === 'audio')) {
      const x: LR = [r() * 0.4, r() * 0.4];
      expect(delays(live, t.id)).toEqual(delays(offline, t.id));
      same(level(live, { [t.id]: x }), level(offline, { [t.id]: x }));
    }
    for (const id of BUS_IDS) {
      const { fx } = busOf(p, id);
      const on = isBusFxActive(fx) && busAudible(p, id);
      // und beide kennen dieselben Impulsantworten; von alten Wegen ist nichts übrig
      const irs = (g: G) => reachable(g, g.mix.buses[id].gain as unknown as Node).filter((n) => n.kind === 'convolver').map((n) => n.buffer!.length);
      if (on) expect(irs(live)).toEqual(irs(offline));
      expect(irs(live).length).toBe(fx && fx.reverbMix > 0 ? 1 : 0);
    }
  });
  it('Zuschalten und Mischen: in jedem Augenblick ohne Loch und ohne Sprung', () => {
    const { p, a1 } = setup();
    const g = graphOf(p, true);
    wait(g, 3);
    setBusFx(p, 'A', { echoMix: 0.5, echoFeedback: 0, echoTime: 1 });
    const t0 = g.ctx.currentTime;
    g.mix.sync(p, true);
    let last = 0.02;
    for (let t = t0; t < t0 + 0.6; t += 0.0005) {
      const [l] = level(g, { [a1]: [0.01, 0.01] }, t);
      expect(Math.abs(l - last)).toBeLessThan(0.01 * 0.05); // Gleichspannung samt der einen Wiederholung
      last = l;
    }
    const { dry, wet } = mixGains(0.5);
    const a = ((1 - ECHO_SPREAD) * Math.PI) / 2;
    expect(last).toBeCloseTo(0.01 * (1 + dry + wet * ECHO_LEVEL * (1 + Math.cos(a))), 8);
  });
});

describe('Wechsel während der Wiedergabe', () => {
  const echoes = (g: G) => new Set(g.ctx.nodes.filter((n) => n.kind === 'delay' && n.outs.length && n.params.delayTime.value > 0.02).map((n) => n.params.delayTime.value)).size;
  it('neue Echo-Zeit: Der alte Weg bekommt nichts mehr und klingt aus, der neue übernimmt', () => {
    const { p, a1 } = setup();
    setBusFx(p, 'A', { echoMix: 1, echoTime: 0.5, echoFeedback: 0.5 });
    const g = graphOf(p, true);
    inputOf(g, a1);
    wait(g, 1);
    setBusFx(p, 'A', { echoTime: 0.2 });
    g.mix.sync(p, true);
    expect(echoes(g)).toBe(2);
    // beide zusammen nehmen in jedem Augenblick genau das ganze Signal auf
    const gates = g.ctx.nodes.filter((n) => n.kind === 'gain' && n.outs[0]?.kind === 'delay' && n.outs[0].params.delayTime.value > 0.02 && n.inputs[0]?.kind === 'gain');
    expect(gates).toHaveLength(2);
    for (let t = 0; t < 0.1; t += 0.001) expect(gates.reduce((s, n) => s + n.params.gain.at(g.ctx.currentTime + t), 0)).toBeCloseTo(1, 9);
    const tail = busFxTail({ ...busOf(p, 'A').fx!, echoTime: 0.5 });
    wait(g, tail - 0.1);
    expect(echoes(g)).toBe(2);
    wait(g, 0.4);
    expect(echoes(g)).toBe(1);
  });
  it('beim Ziehen entstehen nicht mehr als ein paar Wege, am Schluss gilt der letzte Wert', () => {
    const { p, a1 } = setup();
    setBusFx(p, 'A', { reverbMix: 1 });
    const g = graphOf(p, true);
    inputOf(g, a1);
    wait(g, 1);
    const before = count(g, 'convolver');
    for (let i = 0; i < 60; i++) {
      setBusFx(p, 'A', { reverbTime: 1 + i * 0.05 });
      g.mix.sync(p, true);
      wait(g, 0.01);
    }
    expect(count(g, 'convolver') - before).toBeLessThanOrEqual(5); // 0,6 s ziehen
    wait(g, 0.3);
    const open = reachable(g, g.mix.buses.A.gain as unknown as Node).filter((n) => n.kind === 'convolver');
    expect(open.length).toBeLessThanOrEqual(3); // der gültige und höchstens zwei ausklingende
    const fresh = graphOf(p, false).ctx.nodes.find((n) => n.kind === 'convolver')!;
    expect(open.at(-1)!.buffer!.length).toBe(fresh.buffer!.length);
  });
  it('Anhalten schneidet den Nachklang ab und beginnt mit leeren Effekten', () => {
    const { p, a1 } = setup();
    setBusFx(p, 'A', { echoMix: 1, echoTime: 1, echoFeedback: 0.7, reverbMix: 0.5 });
    const g = graphOf(p, true);
    inputOf(g, a1);
    wait(g, 2);
    const old = g.ctx.nodes.filter((n) => n.kind === 'convolver' || (n.kind === 'delay' && n.params.delayTime.value > 0.02));
    g.mix.flushFx();
    wait(g, 0.1);
    for (const n of old) expect(g.ctx.destination.delays(n, g.ctx.currentTime)).toEqual([]); // still
    wait(g, 0.3);
    expect(old.every((n) => !n.outs.length)).toBe(true); // und abgebaut
    expect(delays(g, a1)).toEqual(delays(graphOf(p, false), a1)); // der neue steht bereit
  });
});

function same(a: LR, b: LR, digits = 9) {
  expect(a[0]).toBeCloseTo(b[0], digits);
  expect(a[1]).toBeCloseTo(b[1], digits);
}
