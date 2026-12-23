import { describe, expect, it } from 'vitest';
import { FPS, live, offline } from '../../engine/__tests__/gainTimeline';
import { trackGainAt } from '../audioMix';
import { rippleGainKeys, setGainKey } from '../automation';
import { createProject } from '../defaults';
import { DEFAULT_DUCKING, DUCK_RANGE, applyDucking, compactDucking, duckKeys, duckTargets, isDucked, normalizeDucking, patchDucking, removeDucking, speechRegions, unduckKeys, type Region } from '../ducking';
import { addClipFromRange, addTrack } from '../ops';
import { parseProject, serializeProject } from '../serialize';
import { setClipRole, setTrackRole } from '../sound';
import type { AudioRole, Ducking, Keyframe, Project } from '../types';

const D: Ducking = { threshold: -40, reduction: 12, attack: 0.4, release: 0.8 };
const LOW = 10 ** (-12 / 20);
const file = (project: unknown) => JSON.stringify({ format: 'nle-project', version: 1, project });
const k = (t: number, v: number, extra: Partial<Keyframe> = {}): Keyframe => ({ t, v, ease: 'linear', ...extra });
/** Dialogpegel: laut an den genannten Frames, sonst leise */
const levels = (total: number, ...on: [number, number][]) => Float32Array.from({ length: total }, (_, f) => (on.some(([a, b]) => f >= a && f < b) ? -20 : -70));
/** kleine Pseudozufallsfolge */
const random = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

describe('Werte', () => {
  it('Standard wird nicht gespeichert, Ungültiges geklemmt oder ersetzt', () => {
    expect(compactDucking(undefined)).toBeUndefined();
    expect(compactDucking({ ...DEFAULT_DUCKING })).toBeUndefined();
    expect(compactDucking({ threshold: -500, reduction: 'x', attack: 0, release: 99, fremd: 1 })).toEqual({ threshold: DUCK_RANGE.threshold[0], reduction: 12, attack: DUCK_RANGE.attack[0], release: DUCK_RANGE.release[1] });
    expect(patchDucking({ ...DEFAULT_DUCKING, reduction: 20 }, { reduction: 12 })).toBeUndefined();
    expect(normalizeDucking(null)).toEqual(DEFAULT_DUCKING);
  });
  it('alte Projekte laden ohne neue Felder; Werte und Absenkungen überstehen Speichern und Laden', () => {
    const p = parseProject(file(createProject()));
    expect('ducking' in p).toBe(false);
    expect(p.tracks.some((t) => 'role' in t)).toBe(false);
    const music = p.tracks.find((t) => t.kind === 'audio')!;
    p.ducking = { ...DEFAULT_DUCKING, reduction: 18 };
    music.gainKeyframes = duckKeys({ gain: 1, gainKeyframes: [k(0, 0.8), k(60, 0.4, { interpolation: 'bezier', bezier: [0.4, 0, 0.6, 1] }), k(300, 1)] }, [{ start: 50, end: 100 }], FPS, D);
    const q = parseProject(serializeProject(p));
    expect(q.ducking).toEqual(p.ducking);
    expect(q.tracks.find((t) => t.id === music.id)!.gainKeyframes).toEqual(music.gainKeyframes);
  });
  it('beschädigte Angaben an Keyframes fallen weg', () => {
    const p = createProject() as any;
    p.tracks.find((t: any) => t.kind === 'audio').gainKeyframes = [{ ...k(0, 1), duck: 'ja' }, { ...k(10, 1), duck: { low: true, was: { v: 'x' } } }, { ...k(20, 1), duck: { low: false, was: { v: 99, ease: 'linear' } } }];
    const list = parseProject(file(p)).tracks.find((t) => t.kind === 'audio')!.gainKeyframes!;
    expect(list.map((x) => x.duck)).toEqual([undefined, { low: true }, { low: false, was: { v: 2, ease: 'linear' } }]);
  });
});

describe('Sprache finden', () => {
  it('ab der Schwelle, ohne einzelne Knackser, kurze Pausen überbrückt', () => {
    // Attack 10, Release 20, dazwischen 13 Frames oben: Pausen unter 43 Frames bleiben unten
    expect(speechRegions(levels(500, [20, 60], [80, 100], [200, 202], [300, 330]), FPS, D)).toEqual([{ start: 20, end: 100 }, { start: 300, end: 330 }]);
    expect(speechRegions(levels(200, [0, 10], [53, 60]), FPS, D)).toEqual([{ start: 0, end: 10 }, { start: 53, end: 60 }]);
    expect(speechRegions(levels(200, [0, 10], [52, 60]), FPS, D)).toEqual([{ start: 0, end: 60 }]);
    expect(speechRegions(levels(100, [90, 100]), FPS, D)).toEqual([{ start: 90, end: 100 }]); // bis zum letzten Frame
  });
  it('die Schwelle entscheidet, Stille zählt nie', () => {
    const l = Float32Array.from({ length: 100 }, (_, f) => (f < 50 ? -35 : -Infinity));
    expect(speechRegions(l, FPS, D)).toEqual([{ start: 0, end: 50 }]);
    expect(speechRegions(l, FPS, { ...D, threshold: -30 })).toEqual([]);
  });
});

describe('Keyframes', () => {
  const one: Region[] = [{ start: 100, end: 200 }];
  it('unten beim ersten Wort, nach dem letzten zurück', () => {
    const list = duckKeys({ gain: 0.8 }, one, FPS, D)!;
    expect(list.map((x) => [x.t, x.duck!.low])).toEqual([[90, false], [100, true], [200, true], [220, false]]);
    const t = { gain: 0.8, gainKeyframes: list };
    for (const f of [0, 89, 90, 220, 500]) expect(trackGainAt(t, f)).toBeCloseTo(0.8, 9);
    for (const f of [100, 150, 200]) expect(trackGainAt(t, f)).toBeCloseTo(0.8 * LOW, 9);
    expect(trackGainAt(t, 95)).toBeCloseTo((0.8 * (1 + LOW)) / 2, 9);
  });
  it('am Anfang der Sequenz beginnt die Musik schon leise oder kürzt den Weg nach unten', () => {
    expect(duckKeys({ gain: 1 }, [{ start: 0, end: 30 }], FPS, D)!.map((x) => x.t)).toEqual([0, 30, 50]);
    expect(duckKeys({ gain: 1 }, [{ start: 4, end: 30 }], FPS, D)!.map((x) => x.t)).toEqual([0, 4, 30, 50]);
  });
  it('ohne Dialog oder ohne Absenkung bleibt die Automation, wie sie war', () => {
    const base = [k(10, 1), k(50, 0.5)];
    expect(duckKeys({ gain: 1, gainKeyframes: base }, [], FPS, D)).toEqual(base);
    expect(duckKeys({ gain: 1, gainKeyframes: base }, one, FPS, { ...D, reduction: 0 })).toEqual(base);
    expect(duckKeys({ gain: 1 }, [], FPS, D)).toBeUndefined();
  });
  it('eigene Keyframes: ausserhalb unverändert, in der Absenkung anteilig tiefer', () => {
    const base = [k(0, 0.2), k(50, 1), k(150, 0.5), k(200, 0.6), k(400, 1.5)];
    const t = { gain: 1, gainKeyframes: duckKeys({ gain: 1, gainKeyframes: base }, one, FPS, D)! };
    const old = { gain: 1, gainKeyframes: base };
    for (let f = 0; f < 420; f++) {
      if (f <= 90 || f >= 220) expect(trackGainAt(t, f)).toBeCloseTo(trackGainAt(old, f), 9);
      if (f >= 100 && f <= 200) expect(trackGainAt(t, f)).toBeCloseTo(trackGainAt(old, f) * LOW, 9);
    }
  });
  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('beliebige Automation und Dialoge (Folge %i)', (seed) => {
    const r = random(seed * 5501);
    const curve = (): Partial<Keyframe> => (r() < 0.5 ? {} : r() < 0.5 ? { ease: 'hold', interpolation: 'hold' } : { interpolation: 'bezier', bezier: [0.42, 0, 0.58, 1] });
    const times = [...new Set(Array.from({ length: Math.floor(r() * 9) }, () => Math.floor(r() * 900)))].sort((a, b) => a - b);
    const base = times.length ? times.map((t) => k(t, r() * 2, curve())) : undefined;
    const d: Ducking = { threshold: -50 + r() * 20, reduction: 1 + r() * 39, attack: 0.04 + r() * 1.5, release: 0.1 + r() * 3 };
    const l = Float32Array.from({ length: 900 }, () => -90);
    for (let i = 0; i < 12; i++) l.fill(-60 + r() * 50, Math.floor(r() * 900), Math.floor(r() * 900));
    const regions = speechRegions(l, FPS, d);
    const track = { gain: r() * 2, gainKeyframes: base };
    const list = duckKeys(track, regions, FPS, d);
    // ein Punkt je Frame, der Reihe nach
    expect((list ?? []).every((x, i, a) => Number.isInteger(x.t) && x.t >= 0 && x.v >= 0 && x.v <= 2 && (!i || x.t > a[i - 1].t))).toBe(true);
    // nochmals erzeugen ändert nichts, entfernen stellt alles genau wieder her
    expect(duckKeys({ ...track, gainKeyframes: list }, regions, FPS, d)).toEqual(list);
    expect(unduckKeys(list)).toEqual(base);
    // Sprache liegt überall in einer Absenkung, und dort ist es um den gewünschten Betrag leiser
    const low = 10 ** (-d.reduction / 20);
    for (const { start, end } of regions) for (const f of [start, end]) expect(trackGainAt({ ...track, gainKeyframes: list }, f)).toBeCloseTo(trackGainAt(track, f) * low, 9);
    for (let f = 0; f < 900; f++) if (l[f] >= d.threshold && f && f < 899 && l[f - 1] >= d.threshold && l[f + 1] >= d.threshold) expect(regions.some((x) => f >= x.start && f < x.end)).toBe(true);
    // Wiedergabe in Häppchen und Export am Stück setzen denselben Verlauf
    const ducked = { ...track, gainKeyframes: list };
    const whole = offline(ducked, 0, 900);
    for (const from of [0, 137, 612]) {
      const play = live(ducked, from, 3.5, 1, 900);
      for (let f = from; f < 895; f += 0.5) expect(play.at(3.5 + (f - from) / FPS)).toBeCloseTo(whole.at(f / FPS), 9);
    }
  });
});

describe('Nach dem Erzeugen von Hand geändert', () => {
  const one: Region[] = [{ start: 100, end: 200 }];
  it('ein eigener Keyframe in der Absenkung fällt mit ihr weg, einer daneben bleibt', () => {
    const t = { gain: 1, gainKeyframes: duckKeys({ gain: 1 }, one, FPS, D)! };
    setGainKey(t, 150, 0.05);
    setGainKey(t, 300, 0.7);
    expect(unduckKeys(t.gainKeyframes)).toEqual([k(300, 0.7)]);
    const again = duckKeys(t, one, FPS, D)!;
    expect(again.map((x) => x.t)).toEqual([90, 100, 200, 220, 300]);
  });
  it('nach Einfügen und Herausschneiden rückt die Absenkung mit und lässt sich weiterhin entfernen', () => {
    const base = [k(0, 1), k(400, 0.5)];
    const list = duckKeys({ gain: 1, gainKeyframes: base }, one, FPS, D)!;
    for (const [from, delta] of [[50, 30], [150, 40], [160, -20], [240, -100], [95, 10]] as const) {
      const moved = rippleGainKeys(list, from, delta);
      const rest = unduckKeys(moved);
      expect(rest?.some((x) => x.duck)).not.toBe(true);
      const t = { gain: 1, gainKeyframes: rest };
      // die eigene Linie sinkt gleichmässig von 1 auf 0,5: nirgends bleibt ein Loch der Absenkung zurück
      for (let f = 0; f < 400; f++) expect(trackGainAt(t, f)).toBeGreaterThan(0.49);
    }
  });
});

describe('Projekt', () => {
  const setup = () => {
    const p = createProject();
    p.assets.a = { id: 'a', name: 'a.wav', kind: 'audio', size: 1, lastModified: 0, duration: 40 };
    const [a1, a2] = p.tracks.filter((t) => t.kind === 'audio').map((t) => t.id);
    const a3 = addTrack(p, 'audio');
    const put = (trackId: string, at: number) => addClipFromRange(p, { assetId: 'a', sourceInFrame: 0, sourceOutFrame: 200, trackId, timelineStartFrame: at })!.id;
    return { p, a1, a2, a3, put };
  };
  const at = (p: Project, id: string) => p.tracks.find((t) => t.id === id)!;
  it('trifft nur Spuren mit Musik oder SFX, die selbst keinen Dialog tragen', () => {
    const { p, a1, a2, a3, put } = setup();
    const roles = (o: Record<string, AudioRole>) => Object.entries(o).forEach(([id, r]) => setTrackRole(p, id, r));
    roles({ [a1]: 'dialogue', [a2]: 'music', [a3]: 'ambience' });
    expect(duckTargets(p).targets.map((t) => t.id)).toEqual([a2]);
    roles({ [a3]: 'sfx' });
    expect(duckTargets(p).targets.map((t) => t.id)).toEqual([a2, a3]);
    const c = put(a2, 0);
    put(a2, 300);
    setClipRole(p, [c], 'dialogue');
    expect(duckTargets(p)).toMatchObject({ targets: [{ id: a3 }], mixed: [{ id: a2 }] });
    setTrackRole(p, a2, undefined);
    expect(duckTargets(p).mixed).toHaveLength(0);
    setClipRole(p, [c], 'music'); // Rolle nur am Clip genügt
    expect(duckTargets(p).targets.map((t) => t.id)).toContain(a2);
    at(p, a2).locked = true;
    expect(duckTargets(p).targets.map((t) => t.id)).toEqual([a3]);
  });
  it('erzeugen, neu erzeugen und entfernen; der feste Spur-Pegel bleibt', () => {
    const { p, a1, a2, a3 } = setup();
    setTrackRole(p, a1, 'dialogue');
    setTrackRole(p, a2, 'music');
    at(p, a2).gain = 0.5;
    at(p, a3).gainKeyframes = [k(10, 1), k(20, 0.3)];
    const before = JSON.stringify(p);
    expect(applyDucking(p, levels(600, [100, 200], [400, 450]))).toEqual({ dips: 2, tracks: 1 });
    expect(p.tracks.filter(isDucked).map((t) => t.id)).toEqual([a2]);
    expect(at(p, a2).gain).toBe(0.5);
    applyDucking(p, levels(600, [100, 200]));
    expect(at(p, a2).gainKeyframes).toHaveLength(4);
    setTrackRole(p, a2, undefined); // keine Musik mehr: beim nächsten Erzeugen verschwindet die Absenkung
    setTrackRole(p, a3, 'sfx');
    applyDucking(p, levels(600, [100, 200]));
    expect(p.tracks.filter(isDucked).map((t) => t.id)).toEqual([a3]);
    setTrackRole(p, a3, undefined);
    setTrackRole(p, a2, 'music');
    removeDucking(p);
    expect(JSON.stringify(p)).toBe(before);
  });
});
