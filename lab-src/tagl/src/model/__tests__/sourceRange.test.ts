import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { addClipFromRange, clampSourceRange, clipsOnTrack, addTrack } from '../ops';
import type { Asset, MediaClip, Project } from '../types';

const FPS = 25;
function setup(): { p: Project; vt: string; at: string } {
  const p = createProject();
  p.fps = FPS;
  const v: Asset = { id: 'v1', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: 10, width: 1920, height: 1080 };
  const a: Asset = { id: 'a1', name: 'a.wav', kind: 'audio', size: 1, lastModified: 0, duration: 4 };
  const i: Asset = { id: 'i1', name: 'i.png', kind: 'image', size: 1, lastModified: 0, width: 10, height: 10 };
  p.assets = { v1: v, a1: a, i1: i };
  const vt = p.tracks.find((t) => t.kind === 'video')!.id;
  const at = p.tracks.find((t) => t.kind === 'audio')?.id ?? addTrack(p, 'audio');
  return { p, vt, at };
}
const mc = (c: unknown) => c as MediaClip;

describe('clampSourceRange', () => {
  it('Normalfall und exklusives Out', () => {
    expect(clampSourceRange(250, 25, 75)).toEqual({ in: 25, out: 75 });
  });
  it('fehlende Marken = ganzes Medium', () => {
    expect(clampSourceRange(250, null, null)).toEqual({ in: 0, out: 250 });
    expect(clampSourceRange(250, 100, null)).toEqual({ in: 100, out: 250 });
    expect(clampSourceRange(250, null, 50)).toEqual({ in: 0, out: 50 });
  });
  it('in >= out wird vertauscht bzw. auf einen Frame gesetzt', () => {
    expect(clampSourceRange(250, 80, 20)).toEqual({ in: 20, out: 80 });
    expect(clampSourceRange(250, 40, 40)).toEqual({ in: 40, out: 41 });
  });
  it('ausserhalb der Dauer wird geklemmt, nie leer', () => {
    expect(clampSourceRange(250, -10, 9999)).toEqual({ in: 0, out: 250 });
    expect(clampSourceRange(250, 400, 500)).toEqual({ in: 249, out: 250 });
  });
});

describe('addClipFromRange', () => {
  it('trimmt Quell-In und Dauer', () => {
    const { p, vt } = setup();
    const c = mc(addClipFromRange(p, { assetId: 'v1', sourceInFrame: 25, sourceOutFrame: 75, trackId: vt, timelineStartFrame: 100 }));
    expect(c.srcIn).toBe(25);
    expect(c.duration).toBe(50);
    expect(c.start).toBe(100);
    expect(p.clips[c.id]).toBe(c);
  });
  it('klemmt in >= out und Werte ausserhalb der Mediendauer', () => {
    const { p, vt } = setup();
    const a = mc(addClipFromRange(p, { assetId: 'v1', sourceInFrame: 100, sourceOutFrame: 100, trackId: vt, timelineStartFrame: 0 }));
    expect(a.duration).toBe(1);
    const b = mc(addClipFromRange(p, { assetId: 'v1', sourceInFrame: 200, sourceOutFrame: 9999, trackId: vt, timelineStartFrame: 500 }));
    expect(b.srcIn).toBe(200);
    expect(b.srcIn + b.duration).toBe(250);
    const c = mc(addClipFromRange(p, { assetId: 'v1', sourceInFrame: 900, sourceOutFrame: 950, trackId: vt, timelineStartFrame: 1000 }));
    expect(c.srcIn + c.duration).toBe(250);
    expect(c.duration).toBeGreaterThanOrEqual(1);
  });
  it('«frei» weicht belegten Stellen aus', () => {
    const { p, vt } = setup();
    addClipFromRange(p, { assetId: 'v1', sourceInFrame: 0, sourceOutFrame: 50, trackId: vt, timelineStartFrame: 0 });
    const c = mc(addClipFromRange(p, { assetId: 'v1', sourceInFrame: 0, sourceOutFrame: 50, trackId: vt, timelineStartFrame: 10 }));
    expect(c.start).toBe(50);
  });
  it('Nur Video: Ton stumm; Nur Audio: Audio-Clip auf Audiospur', () => {
    const { p, vt, at } = setup();
    const v = mc(addClipFromRange(p, { assetId: 'v1', sourceInFrame: 0, sourceOutFrame: 25, trackId: vt, timelineStartFrame: 0, mode: 'video' }));
    expect(v.kind).toBe('video');
    expect(v.gain).toBe(0);
    const a = mc(addClipFromRange(p, { assetId: 'v1', sourceInFrame: 10, sourceOutFrame: 35, trackId: at, timelineStartFrame: 0, mode: 'audio' }));
    expect(a.kind).toBe('audio');
    expect(a.srcIn).toBe(10);
    // Video auf Audiospur ohne Modus wird ebenfalls Audio
    const b = mc(addClipFromRange(p, { assetId: 'v1', sourceInFrame: 0, sourceOutFrame: 5, trackId: at, timelineStartFrame: 200 }));
    expect(b.kind).toBe('audio');
  });
  it('lehnt falsche/gesperrte Spuren und unbekannte Medien ab, ohne das Projekt zu ändern', () => {
    const { p, vt, at } = setup();
    const before = JSON.stringify(p);
    expect(addClipFromRange(p, { assetId: 'a1', sourceInFrame: 0, sourceOutFrame: 10, trackId: vt, timelineStartFrame: 0 })).toBeNull();
    expect(addClipFromRange(p, { assetId: 'nix', sourceInFrame: 0, sourceOutFrame: 10, trackId: vt, timelineStartFrame: 0 })).toBeNull();
    p.tracks.find((t) => t.id === at)!.locked = true;
    const locked = JSON.stringify(p);
    expect(addClipFromRange(p, { assetId: 'a1', sourceInFrame: 0, sourceOutFrame: 10, trackId: at, timelineStartFrame: 0 })).toBeNull();
    expect(JSON.stringify(p)).toBe(locked);
    expect(before).not.toBe('');
  });
  it('Bild: Standarddauer bzw. Länge aus der Auswahl', () => {
    const { p, vt } = setup();
    const a = mc(addClipFromRange(p, { assetId: 'i1', sourceInFrame: null, sourceOutFrame: null, trackId: vt, timelineStartFrame: 0 }));
    expect(a.duration).toBe(5 * FPS);
    const b = mc(addClipFromRange(p, { assetId: 'i1', sourceInFrame: 0, sourceOutFrame: 40, trackId: vt, timelineStartFrame: 500 }));
    expect(b.duration).toBe(40);
  });
  it('Einfügen schiebt nachfolgende Clips und teilt den Clip am Startpunkt', () => {
    const { p, vt } = setup();
    addClipFromRange(p, { assetId: 'v1', sourceInFrame: 0, sourceOutFrame: 100, trackId: vt, timelineStartFrame: 0 });
    const n = mc(addClipFromRange(p, { assetId: 'v1', sourceInFrame: 0, sourceOutFrame: 20, trackId: vt, timelineStartFrame: 40, placement: 'insert' }));
    const list = clipsOnTrack(p, vt);
    expect(list.map((c) => [c.start, c.duration])).toEqual([[0, 40], [40, 20], [60, 60]]);
    expect(n.start).toBe(40);
    expect(mc(list[2]).srcIn).toBe(40);
  });
  it('Überschreiben ersetzt den Bereich und erhält die Ränder', () => {
    const { p, vt } = setup();
    addClipFromRange(p, { assetId: 'v1', sourceInFrame: 0, sourceOutFrame: 100, trackId: vt, timelineStartFrame: 0 });
    addClipFromRange(p, { assetId: 'v1', sourceInFrame: 0, sourceOutFrame: 20, trackId: vt, timelineStartFrame: 40, placement: 'overwrite' });
    const list = clipsOnTrack(p, vt);
    expect(list.map((c) => [c.start, c.duration])).toEqual([[0, 40], [40, 20], [60, 40]]);
    expect(mc(list[2]).srcIn).toBe(60);
  });
});
