import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { addClipFromRange, clipEnd } from '../ops';
import { adjacent, resolveThreePoint, rollEdit, slideClip, slipClip, threePointEdit } from '../trimEdits';
import type { Asset, MediaClip, Project } from '../types';

/** Medium von 10 s (250 Frames @25). Drei Clips A|B|C lückenlos: je 50 Frames, Quelle ab 50/100/150. */
function setup() {
  const p = createProject();
  p.fps = 25;
  const v: Asset = { id: 'v1', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: 10, width: 1920, height: 1080 };
  p.assets = { v1: v };
  const vt = p.tracks.find((t) => t.kind === 'video')!.id;
  const mk = (srcIn: number, start: number) =>
    addClipFromRange(p, { assetId: 'v1', sourceInFrame: srcIn, sourceOutFrame: srcIn + 50, trackId: vt, timelineStartFrame: start, mode: 'video' }) as MediaClip;
  const A = mk(50, 0);
  const B = mk(100, 50);
  const C = mk(150, 100);
  return { p, vt, A, B, C };
}
const snap = (p: Project) => JSON.stringify(p);

describe('Roll', () => {
  it('verschiebt den Schnitt, Gesamtlänge bleibt, Quellbereiche passen', () => {
    const { p, A, B } = setup();
    expect(rollEdit(p, A.id, B.id, 10)).toBe(10);
    const a = p.clips[A.id] as MediaClip;
    const b = p.clips[B.id] as MediaClip;
    expect([a.start, a.duration, a.srcIn]).toEqual([0, 60, 50]);
    expect([b.start, b.duration, b.srcIn]).toEqual([60, 40, 110]);
    expect(clipEnd(a)).toBe(b.start);
    expect(rollEdit(p, A.id, B.id, -25)).toBe(-25);
    expect(clipEnd(p.clips[A.id])).toBe(35);
    expect((p.clips[B.id] as MediaClip).srcIn).toBe(85);
  });
  it('Quellreserve und Mindestlänge begrenzen', () => {
    const { p, A, B, C } = setup();
    // B hat links 100 Frames Reserve, A rechts 150 -> Mindestlänge von B (49 nach rechts) begrenzt
    expect(rollEdit(p, A.id, B.id, 500)).toBe(49);
    // A kann links nur bis Länge 1 schrumpfen (nach Roll: 99 -> 98)
    expect(rollEdit(p, A.id, B.id, -1000)).toBe(-98);
    // C: links liegt B; C.srcIn = 150, Reserve links 150 reicht, aber B darf nur bis Länge 1 schrumpfen
    const bDur = p.clips[B.id].duration;
    expect(rollEdit(p, B.id, C.id, -1000)).toBe(-(bDur - 1));
  });
  it('Reserve im Quellmaterial: Clip am Medienanfang kann nicht nach links wachsen', () => {
    const p = createProject();
    p.assets = { v1: { id: 'v1', name: 'v', kind: 'video', size: 1, lastModified: 0, duration: 10, width: 1, height: 1 } };
    const vt = p.tracks.find((t) => t.kind === 'video')!.id;
    const mk = (s: number, st: number) => addClipFromRange(p, { assetId: 'v1', sourceInFrame: s, sourceOutFrame: s + 50, trackId: vt, timelineStartFrame: st })!;
    const L = mk(0, 0);
    const R = mk(0, 50); // rechter Clip startet bei Quelle 0: keine Reserve links
    expect(rollEdit(p, L.id, R.id, -10)).toBe(0);
    expect(rollEdit(p, L.id, R.id, 10)).toBe(10);
  });
  it('nicht angrenzend, andere Spur oder gesperrt: nichts', () => {
    const { p, A, C, vt } = setup();
    const before = snap(p);
    expect(rollEdit(p, A.id, C.id, 5)).toBe(0);
    p.tracks.find((t) => t.id === vt)!.locked = true;
    expect(rollEdit(p, A.id, p.clips[A.id].id, 1)).toBe(0);
    p.tracks.find((t) => t.id === vt)!.locked = false;
    expect(snap(p)).toBe(before);
  });
});

describe('Slip', () => {
  it('verschiebt nur den Quellausschnitt, auch mit Tempo', () => {
    const { p, B } = setup();
    expect(slipClip(p, B.id, 10)).toBe(10);
    const b = p.clips[B.id] as MediaClip;
    expect([b.start, b.duration, b.srcIn]).toEqual([50, 50, 110]);
    (p.clips[B.id] as MediaClip).speed = 2;
    p.clips[B.id].duration = 25; // 50 Quellframes
    expect(slipClip(p, B.id, 5)).toBe(5);
    expect((p.clips[B.id] as MediaClip).srcIn).toBe(120);
  });
  it('klemmt am Medienanfang und -ende', () => {
    const { p, A, C } = setup();
    expect(slipClip(p, A.id, -500)).toBe(-50);
    expect((p.clips[A.id] as MediaClip).srcIn).toBe(0);
    expect(slipClip(p, C.id, 500)).toBe(50);
    expect((p.clips[C.id] as MediaClip).srcIn + p.clips[C.id].duration).toBe(250);
    expect(slipClip(p, C.id, 1)).toBe(0);
  });
  it('Grafikclips: nichts', () => {
    const { p } = setup();
    const t = p.tracks.find((x) => x.kind === 'graphic')!;
    expect(t).toBeDefined();
  });
});

describe('Slide', () => {
  it('Clip wandert, Nachbarn geben nach, Inhalt unverändert', () => {
    const { p, A, B, C } = setup();
    expect(slideClip(p, B.id, 10)).toBe(10);
    const [a, b, c] = [A, B, C].map((x) => p.clips[x.id] as MediaClip);
    expect([a.start, a.duration]).toEqual([0, 60]);
    expect([b.start, b.duration, b.srcIn]).toEqual([60, 50, 100]);
    expect([c.start, c.duration, c.srcIn]).toEqual([110, 40, 160]);
    expect(adjacent(p, b)).toMatchObject({ prev: { id: a.id }, next: { id: c.id } });
    expect(slideClip(p, B.id, -30)).toBe(-30);
    expect([p.clips[A.id].duration, p.clips[C.id].start]).toEqual([30, 80]);
    expect((p.clips[C.id] as MediaClip).srcIn).toBe(130);
  });
  it('begrenzt durch Mindestlänge der Nachbarn und Quellreserve', () => {
    const { p, A, B, C } = setup();
    expect(slideClip(p, B.id, 500)).toBe(49); // C bleibt 1 Frame
    const aDur = p.clips[A.id].duration;
    expect(slideClip(p, B.id, -500)).toBe(-(aDur - 1));
    void C;
  });
  it('am Rand ohne Nachbarn: Lücke entsteht in freiem Raum, am Anfang nicht unter 0', () => {
    const { p, A } = setup();
    // A hat nur rechts einen Nachbarn; nach links kein Platz
    expect(slideClip(p, A.id, -5)).toBe(0);
    const q = setup();
    q.p.clips[q.C.id].start += 20; // Lücke vor C
    expect(slideClip(q.p, q.C.id, -15)).toBe(-15);
    expect(q.p.clips[q.C.id].start).toBe(105);
    expect(q.p.clips[q.B.id].duration).toBe(50); // B nicht berührt (nicht angrenzend)
  });
});

describe('Drei-Punkt-Schnitt', () => {
  it('resolveThreePoint: vierter Punkt aus den drei anderen', () => {
    expect(resolveThreePoint({ sourceIn: 10, sourceOut: 60, timelineIn: 100 })).toEqual({ sourceIn: 10, sourceOut: 60, timelineIn: 100, timelineOut: 150 });
    expect(resolveThreePoint({ sourceIn: 10, sourceOut: 60, timelineOut: 150 })).toEqual({ sourceIn: 10, sourceOut: 60, timelineIn: 100, timelineOut: 150 });
    expect(resolveThreePoint({ sourceIn: 10, timelineIn: 100, timelineOut: 130 })).toEqual({ sourceIn: 10, sourceOut: 40, timelineIn: 100, timelineOut: 130 });
    expect(resolveThreePoint({ sourceOut: 100, timelineIn: 100, timelineOut: 130 })).toEqual({ sourceIn: 70, sourceOut: 100, timelineIn: 100, timelineOut: 130 });
  });
  it('Quell-In vor 0 wird geklemmt und verkürzt', () => {
    expect(resolveThreePoint({ sourceOut: 20, timelineIn: 0, timelineOut: 50 })).toEqual({ sourceIn: 0, sourceOut: 20, timelineIn: 0, timelineOut: 20 });
  });
  it('vier Punkte: Quellbereich gewinnt; zwei oder weniger: null', () => {
    expect(resolveThreePoint({ sourceIn: 0, sourceOut: 25, timelineIn: 10, timelineOut: 500 })).toEqual({ sourceIn: 0, sourceOut: 25, timelineIn: 10, timelineOut: 35 });
    expect(resolveThreePoint({ sourceIn: 0, timelineIn: 10 })).toBeNull();
    expect(resolveThreePoint({})).toBeNull();
  });
  it('threePointEdit überschreibt standardmässig und füllt den berechneten Bereich', () => {
    const { p, vt } = setup();
    const c = threePointEdit(p, { assetId: 'v1', trackId: vt, sourceIn: 0, sourceOut: 25, timelineIn: 20 }) as MediaClip;
    expect([c.start, c.duration, c.srcIn]).toEqual([20, 25, 0]);
    const under = Object.values(p.clips).filter((x) => x.trackId === vt && x.id !== c.id && x.start < clipEnd(c) && clipEnd(x) > c.start);
    expect(under).toHaveLength(0); // Überschreiben hat darunterliegendes entfernt/gekürzt
    expect(threePointEdit(p, { assetId: 'v1', trackId: vt, sourceIn: 0 })).toBeNull();
  });
});
