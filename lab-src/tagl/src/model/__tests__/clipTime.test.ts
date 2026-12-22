import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { addTrack, addClipFromRange, clipEnd, moveTrack, setClipReverse, setClipSpeed, splitClip, trimClip, trimLimits } from '../ops';
import { audioStartFrame, clipSpeed, normalizeSpeed, sourceFrame, sourceHandles } from '../clipTime';
import { evaluateFrame } from '../../engine/evaluate';
import { parseProject, serializeProject } from '../serialize';
import { collectAudioSegments } from '../../export/audioRender';
import type { MediaClip, Project } from '../types';

const FPS = 25;
function setup(dur = 10) {
  const p = createProject();
  p.fps = FPS;
  p.assets = { v1: { id: 'v1', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: dur, width: 1920, height: 1080 } };
  const vt = p.tracks.find((t) => t.kind === 'video')!.id;
  return { p, vt };
}
function put(p: Project, vt: string, srcIn: number, len: number, at = 0, extra: Partial<MediaClip> = {}): MediaClip {
  const c = addClipFromRange(p, { assetId: 'v1', sourceInFrame: srcIn, sourceOutFrame: srcIn + len, trackId: vt, timelineStartFrame: at, mode: 'both' }) as MediaClip;
  Object.assign(c, extra);
  return c;
}

describe('sourceFrame', () => {
  const c = { srcIn: 100, duration: 50 };
  it('Standard = unverändert', () => {
    expect(sourceFrame(c, 0)).toBe(100);
    expect(sourceFrame(c, 49)).toBe(149);
  });
  it('Tempo skaliert linear', () => {
    expect(sourceFrame({ ...c, speed: 2 }, 10)).toBe(120);
    expect(sourceFrame({ ...c, speed: 0.5 }, 10)).toBe(105);
  });
  it('rückwärts spiegelt exakt (speed 1)', () => {
    const r = { ...c, reverse: true };
    expect(sourceFrame(r, 0)).toBe(149);
    expect(sourceFrame(r, 49)).toBe(100);
    for (let l = 0; l < 50; l++) expect(sourceFrame(r, l)).toBe(sourceFrame(c, 49 - l));
  });
  it('rückwärts mit Tempo bleibt im Quellbereich [srcIn, srcIn + duration·speed]', () => {
    const r = { ...c, reverse: true, speed: 2 };
    expect(sourceFrame(r, 49)).toBe(100);
    expect(sourceFrame(r, 0)).toBe(100 + 49 * 2);
    expect(audioStartFrame(r, 0)).toBe(100 + 50 * 2); // Ton beginnt am oberen Ende
    expect(audioStartFrame(c, 0)).toBe(100);
  });
  it('linear auch ausserhalb des Clips (Überblend-Partner)', () => {
    expect(sourceFrame(c, -5)).toBe(95);
    expect(sourceFrame({ ...c, reverse: true }, -5)).toBe(154);
    expect(sourceFrame({ ...c, reverse: true }, 55)).toBe(94);
  });
  it('Tempo wird normalisiert', () => {
    expect(normalizeSpeed(undefined)).toBe(1);
    expect(normalizeSpeed(NaN)).toBe(1);
    expect(normalizeSpeed(0)).toBe(0.1);
    expect(normalizeSpeed(99)).toBe(10);
    expect(clipSpeed({ speed: 0.5 })).toBe(0.5);
  });
  it('Spielraum im Quellmaterial', () => {
    expect(sourceHandles({ srcIn: 50, duration: 100, speed: 2 }, 400)).toEqual({ low: 25, high: 75 });
    expect(sourceHandles({ srcIn: 0, duration: 10 }, null)).toEqual({ low: 0, high: Infinity });
  });
});

describe('Tempo/Rückwärts in evaluateFrame', () => {
  it('Bild- und Tonposition folgen sourceFrame', () => {
    const { p, vt } = setup();
    const c = put(p, vt, 50, 100, 0, { speed: 2 });
    const st = evaluateFrame(p, 10);
    expect(st.visual[0].srcSeconds).toBeCloseTo((50 + 20) / FPS, 9);
    expect(st.audio[0].srcSeconds).toBeCloseTo((50 + 20) / FPS, 9);
    expect(c.speed).toBe(2);
  });
  it('Ton: rate/reverse werden mitgegeben, Rückwärts startet am oberen Frame-Ende', () => {
    const { p, vt } = setup();
    const c = put(p, vt, 0, 50, 0, { speed: 2, reverse: true });
    c.gain = 1;
    const a = evaluateFrame(p, 0).audio[0];
    expect(a.rate).toBe(2);
    expect(a.reverse).toBe(true);
    expect(a.srcSeconds).toBeCloseTo((0 + 50 * 2) / FPS, 9);
  });
  it('Export-Segmente übernehmen Tempo und Richtung', () => {
    const { p, vt } = setup();
    put(p, vt, 25, 50, 0, { speed: 0.5, reverse: true });
    const segs = collectAudioSegments(p, 50);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({ rate: 0.5, reverse: true });
    expect(segs[0].srcStart).toBeCloseTo((25 + 50 * 0.5) / FPS, 9);
  });
});

describe('setClipSpeed / setClipReverse', () => {
  it('Länge folgt dem Tempo, Quellbereich bleibt', () => {
    const { p, vt } = setup();
    const c = put(p, vt, 0, 100);
    expect(setClipSpeed(p, c.id, 2)).toBe(true);
    expect(c.duration).toBe(50);
    expect(setClipSpeed(p, c.id, 0.5)).toBe(true);
    expect(c.duration).toBe(200);
    expect(setClipSpeed(p, c.id, 0.5)).toBe(false);
  });
  it('wird durch den nächsten Clip und das Medienende begrenzt', () => {
    const { p, vt } = setup(); // 250 Frames Material
    const a = put(p, vt, 0, 50, 0);
    put(p, vt, 0, 20, 60);
    setClipSpeed(p, a.id, 0.25); // wünscht 200 Frames, Platz bis 60
    expect(a.duration).toBe(60);
    const { p: p2, vt: v2 } = setup();
    const b = put(p2, v2, 200, 50, 0);
    setClipSpeed(p2, b.id, 0.5); // wünscht 100 Frames, Material reicht nur 50 Quellframes / 0.5 = 100 → ok
    expect(b.duration).toBe(100);
    setClipSpeed(p2, b.id, 0.25); // 50/0.25 = 200 → Quellmaterial: (250-200)/0.25 = 200
    expect(b.duration).toBe(200);
  });
  it('Tempo wird auf 0.1…10 geklemmt; Mindestlänge 1 Frame', () => {
    const { p, vt } = setup();
    const c = put(p, vt, 0, 2);
    setClipSpeed(p, c.id, 100);
    expect(c.speed).toBe(10);
    expect(c.duration).toBe(1);
  });
  it('nur für Video/Audio, nicht auf gesperrten Spuren', () => {
    const { p, vt } = setup();
    const c = put(p, vt, 0, 10);
    p.tracks.find((t) => t.id === vt)!.locked = true;
    expect(setClipSpeed(p, c.id, 2)).toBe(false);
    expect(setClipReverse(p, c.id, true)).toBe(false);
    p.tracks.find((t) => t.id === vt)!.locked = false;
    expect(setClipReverse(p, c.id, true)).toBe(true);
    expect(setClipReverse(p, c.id, true)).toBe(false);
    expect(setClipReverse(p, 'nix', true)).toBe(false);
  });
});

describe('Trim und Split bei Tempo/Rückwärts', () => {
  it('Trim links/rechts erhält das angezeigte Bild (vorwärts, 2×)', () => {
    const { p, vt } = setup();
    const c = put(p, vt, 0, 100, 10, { speed: 2 });
    c.duration = 50; // 100 Quellframes @2×
    const before = sourceFrame(c, 20); // Timeline 30
    trimClip(p, c.id, { start: 20 });
    expect(sourceFrame(c, 30 - c.start)).toBe(before);
    expect(c.srcIn).toBe(20);
  });
  it('Trim bei Rückwärts: linke Kante lässt srcIn, rechte verschiebt es', () => {
    const { p, vt } = setup();
    const c = put(p, vt, 100, 50, 0, { reverse: true });
    const shown = sourceFrame(c, 20);
    trimClip(p, c.id, { start: 10 });
    expect(c.srcIn).toBe(100);
    expect(sourceFrame(c, 20 - c.start)).toBe(shown);
    trimClip(p, c.id, { end: 40 });
    expect(c.srcIn).toBe(100 + 10);
    expect(sourceFrame(c, 20 - c.start)).toBe(shown);
  });
  it('Trimgrenzen kennen Tempo und Richtung', () => {
    const { p, vt } = setup(); // 250 Frames
    const f = put(p, vt, 100, 50, 200, { speed: 2 }); // Quelle 100…200
    f.duration = 50;
    expect(trimLimits(p, f).minStart).toBe(200 - 50); // 100 Frames Vorlauf / 2
    expect(trimLimits(p, f).maxEnd).toBe(250 + 25); // 50 Frames Nachlauf / 2
    setClipReverse(p, f.id, true);
    expect(trimLimits(p, f).minStart).toBe(200 - 25);
    expect(trimLimits(p, f).maxEnd).toBe(250 + 50);
  });
  it('Split erhält das Bild an jeder Stelle (vorwärts, rückwärts, Tempo)', () => {
    for (const [speed, reverse] of [[1, false], [2, false], [0.5, true], [1, true], [4, true]] as const) {
      const { p, vt } = setup();
      const c = put(p, vt, 20, 60, 0, { speed, reverse });
      c.duration = 40;
      const probe = Array.from({ length: 40 }, (_, l) => sourceFrame(c, l));
      const rid = splitClip(p, c.id, 15)!;
      const right = p.clips[rid] as MediaClip;
      for (let l = 0; l < 40; l++) {
        const owner = l < 15 ? c : right;
        expect(sourceFrame(owner, l - owner.start)).toBeCloseTo(probe[l], 9);
      }
      expect(clipEnd(c)).toBe(15);
    }
  });
});

describe('Serialisierung', () => {
  it('alte Dateien ohne speed/reverse laden mit 1 / false', () => {
    const { p, vt } = setup();
    const c = put(p, vt, 0, 10);
    delete c.speed;
    delete c.reverse;
    const back = parseProject(serializeProject(p));
    const r = back.clips[c.id] as MediaClip;
    expect(r.speed).toBe(1);
    expect(r.reverse).toBe(false);
  });
  it('Tempo/Rückwärts überleben Speichern/Laden, ungültige Werte werden geklemmt', () => {
    const { p, vt } = setup();
    const c = put(p, vt, 0, 10, 0, { speed: 0.5, reverse: true });
    const json = JSON.parse(serializeProject(p));
    json.project.clips[c.id].speed = 'x';
    const bad = parseProject(JSON.stringify(json)).clips[c.id] as MediaClip;
    expect(bad.speed).toBe(1);
    const ok = parseProject(serializeProject(p)).clips[c.id] as MediaClip;
    expect([ok.speed, ok.reverse]).toEqual([0.5, true]);
  });
});

describe('moveTrack', () => {
  const ids = (p: Project) => p.tracks.map((t) => t.id);
  it('verschiebt auf den Zielindex (nach dem Entfernen)', () => {
    const { p } = setup();
    addTrack(p, 'video');
    addTrack(p, 'audio');
    const before = ids(p);
    expect(moveTrack(p, before[0], 2)).toBe(true);
    expect(ids(p)).toEqual([before[1], before[2], before[0], ...before.slice(3)]);
    expect(moveTrack(p, before[0], 0)).toBe(true);
    expect(ids(p)).toEqual(before);
  });
  it('klemmt den Index, ignoriert No-Ops und unbekannte Spuren', () => {
    const { p } = setup();
    const before = ids(p);
    expect(moveTrack(p, before[0], -5)).toBe(false);
    expect(moveTrack(p, before[0], 0)).toBe(false);
    expect(moveTrack(p, 'nix', 1)).toBe(false);
    expect(moveTrack(p, before[0], 999)).toBe(true);
    expect(ids(p)[p.tracks.length - 1]).toBe(before[0]);
  });
  it('Clips folgen ihrer Spur und die Stapelreihenfolge im Render ändert sich', () => {
    const { p, vt } = setup();
    const v2 = addTrack(p, 'video');
    put(p, vt, 0, 10);
    const c2 = addClipFromRange(p, { assetId: 'v1', sourceInFrame: 0, sourceOutFrame: 10, trackId: v2, timelineStartFrame: 0, mode: 'video' })!;
    const order = () => evaluateFrame(p, 0).visual.map((l) => l.clipId);
    const o1 = order();
    moveTrack(p, v2, p.tracks.length - 1);
    moveTrack(p, vt, 0);
    expect(order()).not.toEqual(o1);
    expect(p.clips[c2.id].trackId).toBe(v2);
  });
});
