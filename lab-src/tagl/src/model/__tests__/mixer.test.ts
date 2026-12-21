import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { createProject, makeTrack } from '../defaults';
import { addTrack, setMasterGain, setTrackEq, setTrackGain, setTrackPan, setTrackSolo, resetTrackMix, clearSolo } from '../ops';
import { parseProject, serializeProject } from '../serialize';
import {
  CLIP_LEVEL, FADER_MAX_DB, anySolo, channelMixOf, clampEqDb, clampPan, clampTrackGain, dbToFader, dbToLin, effectiveTrackGain,
  faderToDb, linToDb, masterGainOf, meterPos, newMeterState, normalizeTrackMix, peakRms, stepMeter, trackAudible,
} from '../audioMix';
import { limiterMakeup } from '../../engine/dsp';
import type { Project } from '../types';

function setup() {
  const p = createProject();
  const ids = p.tracks.map((t) => t.id);
  return { p, ids };
}
const track = (p: Project, kind: string) => p.tracks.filter((t) => t.kind === kind);

describe('dB ↔ linear', () => {
  it('rechnet in beide Richtungen', () => {
    expect(dbToLin(0)).toBe(1);
    expect(dbToLin(-6.0206)).toBeCloseTo(0.5, 4);
    expect(dbToLin(6.0206)).toBeCloseTo(2, 4);
    expect(dbToLin(-100)).toBe(0);
    expect(dbToLin(-Infinity)).toBe(0);
    expect(linToDb(1)).toBe(0);
    expect(linToDb(0.1)).toBeCloseTo(-20, 6);
    expect(linToDb(0)).toBe(-Infinity);
    for (const db of [-48, -20, -6, 0, 3.5]) expect(linToDb(dbToLin(db))).toBeCloseTo(db, 9);
  });
  it('Fader-Kennlinie ist monoton und umkehrbar', () => {
    expect(faderToDb(0)).toBe(-Infinity);
    expect(faderToDb(1)).toBe(FADER_MAX_DB);
    expect(faderToDb(0.7)).toBeCloseTo(0, 9);
    let prev = -Infinity;
    for (let i = 1; i <= 100; i++) {
      const d = faderToDb(i / 100);
      expect(d).toBeGreaterThan(prev);
      prev = d;
    }
    for (const db of [-55, -30, -12, -3, 0, 4]) expect(faderToDb(dbToFader(db))).toBeCloseTo(db, 6);
  });
});

describe('Parameter-Clamping', () => {
  it('klemmt Pan, EQ und Gain und ersetzt ungültige Werte', () => {
    expect(clampPan(3)).toBe(1);
    expect(clampPan(-3)).toBe(-1);
    expect(clampPan(NaN)).toBe(0);
    expect(clampEqDb(20)).toBe(12);
    expect(clampEqDb(-20)).toBe(-12);
    expect(clampEqDb(undefined as any)).toBe(0);
    expect(clampTrackGain(5)).toBe(2);
    expect(clampTrackGain(-1)).toBe(0);
  });
  it('Ops klemmen und ändern nur die gewünschten Felder', () => {
    const { p } = setup();
    const id = track(p, 'audio')[0].id;
    const q = produce(p, (d) => {
      setTrackPan(d, id, 7);
      setTrackEq(d, id, { lowGainDb: -99, highGainDb: 5.5 });
      setTrackGain(d, id, 9);
      setMasterGain(d, 0.5);
    });
    const t = q.tracks.find((x) => x.id === id)!;
    expect(t.pan).toBe(1);
    expect(t.eq).toEqual({ lowGainDb: -12, midGainDb: 0, highGainDb: 5.5 });
    expect(t.gain).toBe(2);
    expect(q.master!.gain).toBe(0.5);
    const r = produce(q, (d) => resetTrackMix(d, id));
    expect(r.tracks.find((x) => x.id === id)).toMatchObject({ pan: 0, gain: 1, eq: { lowGainDb: 0, midGainDb: 0, highGainDb: 0 } });
    expect(p.tracks.find((x) => x.id === id)!.pan).toBe(0); // Immer: Original unverändert
  });
  it('unbekannte Spur-ID ist wirkungslos', () => {
    const { p } = setup();
    expect(() => produce(p, (d) => { setTrackPan(d, 'nix', 1); setTrackSolo(d, 'nix', true); })).not.toThrow();
  });
});

describe('Mute/Solo-Routing', () => {
  it('ohne Solo sind alle nicht stummen Spuren mit Ton hörbar; Grafik nie', () => {
    const { p } = setup();
    for (const t of p.tracks) expect(trackAudible(p, t)).toBe(t.kind !== 'graphic');
    expect(anySolo(p)).toBe(false);
  });
  it('Solo schaltet alle anderen stumm, mehrere Solo-Spuren sind zusammen hörbar', () => {
    const { p } = setup();
    const [a1, a2] = track(p, 'audio');
    const [v1] = track(p, 'video');
    let q = produce(p, (d) => setTrackSolo(d, a1.id, true));
    expect(anySolo(q)).toBe(true);
    expect(trackAudible(q, q.tracks.find((t) => t.id === a1.id)!)).toBe(true);
    expect(trackAudible(q, q.tracks.find((t) => t.id === a2.id)!)).toBe(false);
    expect(trackAudible(q, q.tracks.find((t) => t.id === v1.id)!)).toBe(false);
    q = produce(q, (d) => setTrackSolo(d, v1.id, true));
    expect(trackAudible(q, q.tracks.find((t) => t.id === a1.id)!)).toBe(true);
    expect(trackAudible(q, q.tracks.find((t) => t.id === v1.id)!)).toBe(true);
    expect(trackAudible(q, q.tracks.find((t) => t.id === a2.id)!)).toBe(false);
    q = produce(q, clearSolo);
    expect(trackAudible(q, q.tracks.find((t) => t.id === a2.id)!)).toBe(true);
  });
  it('Mute schlägt Solo; effektiver Gain = Spur-Gain oder 0', () => {
    const { p } = setup();
    const a1 = track(p, 'audio')[0];
    const q = produce(p, (d) => {
      const t = d.tracks.find((x) => x.id === a1.id)!;
      t.solo = true;
      t.muted = true;
      setTrackGain(d, a1.id, 0.5);
    });
    const t = q.tracks.find((x) => x.id === a1.id)!;
    expect(effectiveTrackGain(q, t)).toBe(0);
    const r = produce(q, (d) => { d.tracks.find((x) => x.id === a1.id)!.muted = false; });
    expect(effectiveTrackGain(r, r.tracks.find((x) => x.id === a1.id)!)).toBe(0.5);
    expect(channelMixOf(r, r.tracks.find((x) => x.id === a1.id)!)).toEqual({ pan: 0, eq: { lowGainDb: 0, midGainDb: 0, highGainDb: 0 }, gain: 0.5 });
  });
  it('neue Spuren sind neutral', () => {
    const t = makeTrack('audio', 'A');
    expect(t).toMatchObject({ pan: 0, solo: false, gain: 1, eq: { lowGainDb: 0, midGainDb: 0, highGainDb: 0 } });
    const p = produce(createProject(), (d) => void addTrack(d, 'audio'));
    expect(p.tracks.every((x) => x.pan === 0)).toBe(true);
  });
});

describe('Kompatibilität alter Projekte', () => {
  it('Spuren ohne pan/eq/master laden mit neutralen Werten', () => {
    const p = createProject();
    const old: any = JSON.parse(JSON.stringify(p));
    for (const t of old.tracks) { delete t.pan; delete t.eq; delete t.solo; }
    delete old.master;
    const q = parseProject(JSON.stringify({ format: 'nle-project', version: 1, project: old }));
    for (const t of q.tracks) {
      expect(t.pan).toBe(0);
      expect(t.eq).toEqual({ lowGainDb: 0, midGainDb: 0, highGainDb: 0 });
      expect(t.solo).toBe(false);
    }
    expect(q.master).toEqual({ gain: 1 });
    expect(masterGainOf(old)).toBe(1);
  });
  it('klemmt unsinnige Werte aus Dateien und behält gültige', () => {
    const p: any = JSON.parse(JSON.stringify(createProject()));
    p.tracks[0].pan = 5;
    p.tracks[0].eq = { lowGainDb: 40, midGainDb: 'x', highGainDb: -3 };
    p.tracks[1].pan = -0.25;
    p.master = { gain: 99 };
    const q = parseProject(JSON.stringify({ format: 'nle-project', version: 1, project: p }));
    expect(q.tracks[0].pan).toBe(1);
    expect(q.tracks[0].eq).toEqual({ lowGainDb: 12, midGainDb: 0, highGainDb: -3 });
    expect(q.tracks[1].pan).toBe(-0.25);
    expect(q.master!.gain).toBe(2);
  });
  it('Rundlauf bleibt verlustfrei', () => {
    const p = produce(createProject(), (d) => {
      const id = d.tracks[0].id;
      setTrackPan(d, id, 0.3);
      setTrackEq(d, id, { midGainDb: -4 });
      setMasterGain(d, 0.8);
    });
    const q = parseProject(serializeProject(p));
    expect(q.tracks[0].pan).toBe(0.3);
    expect(q.tracks[0].eq.midGainDb).toBe(-4);
    expect(q.master!.gain).toBe(0.8);
  });
  it('normalizeTrackMix füllt Lücken', () => {
    expect(normalizeTrackMix({})).toEqual({ pan: 0, gain: 1, eq: { lowGainDb: 0, midGainDb: 0, highGainDb: 0 } });
  });
});

describe('Metering', () => {
  it('peakRms: Sinus und Gleichstrom', () => {
    const n = 4800;
    const sine = new Float32Array(n).map((_, i) => Math.sin((2 * Math.PI * 10 * i) / n));
    const r = peakRms(sine);
    expect(r.peak).toBeCloseTo(1, 3);
    expect(r.rms).toBeCloseTo(Math.SQRT1_2, 3);
    expect(peakRms([]).peak).toBe(0);
  });
  it('Ballistik: Spitze steigt sofort, fällt mit 24 dB/s; Clip bleibt bis Reset', () => {
    const s = newMeterState();
    stepMeter(s, 0.5, 0.3, 16);
    expect(s.peakDb).toBeCloseTo(-6.02, 1);
    stepMeter(s, 0, 0, 1000);
    expect(s.peakDb).toBeCloseTo(-6.02 - 24, 1);
    expect(s.clipped).toBe(false);
    stepMeter(s, CLIP_LEVEL, 0.7, 16);
    expect(s.clipped).toBe(true);
    stepMeter(s, 0, 0, 16);
    expect(s.clipped).toBe(true);
    s.clipped = false;
    expect(s.clipped).toBe(false);
    expect(meterPos(0)).toBe(1);
    expect(meterPos(-60)).toBe(0);
    expect(meterPos(-Infinity)).toBe(0);
  });
});

describe('Limiter', () => {
  it('Makeup-Ausgleich ist eine kleine Absenkung', () => {
    const g = limiterMakeup();
    expect(g).toBeLessThan(1);
    expect(g).toBeGreaterThan(0.9);
  });
});
