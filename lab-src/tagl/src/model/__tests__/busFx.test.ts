import { describe, expect, it } from 'vitest';
import { BUS_IDS, busInUse, busOf, mixTail, normalizeBuses } from '../audioMix';
import { BUS_FX_RANGE, DEFAULT_BUS_FX, busFxTail, compactBusFx, echoRepeats, isBusFxActive, mixGains, normalizeBusFx, reverbImpulse, reverbSeconds } from '../busFx';
import { addClipFromRange, setBus, setBusFx, setTrackSend, setTrackSolo } from '../ops';
import { createProject } from '../defaults';
import { parseProject, serializeProject } from '../serialize';
import type { BusFx, Project } from '../types';
import { planAudioMix } from '../../export/audioRender';

const audio = (p: Project) => p.tracks.filter((t) => t.kind === 'audio');
const file = (project: unknown) => JSON.stringify({ format: 'nle-project', version: 1, project });
const KEYS = Object.keys(BUS_FX_RANGE) as (keyof BusFx)[];

describe('Bus-Effekte: Werte', () => {
  it('Standard ist neutral und wird nicht gespeichert', () => {
    expect(isBusFxActive(DEFAULT_BUS_FX)).toBe(false);
    expect(isBusFxActive(undefined)).toBe(false);
    for (const x of [undefined, null, {}, 'x', 5, [], { ...DEFAULT_BUS_FX }]) {
      expect(compactBusFx(x)).toBeUndefined();
      expect(normalizeBusFx(x as any)).toEqual(DEFAULT_BUS_FX);
    }
    for (const k of KEYS) expect(DEFAULT_BUS_FX[k]).toSatisfy((v: number) => v >= BUS_FX_RANGE[k][0] && v <= BUS_FX_RANGE[k][1]);
  });
  it('klemmt und ersetzt Ungültiges, ergänzt Fehlendes, lässt Fremdes weg', () => {
    for (const k of KEYS) {
      expect(normalizeBusFx({ [k]: -1e9 })[k]).toBe(BUS_FX_RANGE[k][0]);
      expect(normalizeBusFx({ [k]: 1e9 })[k]).toBe(BUS_FX_RANGE[k][1]);
      for (const bad of [NaN, Infinity, '1', null, {}]) expect(normalizeBusFx({ [k]: bad } as any)[k]).toBe(DEFAULT_BUS_FX[k]);
    }
    expect(compactBusFx({ echoMix: 0.5, fremd: 1 })).toEqual({ ...DEFAULT_BUS_FX, echoMix: 0.5 });
  });
  it('wirkt erst mit EQ oder einem Mix über 0', () => {
    expect(isBusFxActive({ ...DEFAULT_BUS_FX, echoTime: 1, echoFeedback: 0.8, reverbTime: 5 })).toBe(false);
    for (const x of [{ lowGainDb: -1 }, { midGainDb: 1 }, { highGainDb: 0.1 }, { echoMix: 0.01 }, { reverbMix: 1 }]) expect(isBusFxActive({ ...DEFAULT_BUS_FX, ...x })).toBe(true);
  });
  it('einzelne Werte ändern; stehen alle auf Standard, ist im Projekt nichts mehr davon zu sehen', () => {
    const p = createProject();
    const before = JSON.stringify(p);
    setBusFx(p, 'A', { reverbMix: 0.4 });
    setBusFx(p, 'A', { reverbTime: 99, echoMix: NaN });
    expect(p.buses).toEqual({ A: { gain: 1, muted: false, fx: { ...DEFAULT_BUS_FX, reverbMix: 0.4, reverbTime: 5 } } });
    expect(busInUse(p, 'A')).toBe(true);
    expect(busInUse(p, 'B')).toBe(false);
    setBus(p, 'A', { muted: true });
    expect(busOf(p, 'A').fx?.reverbMix).toBe(0.4); // Mute lässt die Effekte stehen
    setBus(p, 'A', { muted: false });
    setBusFx(p, 'A', { reverbMix: 0 });
    setBusFx(p, 'A', { reverbTime: DEFAULT_BUS_FX.reverbTime });
    expect(JSON.stringify(p)).toBe(before);
  });
});

describe('Bus-Effekte: Projektdatei', () => {
  it('alte Dateien laden unverändert: ohne Busse und mit Bussen ohne Effekte', () => {
    const p = parseProject(file(createProject()));
    expect('buses' in p).toBe(false);
    expect(serializeProject(parseProject(serializeProject(p)))).toBe(serializeProject(p));
    setBus(p, 'A', { gain: 0.5 });
    setBus(p, 'B', { muted: true });
    const q = parseProject(file(p));
    expect(q.buses).toEqual({ A: { gain: 0.5, muted: false }, B: { gain: 1, muted: true } });
    for (const id of BUS_IDS) expect('fx' in q.buses![id]!).toBe(false);
  });
  it('speichern und laden behält jeden Wert', () => {
    const p = createProject();
    const fx = Object.fromEntries(KEYS.map((k, i) => [k, BUS_FX_RANGE[k][0] + ((i + 1) / 11) * (BUS_FX_RANGE[k][1] - BUS_FX_RANGE[k][0])])) as unknown as BusFx;
    setBusFx(p, 'B', fx);
    expect(parseProject(serializeProject(p)).buses).toEqual({ B: { gain: 1, muted: false, fx } });
  });
  it('beschädigte Angaben fallen weg oder werden geklemmt', () => {
    expect(normalizeBuses({ A: { gain: 1, muted: false, fx: 'kaputt' }, B: { fx: { echoMix: 7, reverbTone: 'x' } } } as any)).toEqual({ B: { gain: 1, muted: false, fx: { ...DEFAULT_BUS_FX, echoMix: 1 } } });
  });
});

describe('Echo und Mix', () => {
  it('Mix: an den Enden genau eines von beiden, dazwischen gleiche Leistung', () => {
    expect(mixGains(0)).toEqual({ dry: 1, wet: 0 });
    expect(mixGains(1)).toEqual({ dry: 0, wet: 1 });
    for (let m = 0.05; m < 1; m += 0.05) {
      const g = mixGains(m);
      expect(g.dry ** 2 + g.wet ** 2).toBeCloseTo(1, 12);
    }
  });
  it('so viele Wiederholungen, bis die nächste unter −60 dB läge', () => {
    expect(echoRepeats(0)).toBe(1);
    for (let f = 0.01; f <= 0.8001; f += 0.01) {
      const n = echoRepeats(f);
      expect(f ** n).toBeLessThan(0.001 * (1 + 1e-6));
      expect(f ** (n - 1)).toBeGreaterThanOrEqual(0.001 * (1 - 1e-6));
    }
    expect(echoRepeats(0.8)).toBe(31);
  });
});

describe('Hall: Impulsantwort', () => {
  const db = (x: number) => 10 * Math.log10(x);
  /** Energie je Zeitfenster (s) */
  const energy = (h: Float32Array, rate: number, step: number) => {
    const out: number[] = [];
    for (let i = 0; i < h.length; i++) {
      const k = Math.floor(i / rate / step);
      out[k] = (out[k] ?? 0) + h[i] * h[i];
    }
    return out;
  };
  /** Verstärkung bei einer Frequenz */
  const at = (h: Float32Array, rate: number, f: number) => {
    let re = 0;
    let im = 0;
    for (let i = 0; i < h.length; i++) {
      re += h[i] * Math.cos((2 * Math.PI * f * i) / rate);
      im += h[i] * Math.sin((2 * Math.PI * f * i) / rate);
    }
    return re * re + im * im;
  };
  const band = (h: Float32Array, rate: number, lo: number, hi: number, n = 60) => db(Array.from({ length: n }, (_, i) => at(h, rate, lo * (hi / lo) ** (i / n))).reduce((a, b) => a + b) / n);

  it('immer dieselbe, links und rechts verschieden', () => {
    const [l, r] = reverbImpulse(48_000, 1, 5000);
    expect(reverbImpulse(48_000, 1, 5000)).toEqual([l, r]);
    let [ll, rr, lr] = [0, 0, 0];
    for (let i = 0; i < l.length; i++) (ll += l[i] * l[i]), (rr += r[i] * r[i]), (lr += l[i] * r[i]);
    expect(Math.abs(lr / Math.sqrt(ll * rr))).toBeLessThan(0.1);
    expect(l.length).toBe(Math.ceil(reverbSeconds(1) * 48_000));
  });
  it.each([[0.5], [1.6], [4]])('Nachhallzeit %d s: nach der halben Zeit 30 dB leiser', (time) => {
    const e = energy(reverbImpulse(48_000, time, 9000)[0], 48_000, time / 20);
    const early = db(e.slice(3, 5).reduce((a, b) => a + b));
    const late = db(e.slice(13, 15).reduce((a, b) => a + b));
    expect(early - late).toBeGreaterThan(29);
    expect(early - late).toBeLessThan(37); // die Höhen gehen früher
  });
  it('im Klangbereich etwa so laut wie der Eingang, darüber gedämpft', () => {
    const h = reverbImpulse(48_000, 0.6, 2500)[0];
    expect(Math.abs(band(h, 48_000, 150, 900))).toBeLessThan(2);
    expect(band(h, 48_000, 7000, 12_000)).toBeLessThan(-15);
  });
  it('bei 44,1 und 48 kHz derselbe Hall', () => {
    const a = reverbImpulse(44_100, 0.8, 5000)[1];
    const b = reverbImpulse(48_000, 0.8, 5000)[1];
    for (const f of [130, 440, 1010, 2300, 4700]) expect(Math.abs(db(at(a, 44_100, f)) - db(at(b, 48_000, f)))).toBeLessThan(0.1);
  });
});

describe('Nachklang', () => {
  const fx = (x: Partial<BusFx>): BusFx => ({ ...DEFAULT_BUS_FX, ...x });
  it('nur Echo und Hall klingen nach', () => {
    expect(busFxTail(undefined)).toBe(0);
    expect(busFxTail(fx({ lowGainDb: 6, echoTime: 1, reverbTime: 5 }))).toBe(0);
    expect(busFxTail(fx({ echoMix: 0.1, echoTime: 0.5, echoFeedback: 0 }))).toBe(0.5);
    expect(busFxTail(fx({ echoMix: 1, echoTime: 0.1, echoFeedback: 0.5, reverbMix: 1, reverbTime: 2 }))).toBeCloseTo(1 + reverbSeconds(2), 9);
  });
  it('zählt nur, wenn durch den Bus auch Ton geht', () => {
    const p = createProject();
    const [a1, a2] = audio(p);
    setBusFx(p, 'A', { echoMix: 1, echoTime: 0.5, echoFeedback: 0 });
    expect(mixTail(p)).toBe(0); // kein Send
    setTrackSend(p, a1.id, 'A', 1);
    expect(mixTail(p)).toBe(0.5);
    setTrackSolo(p, a2.id, true);
    expect(mixTail(p)).toBe(0); // andere Spur auf Solo
    setTrackSolo(p, a1.id, true);
    expect(mixTail(p)).toBe(0.5);
    a1.muted = true;
    expect(mixTail(p)).toBe(0);
    a1.muted = false;
    setBus(p, 'A', { muted: true });
    expect(mixTail(p)).toBe(0);
  });
  it('ein Ausschnitt wird mit Vorlauf gemischt, ohne Nachklang ohne', () => {
    const p = createProject();
    const [a1] = audio(p);
    p.assets.ton = { id: 'ton', name: 'ton.wav', kind: 'audio', size: 1, lastModified: 0, duration: 60 };
    addClipFromRange(p, { assetId: 'ton', sourceInFrame: 0, sourceOutFrame: null, trackId: a1.id, timelineStartFrame: 0 });
    expect(planAudioMix(p, 100, undefined, 200)).toMatchObject({ from: 200, lead: 0, frames: 100 });
    setTrackSend(p, a1.id, 'A', 1);
    setBusFx(p, 'A', { echoMix: 1, echoTime: 0.5, echoFeedback: 0 });
    const plan = planAudioMix(p, 100, undefined, 200);
    const lead = Math.ceil(0.5 * p.fps);
    expect(plan).toMatchObject({ from: 200 - lead, lead, frames: 100 + lead });
    expect(plan.segments[0].srcStart).toBeCloseTo((200 - lead) / p.fps, 6);
    expect(plan.segments[0].gains).toHaveLength(100 + lead);
    expect(planAudioMix(p, 100, undefined, 3)).toMatchObject({ from: 0, lead: 3 }); // vor dem Anfang ist nichts
  });
});
