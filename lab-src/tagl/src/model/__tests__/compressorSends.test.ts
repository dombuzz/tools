import { describe, expect, it } from 'vitest';
import { BUS_IDS, busInUse, busOf, channelMixOf, dbToLin, effectiveBusGain, linToDb, normalizeBuses, normalizeSends, sendGainOf } from '../audioMix';
import { COMP_RANGE, DEFAULT_COMPRESSOR, autoMakeup, compactCompressor, compressorCurve, isCompressing, normalizeCompressor } from '../compressor';
import { createProject } from '../defaults';
import { addTrack, resetTrackMix, setBus, setTrackCompressor, setTrackSend, setTrackSolo } from '../ops';
import { parseProject, serializeProject } from '../serialize';
import type { Project } from '../types';

const audio = (p: Project) => p.tracks.filter((t) => t.kind === 'audio');
const file = (project: unknown) => JSON.stringify({ format: 'nle-project', version: 1, project });

describe('Kompressor: Werte', () => {
  it('Standard ist neutral und wird nicht gespeichert', () => {
    expect(isCompressing(DEFAULT_COMPRESSOR)).toBe(false);
    for (const c of [undefined, null, {}, { ...DEFAULT_COMPRESSOR }, 'x', 5, []]) {
      expect(compactCompressor(c)).toBeUndefined();
      expect(normalizeCompressor(c as any)).toEqual(DEFAULT_COMPRESSOR);
    }
  });
  it('klemmt und ersetzt Ungültiges, ergänzt Fehlendes', () => {
    expect(normalizeCompressor({ threshold: -500, ratio: 0.2, attack: 9, release: 0, makeup: 99 })).toEqual({ threshold: -60, ratio: 1, attack: 0.2, release: 0.02, makeup: 24 });
    expect(normalizeCompressor({ threshold: 12, ratio: 99 })).toEqual({ ...DEFAULT_COMPRESSOR, threshold: 0, ratio: 20 });
    expect(compactCompressor({ threshold: NaN, ratio: '4', attack: null, makeup: Infinity })).toBeUndefined();
    expect(compactCompressor({ threshold: -20, fremd: 1 })).toEqual({ ...DEFAULT_COMPRESSOR, threshold: -20 });
    for (const [k, [lo, hi]] of Object.entries(COMP_RANGE)) expect(DEFAULT_COMPRESSOR[k as keyof typeof COMP_RANGE]).toSatisfy((v: number) => v >= lo && v <= hi);
  });
  it('greift nur mit Schwelle unter 0 dB und Verhältnis über 1 ein', () => {
    expect(isCompressing({ threshold: -1, ratio: 1.1 })).toBe(true);
    expect(isCompressing({ threshold: 0, ratio: 20 })).toBe(false);
    expect(isCompressing({ threshold: -40, ratio: 1 })).toBe(false);
    expect(isCompressing(undefined)).toBe(false);
  });
});

describe('Kompressor: Kennlinie', () => {
  // Gemessen in Chrome 158 (OfflineAudioContext, Gleichspannung): Anhebung in dB, dann [Eingang, Gesamtverstärkung] in dB
  const CHROME: [number, number, number, number, [number, number][]][] = [
    [-24, 4, 6, 9.651, [[-27, 9.651], [-21, 8.91], [-14, 4.066], [-1, -5.684]]],
    [-40, 8, 6, 19.805, [[-43, 19.805], [-37, 18.806], [-30, 13.047], [-1, -12.329]]],
    [-12, 2, 6, 2.748, [[-15, 2.748], [-9, 2.329], [-2, -0.832], [-1, -1.332]]],
    [-60, 20, 6, 33.093, [[-63, 33.093], [-57, 31.819], [-50, 25.438], [-1, -21.112]]],
    [-3, 4, 6, 0.445, [[-6, 0.445], [0, -0.297], [-1, 0.098]]],
    [-1, 20, 0, 0.57, [[-4, 0.57], [2, -2.28], [3, -3.23]]],
  ];
  it.each(CHROME)('Schwelle %d dB, %d:1, Knie %d dB: wie im Browser gemessen', (t, r, k, auto, points) => {
    expect(linToDb(autoMakeup(t, r, k))).toBeCloseTo(auto, 2);
    const f = compressorCurve(t, r, k);
    for (const [x, g] of points) expect(linToDb(f(dbToLin(x)) * autoMakeup(t, r, k)) - x).toBeCloseTo(g, 2);
  });
  it('unter der Schwelle gerade, darüber stetig und nie steiler', () => {
    const f = compressorCurve(-24, 4);
    let last = 1e-4;
    for (let db = -79; db <= 6; db += 0.25) {
      const y = f(dbToLin(db));
      if (db <= -24) expect(y).toBeCloseTo(dbToLin(db), 9);
      const step = linToDb(y) - linToDb(last);
      if (db > -79) expect(step).toBeGreaterThan(0.05);
      if (db > -79) expect(step).toBeLessThan(0.2501);
      last = y;
    }
    expect(linToDb(f(dbToLin(0))) - linToDb(f(dbToLin(-4)))).toBeCloseTo(1, 6); // 4:1
  });
  it('neutrale Schwelle hebt nichts an', () => {
    for (const r of [1, 3, 20]) expect(autoMakeup(0, r)).toBeCloseTo(1, 12);
  });
});

describe('Sends und Busse', () => {
  it('Sends: nur bekannte Busse, geklemmt, aus = kein Eintrag', () => {
    expect(normalizeSends({ A: 0.5, B: 9 })).toEqual({ A: 0.5, B: 2 });
    expect(normalizeSends({ A: 0, B: -1 })).toBeUndefined();
    for (const x of [undefined, null, {}, 'x', { A: NaN, B: '1' }, { C: 1 }]) expect(normalizeSends(x as any)).toBeUndefined();
    expect(sendGainOf({}, 'A')).toBe(0);
  });
  it('Busse: neutral = kein Eintrag', () => {
    expect(normalizeBuses({ A: { gain: 1, muted: false }, B: { gain: 0.5, muted: false } })).toEqual({ B: { gain: 0.5, muted: false } });
    expect(normalizeBuses({ A: { gain: 7, muted: 1 } } as any)).toEqual({ A: { gain: 2, muted: false } });
    expect(normalizeBuses({ A: { muted: true } } as any)).toEqual({ A: { gain: 1, muted: true } });
    for (const x of [undefined, null, {}, 'x', { A: null, B: 3 }, { C: { gain: 0, muted: true } }]) expect(normalizeBuses(x as any)).toBeUndefined();
  });
  it('Pegel und Mute eines Busses; gebraucht wird er durch Sends oder eigene Werte', () => {
    const p = createProject();
    const [t] = audio(p);
    expect(busOf(p, 'A')).toEqual({ gain: 1, muted: false });
    expect(BUS_IDS.map((id) => busInUse(p, id))).toEqual([false, false]);
    setTrackSend(p, t.id, 'A', 0.3);
    setBus(p, 'B', { muted: true });
    expect(BUS_IDS.map((id) => busInUse(p, id))).toEqual([true, true]);
    setBus(p, 'A', { gain: 0.5 });
    expect(effectiveBusGain(p, 'A')).toBe(0.5);
    setBus(p, 'A', { muted: true });
    expect(effectiveBusGain(p, 'A')).toBe(0);
    expect(busOf(p, 'A').gain).toBe(0.5); // Mute behält den Pegel
    setBus(p, 'A', { muted: false });
    expect(effectiveBusGain(p, 'A')).toBe(0.5);
  });
  it('Solo und Mute: Sends stehen unverändert im Kanalwert, der Spur-Gain davor schliesst sie', () => {
    const p = createProject();
    const [a, b] = audio(p);
    for (const t of [a, b]) setTrackSend(p, t.id, 'A', 0.5);
    setTrackSolo(p, b.id, true);
    expect(channelMixOf(p, a)).toMatchObject({ gain: 0, sends: { A: 0.5 } });
    expect(channelMixOf(p, b)).toMatchObject({ gain: 1, sends: { A: 0.5 } });
    b.muted = true;
    expect(channelMixOf(p, b).gain).toBe(0);
    expect(effectiveBusGain(p, 'A')).toBe(1); // Solo betrifft Spuren, nicht den Bus
  });
});

describe('Bearbeiten', () => {
  it('einzelne Werte ändern; zurück auf Standard = kein Eintrag', () => {
    const p = createProject();
    const [t] = audio(p);
    setTrackCompressor(p, t.id, { threshold: -30 });
    setTrackCompressor(p, t.id, { ratio: 400, makeup: NaN });
    expect(t.compressor).toEqual({ ...DEFAULT_COMPRESSOR, threshold: -30, ratio: 20 });
    setTrackCompressor(p, t.id, { ratio: DEFAULT_COMPRESSOR.ratio });
    setTrackCompressor(p, t.id, { threshold: 0 });
    expect('compressor' in t).toBe(false);
    setTrackSend(p, t.id, 'A', 1);
    setTrackSend(p, t.id, 'B', 0.2);
    setTrackSend(p, t.id, 'A', 0);
    expect(t.sends).toEqual({ B: 0.2 });
    setTrackSend(p, t.id, 'B', 0);
    expect('sends' in t).toBe(false);
    setBus(p, 'A', { gain: 0.5 });
    setBus(p, 'A', { gain: 1 });
    expect('buses' in p).toBe(false);
    expect(() => { setTrackCompressor(p, 'nix', { threshold: -9 }); setTrackSend(p, 'nix', 'A', 1); }).not.toThrow();
  });
  it('Kanalzug zurücksetzen nimmt Kompressor und Sends mit, neue Spuren sind neutral', () => {
    const p = createProject();
    const [t] = audio(p);
    setTrackCompressor(p, t.id, { threshold: -30 });
    setTrackSend(p, t.id, 'A', 1);
    resetTrackMix(p, t.id);
    const id = addTrack(p, 'audio');
    for (const x of [t, p.tracks.find((y) => y.id === id)!]) expect(channelMixOf(p, x)).toEqual({ pan: 0, eq: { lowGainDb: 0, midGainDb: 0, highGainDb: 0 }, gain: 1 });
  });
});

describe('Projektdateien', () => {
  it('alte Dateien bekommen keine neuen Felder und bleiben Zeichen für Zeichen gleich', () => {
    const p = createProject();
    const text = (x: Project) => JSON.stringify(JSON.parse(serializeProject(x)).project);
    const once = text(parseProject(file(p)));
    const q = parseProject(file(JSON.parse(once)));
    expect('buses' in q).toBe(false);
    for (const t of q.tracks) expect(['compressor' in t, 'sends' in t]).toEqual([false, false]);
    expect(text(q)).toBe(once);
    expect(JSON.parse(once)).toEqual({ ...JSON.parse(JSON.stringify(p)), master: { gain: 1 } }); // nur der Master wird wie bisher ergänzt
  });
  it('Rundlauf ist verlustfrei', () => {
    const p = createProject();
    const [t] = audio(p);
    setTrackCompressor(p, t.id, { threshold: -21.5, ratio: 3.7, attack: 0.004, release: 0.31, makeup: 4.5 });
    setTrackSend(p, t.id, 'B', 0.123);
    setBus(p, 'B', { gain: 0.8, muted: true });
    const q = parseProject(serializeProject(p));
    expect(audio(q)[0]).toMatchObject({ compressor: t.compressor, sends: { B: 0.123 } });
    expect(q.buses).toEqual({ B: { gain: 0.8, muted: true } });
  });
  it('räumt Unsinn aus Dateien auf; Spuren ohne Ton tragen keine Mischwerte', () => {
    const p: any = JSON.parse(JSON.stringify(createProject()));
    const [a, b] = p.tracks.filter((t: any) => t.kind === 'audio');
    const g = p.tracks.find((t: any) => t.kind === 'graphic');
    a.compressor = { threshold: -99, ratio: 'viel' };
    a.sends = { A: 5, X: 1 };
    b.compressor = 'an';
    b.sends = [1, 2];
    g.compressor = { threshold: -20 };
    g.sends = { A: 1 };
    p.buses = { A: { gain: -3 }, Z: { gain: 1 } };
    const q = parseProject(file(p));
    const [qa, qb] = audio(q);
    expect(qa.compressor).toEqual({ ...DEFAULT_COMPRESSOR, threshold: -60 });
    expect(qa.sends).toEqual({ A: 2 });
    expect(['compressor' in qb, 'sends' in qb]).toEqual([false, false]);
    expect(q.tracks.filter((t) => t.kind === 'graphic').some((t) => t.compressor || t.sends)).toBe(false);
    expect(q.buses).toEqual({ A: { gain: 0, muted: false } });
  });
});
