import { describe, expect, it } from 'vitest';
import { channelMixOf, dbToLin, effectiveTrackGain, isAutomated, trackGainAt } from '../audioMix';
import { cleanGainKeyframes, clearGainKeys, removeGainKey, rippleGainKeys, setGainKey, thinRide, writeRide } from '../automation';
import { createProject } from '../defaults';
import { evalKeyframes } from '../keyframes';
import { addMarker } from '../markers';
import { resetTrackMix } from '../ops';
import * as seq from '../sequence';
import { parseProject, serializeProject } from '../serialize';
import { audioTracks } from '../tracks';
import type { Asset, Keyframe, Project, Track } from '../types';

const k = (t: number, v: number, extra: Partial<Keyframe> = {}): Keyframe => ({ t, v, ease: 'linear', ...extra });
const hold = { ease: 'hold', interpolation: 'hold' } as const;
const at = (list: readonly Keyframe[], f: number) => evalKeyframes(list, f, NaN);

function setup() {
  const p = createProject();
  const a: Asset = { id: 'm', name: 'm.mp4', kind: 'video', size: 1, lastModified: 0, duration: 40, width: 1920, height: 1080, audio: true };
  p.assets = { m: a };
  const [t1, t2] = audioTracks(p);
  const v1 = p.tracks.find((t) => t.kind === 'video')!;
  const put = (start: number, len: number, mode: 'overwrite' | 'insert' = 'overwrite') => seq.editFromSource(p, { assetId: 'm', sourceIn: 100, sourceOut: 100 + len, at: start, videoTrack: v1.id, audioTrack: t1.id }, { mode });
  return { p, t1, t2, v1, put };
}

describe('Pegelautomation: Auswertung', () => {
  it('gilt anstelle des festen Spur-Pegels; ohne Keyframes ändert sich nichts', () => {
    const t = { gain: 0.5 } as Track;
    expect(isAutomated(t)).toBe(false);
    expect(trackGainAt(t, 100)).toBe(0.5);
    t.gainKeyframes = [];
    expect(isAutomated(t)).toBe(false);
    t.gainKeyframes = [k(100, 1), k(200, 0)];
    expect(isAutomated(t)).toBe(true);
    expect([0, 100, 125, 150, 200, 999].map((f) => trackGainAt(t, f))).toEqual([1, 1, 0.75, 0.5, 0, 0]);
  });

  it('nutzt die Kurven der Clip-Keyframes: Halten, Weich, Bézier', () => {
    const t = (extra: Partial<Keyframe>) => ({ gain: 1, gainKeyframes: [k(0, 0, extra), k(100, 1)] }) as unknown as Track;
    expect(trackGainAt(t(hold), 99)).toBe(0);
    expect(trackGainAt(t(hold), 100)).toBe(1);
    expect(trackGainAt(t({ ease: 'easeInOut' }), 25)).toBeCloseTo(0.15625, 9);
    const b = t({ interpolation: 'bezier', bezier: [0.42, 0, 0.58, 1] });
    expect(trackGainAt(b, 50)).toBeCloseTo(0.5, 6);
    expect(trackGainAt(b, 20)).toBeLessThan(0.1);
  });

  it('überschwingende Kurven bleiben im Bereich des Reglers (0 bis +6 dB)', () => {
    const t = { gain: 1, gainKeyframes: [k(0, 1, { interpolation: 'bezier', bezier: [0.3, 2, 0.6, 2] }), k(100, 2)] } as unknown as Track;
    const v = Array.from({ length: 101 }, (_, f) => trackGainAt(t, f));
    expect(Math.max(...v)).toBe(2);
    expect(Math.min(...v)).toBeGreaterThanOrEqual(0);
  });

  it('der Spur-Gain-Knoten regelt bei Automation nur noch Mute und Solo', () => {
    const { p, t1, t2 } = setup();
    t1.gain = 0.3;
    expect(effectiveTrackGain(p, t1)).toBe(0.3);
    t1.gainKeyframes = [k(10, 0.8)];
    expect(effectiveTrackGain(p, t1)).toBe(1);
    expect(channelMixOf(p, t1).gain).toBe(1);
    t1.muted = true;
    expect(effectiveTrackGain(p, t1)).toBe(0);
    t1.muted = false;
    t2.solo = true;
    expect(effectiveTrackGain(p, t1)).toBe(0);
  });
});

describe('Pegelautomation: Projektdatei', () => {
  it('ältere Dateien bleiben unverändert, neue überstehen Speichern und Laden', () => {
    const { p, t1 } = setup();
    const old = parseProject(serializeProject(p));
    expect(old.tracks.some((t) => 'gainKeyframes' in t)).toBe(false);
    t1.gainKeyframes = [k(0, 1), k(50, 0.2, { interpolation: 'bezier', bezier: [0.1, 0.2, 0.3, 0.4] }), k(90, 1)];
    const back = parseProject(serializeProject(p));
    expect(back.tracks).toEqual(p.tracks);
  });

  it('kaputte Einträge werden bereinigt', () => {
    expect(cleanGainKeyframes('x')).toBeUndefined();
    expect(cleanGainKeyframes([])).toBeUndefined();
    expect(cleanGainKeyframes([{ t: 'a', v: 1 }, null])).toBeUndefined();
    expect(cleanGainKeyframes([{ t: 80.4, v: 9 }, { t: -5, v: -1, ease: 'quatsch' }, { t: 80, v: 0.5, ease: 'linear', interpolation: 'nie' }])).toEqual([k(0, 0), k(80, 0.5)]);
  });

  it('nur auf Spuren mit Ton', () => {
    const { p } = setup();
    const g = p.tracks.find((t) => t.kind === 'graphic')!;
    g.gainKeyframes = [k(0, 0.5)];
    expect(parseProject(serializeProject(p)).tracks.find((t) => t.id === g.id)).not.toHaveProperty('gainKeyframes');
  });
});

describe('Pegelautomation: Bearbeiten', () => {
  it('Keyframes setzen, ändern, löschen; der letzte wird zum festen Pegel', () => {
    const t = { gain: 1 } as Track;
    setGainKey(t, 50, 0.5);
    setGainKey(t, 10.4, 1);
    setGainKey(t, 50, 0.4);
    expect(t.gainKeyframes).toEqual([k(10, 1), k(50, 0.4)]);
    removeGainKey(t, 10);
    removeGainKey(t, 99);
    expect(t.gainKeyframes).toEqual([k(50, 0.4)]);
    removeGainKey(t, 50);
    expect(t).toEqual({ gain: 0.4 });
  });

  it('ein Punkt mitten in einem gehaltenen Abschnitt führt dessen Verlauf weiter', () => {
    const t = { gain: 1, gainKeyframes: [k(0, 1, hold), k(100, 0.2)] } as unknown as Track;
    setGainKey(t, 50, 1);
    expect(trackGainAt(t, 99)).toBe(1);
  });

  it('Automation beenden und Kanalzug zurücksetzen', () => {
    const { p, t1 } = setup();
    t1.gainKeyframes = [k(0, 1), k(50, 0.2)];
    clearGainKeys(t1, 0.6);
    expect(t1.gain).toBe(0.6);
    expect(isAutomated(t1)).toBe(false);
    t1.gainKeyframes = [k(0, 1)];
    resetTrackMix(p, t1.id);
    expect(t1.gain).toBe(1);
    expect(isAutomated(t1)).toBe(false);
  });
});

describe('Pegelautomation: Einfügen und Nachrücken', () => {
  const list = [k(20, 1), k(60, 0.2), k(120, 0.2), k(160, 1.5, hold), k(200, 0.5)];

  it.each([[0, 30], [10, 30], [40, 25], [60, 1], [90, 50], [140, 7], [180, 40], [260, 10]])('Platz schaffen bei %i um %i Frames: davor und danach bleibt jeder Frame gleich laut', (from, len) => {
    const r = rippleGainKeys(list, from, len);
    for (let f = 0; f < from; f++) expect(at(r, f), `Frame ${f}`).toBeCloseTo(at(list, f), 6);
    for (let f = from; f < 300; f++) expect(at(r, f + len), `Frame ${f}`).toBeCloseTo(at(list, f), 6);
    expect(r.every((x, i) => Number.isInteger(x.t) && (!i || x.t > r[i - 1].t))).toBe(true);
  });

  it.each([[30, 30], [50, 20], [70, 55], [150, 40], [170, 1], [240, 200], [260, 10], [300, 280]])('Stück bis %i, %i Frames lang, herausnehmen', (end, len) => {
    const r = rippleGainKeys(list, end, -len);
    const a = end - len;
    for (let f = 0; f < a; f++) expect(at(r, f), `Frame ${f}`).toBeCloseTo(at(list, f), 6);
    for (let f = end; f < 400; f++) expect(at(r, f - len), `Frame ${f}`).toBeCloseTo(at(list, f), 6);
    expect(r.every((x, i) => Number.isInteger(x.t) && x.t >= 0 && (!i || x.t > r[i - 1].t))).toBe(true);
  });

  it('wo die Linie waagrecht liegt, entstehen keine zusätzlichen Punkte', () => {
    expect(rippleGainKeys(list, 90, 50)).toEqual([k(20, 1), k(60, 0.2), k(170, 0.2), k(210, 1.5, hold), k(250, 0.5)]);
    expect(rippleGainKeys(list, 10, 5).map((x) => x.t)).toEqual([25, 65, 125, 165, 205]);
    expect(rippleGainKeys([], 10, 5)).toEqual([]);
  });

  it('Einfügen, Extrahieren und Ripple-Löschen nehmen die Automation wie die Marken mit', () => {
    const { p, t1, t2, put } = setup();
    put(0, 100);
    put(100, 100);
    t1.gainKeyframes = [k(120, 1), k(140, 0.3)];
    t2.gainKeyframes = [k(150, 0.5), k(170, 1)];
    addMarker(p, 130);
    put(50, 40, 'insert');
    expect([t1, t2].map((t) => t.gainKeyframes!.map((x) => x.t))).toEqual([[160, 180], [190, 210]]);
    expect(p.markers![0].frame).toBe(170);
    expect(seq.extractRange(p, 50, 90, p.tracks.map((t) => t.id)).ok).toBe(true);
    expect([t1, t2].map((t) => t.gainKeyframes!.map((x) => x.t))).toEqual([[120, 140], [150, 170]]);
    const first = Object.values(p.clips).filter((c) => c.start === 0).map((c) => c.id);
    const len = Object.values(p.clips).find((c) => c.start === 0)!.duration;
    seq.rippleDeleteClips(p, first);
    expect(t1.gainKeyframes!.map((x) => x.t)).toEqual([120 - len, 140 - len]);
  });

  it('Spuren ohne Sync-Sperre und gesperrte Spuren bleiben stehen', () => {
    const { p, t1, t2, put } = setup();
    put(0, 100);
    t1.gainKeyframes = [k(120, 1)];
    t2.gainKeyframes = [k(150, 0.5)];
    t2.syncLock = false;
    put(0, 30, 'insert');
    expect([t1.gainKeyframes![0].t, t2.gainKeyframes![0].t]).toEqual([150, 150]);
  });

  it('Umordnen innerhalb der Spur lässt Marken und Automation stehen', () => {
    const { p, t1, put } = setup();
    const [v, a] = put(0, 50);
    put(50, 50);
    put(100, 50);
    addMarker(p, 180);
    t1.gainKeyframes = [k(160, 1), k(190, 0.2)];
    expect(seq.moveClipsTo(p, [{ id: v.id, start: 100, trackId: v.trackId }, { id: a.id, start: 100, trackId: a.trackId }], { mode: 'insert', onlyDest: true, closeOrigin: true })).toBe(true);
    expect(p.clips[v.id].start).toBe(50);
    expect(p.markers![0].frame).toBe(180);
    expect(t1.gainKeyframes!.map((x) => x.t)).toEqual([160, 190]);
  });

  it('Ripple-Trimmen: rechte und linke Kante', () => {
    const { p, t1, put } = setup();
    const [v] = put(0, 100);
    put(100, 100);
    t1.gainKeyframes = [k(150, 1), k(170, 0.2)];
    seq.rippleEdges(p, seq.linkedEdges(p, { id: v.id, side: 'r' }), -30);
    expect(t1.gainKeyframes!.map((x) => x.t)).toEqual([120, 140]);
    seq.rippleEdges(p, seq.linkedEdges(p, { id: v.id, side: 'l' }), 20);
    expect(t1.gainKeyframes!.map((x) => x.t)).toEqual([100, 120]);
    seq.rippleEdges(p, seq.linkedEdges(p, { id: v.id, side: 'l' }), -20);
    expect(t1.gainKeyframes!.map((x) => x.t)).toEqual([120, 140]);
  });
});

describe('Mitschreiben am Regler', () => {
  const db = (d: number) => dbToLin(d);

  it('gerade Strecken werden zu zwei Punkten, Ecken bleiben', () => {
    const flat = Array.from({ length: 100 }, (_, i) => ({ t: i, v: 0.5 }));
    expect(thinRide(flat)).toEqual([{ t: 0, v: 0.5 }, { t: 99, v: 0.5 }]);
    const duck = Array.from({ length: 200 }, (_, i) => ({ t: i, v: i < 50 ? 1 : i < 75 ? 1 - (i - 50) * 0.03 : 0.25 }));
    const r = thinRide(duck);
    expect(r.length).toBeLessThan(8);
    for (const x of duck) expect(Math.abs(at(r.map((y) => k(y.t, y.v)), x.t) - x.v)).toBeLessThan(0.05);
  });

  it('ersetzt den überfahrenen Bereich und lässt alles davor unverändert', () => {
    const t = { gain: 1, gainKeyframes: [k(0, 1), k(100, 0.5), k(150, 0.9), k(400, 1)] } as unknown as Track;
    const ride = Array.from({ length: 60 }, (_, i) => ({ t: 120 + i, v: db(-20) }));
    const out = writeRide(t, ride, 25);
    for (let f = 0; f < 120; f++) expect(at(out, f), `Frame ${f}`).toBeCloseTo(trackGainAt(t, f), 6);
    for (let f = 120; f < 180; f++) expect(at(out, f)).toBeCloseTo(db(-20), 6);
    // eine halbe Sekunde nach dem Loslassen wieder auf dem alten Verlauf
    for (let f = 192; f < 420; f++) expect(at(out, f), `Frame ${f}`).toBeCloseTo(trackGainAt(t, f), 6);
    expect(out.some((x) => x.t === 150)).toBe(false);
  });

  it('ohne spätere Keyframes gilt der letzte Wert weiter', () => {
    const t = { gain: 1, gainKeyframes: [k(0, 1)] } as unknown as Track;
    const out = writeRide(t, [{ t: 50, v: 1 }, { t: 60, v: 0.5 }, { t: 60, v: 0.4 }], 25);
    expect(at(out, 49)).toBe(1);
    expect(at(out, 60)).toBe(0.4);
    expect(at(out, 5000)).toBe(0.4);
    expect(writeRide(t, [], 25)).toEqual(t.gainKeyframes);
  });
});

describe('Projekt bleibt ohne Automation neutral', () => {
  it('Ripple legt keine Felder an', () => {
    const { p, put } = setup();
    put(0, 100);
    put(20, 30, 'insert');
    expect((p as Project).tracks.some((t) => 'gainKeyframes' in t)).toBe(false);
  });
});
