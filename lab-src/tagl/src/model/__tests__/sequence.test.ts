import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { linkedPartners, detachEmbeddedAudio } from '../links';
import * as marks from '../markers';
import { addTrack, clipEnd, clipsOnTrack, createTextClip, insertClip, setTransition } from '../ops';
import * as seq from '../sequence';
import { clipSpeed } from '../clipTime';
import { audioTracks, isTargeted, offsetTrack, resolvePatch, trackLabel, visualTracks } from '../tracks';
import { parseProject, serializeProject } from '../serialize';
import { evaluateFrame } from '../../engine/evaluate';
import type { Asset, Clip, MediaClip, Project } from '../types';

/** V2 = Grafik 1, V1 = Video 1, A1, A2; Medium mit 1000 Frames Bild und Ton */
function setup() {
  const p = createProject();
  p.fps = 25;
  const a: Asset = { id: 'm', name: 'm.mp4', kind: 'video', size: 1, lastModified: 0, duration: 40, width: 1920, height: 1080, audio: true };
  const mu: Asset = { id: 'mu', name: 'mu.wav', kind: 'audio', size: 1, lastModified: 0, duration: 40 };
  p.assets = { m: a, mu };
  const [V1, V2] = visualTracks(p).map((t) => t.id);
  const [A1, A2] = audioTracks(p).map((t) => t.id);
  const put = (at: number, i: number, o: number, mode: 'overwrite' | 'insert' = 'overwrite') =>
    seq.editFromSource(p, { assetId: 'm', sourceIn: i, sourceOut: o, at, videoTrack: V1, audioTrack: A1 }, { mode }) as [MediaClip, MediaClip];
  const title = (at: number, dur: number, track = V2) => {
    const c = createTextClip(track, 25);
    c.duration = dur;
    return insertClip(p, c, at);
  };
  const music = (at: number, dur: number) => seq.editFromSource(p, { assetId: 'mu', sourceIn: 0, sourceOut: dur, at, videoTrack: null, audioTrack: A2 }, { mode: 'overwrite' })[0];
  const row = (t: string) => clipsOnTrack(p, t).map((c) => [c.start, clipEnd(c)]);
  return { p, V1, V2, A1, A2, put, title, music, row };
}
/** Versatz Bild gegen Ton eines Paars in Frames (0 = synchron) */
const offset = (p: Project, v: Clip) => {
  const a = linkedPartners(p, v.id).find((c) => c.kind === 'audio')!;
  return v.start - v.srcIn - (a.start - a.srcIn);
};

describe('Spuren', () => {
  it('nummeriert Bildspuren von unten, Tonspuren von oben und kennt die Vorgaben für Ziel und Quelle', () => {
    const { p, V1, V2, A1, A2 } = setup();
    expect([V1, V2, A1, A2].map((t) => trackLabel(p, t))).toEqual(['V1', 'V2', 'A1', 'A2']);
    expect(p.tracks.filter((t) => isTargeted(p, t)).map((t) => trackLabel(p, t.id))).toEqual(['V1', 'A1', 'A2']);
    p.tracks.find((t) => t.id === V2)!.target = true;
    expect(isTargeted(p, p.tracks.find((t) => t.id === V2)!)).toBe(true);
    expect(resolvePatch(p, undefined, undefined)).toEqual({ video: V1, audio: A1 });
    expect(resolvePatch(p, null, 'weg')).toEqual({ video: null, audio: A1 });
    expect(offsetTrack(p, V1, 1)).toBe(V2);
    expect(offsetTrack(p, A1, 1)).toBe(A2);
    expect(offsetTrack(p, A2, 1)).toBeNull();
  });
});

describe('Überschreiben und Einfügen', () => {
  it('Quelle → verknüpftes Paar aus Bild (ohne Ton) und Ton', () => {
    const { p, put } = setup();
    const [v, a] = put(10, 100, 150);
    expect([v.kind, v.gain, v.start, v.duration, v.srcIn]).toEqual(['video', 0, 10, 50, 100]);
    expect([a.kind, a.gain, a.start, a.duration, a.srcIn]).toEqual(['audio', 1, 10, 50, 100]);
    expect(v.link).toBe(a.link);
    expect(evaluateFrame(p, 20).audio).toHaveLength(1);
  });
  it('Überschreiben beschneidet Darunterliegendes, verschiebt nichts', () => {
    const { put, row, V1, A1 } = setup();
    put(0, 0, 100);
    put(100, 100, 200);
    put(80, 300, 340);
    for (const t of [V1, A1]) expect(row(t)).toEqual([[0, 80], [80, 120], [120, 200]]);
  });
  it('Überschreiben mitten in einem Clip lässt beide Reste stehen, jeder Rest bleibt mit seinem Ton verknüpft und synchron', () => {
    const { p, put, V1 } = setup();
    put(0, 0, 100);
    put(40, 500, 520);
    const [l, , r] = clipsOnTrack(p, V1);
    expect([l.start, clipEnd(l), r.start, clipEnd(r)]).toEqual([0, 40, 60, 100]);
    expect(l.link).not.toBe(r.link);
    for (const c of [l, r]) {
      expect(linkedPartners(p, c.id)).toHaveLength(1);
      expect(offset(p, c)).toBe(0);
    }
  });
  it('Einfügen teilt und schiebt ALLE Spuren mit Sync-Sperre – Titel, Musik und Marken bleiben synchron', () => {
    const { p, put, title, music, row, V1, V2, A1, A2 } = setup();
    put(0, 0, 100);
    title(120, 30);
    music(0, 200);
    marks.addMarker(p, 130);
    put(50, 600, 620, 'insert');
    expect(row(V1)).toEqual([[0, 50], [50, 70], [70, 120]]);
    expect(row(A1)).toEqual([[0, 50], [50, 70], [70, 120]]);
    expect(row(V2)).toEqual([[140, 170]]);
    expect(row(A2)).toEqual([[0, 50], [70, 220]]); // Musik wird geteilt und rückt mit
    expect(p.markers![0].frame).toBe(150);
  });
  it('Einfügen: Spur ohne Sync-Sperre und gesperrte Spur bleiben stehen', () => {
    const { p, put, title, music, row, V2, A2 } = setup();
    put(0, 0, 100);
    title(120, 30);
    music(0, 200);
    p.tracks.find((t) => t.id === A2)!.syncLock = false;
    p.tracks.find((t) => t.id === V2)!.locked = true;
    put(50, 600, 620, 'insert');
    expect(row(A2)).toEqual([[0, 200]]);
    expect(row(V2)).toEqual([[120, 150]]);
  });
  it('gesperrte Zielspur: nichts passiert', () => {
    const { p, put, V1 } = setup();
    p.tracks.find((t) => t.id === V1)!.locked = true;
    expect(put(0, 0, 50)).toEqual([]);
    expect(Object.keys(p.clips)).toHaveLength(0);
  });
});

describe('Heben und Extrahieren', () => {
  it('Heben lässt die Lücke, Extrahieren schliesst sie auf allen Spuren mit Sync-Sperre', () => {
    const { p, put, title, row, V1, V2, A1 } = setup();
    put(0, 0, 200);
    title(150, 30);
    expect(seq.liftRange(p, 50, 80, [V1, A1])).toBe(true);
    expect(row(V1)).toEqual([[0, 50], [80, 200]]);
    expect(seq.extractRange(p, 90, 110, [V1, A1])).toEqual({ ok: true });
    expect(row(V1)).toEqual([[0, 50], [80, 90], [90, 180]]);
    expect(row(A1)).toEqual(row(V1));
    expect(row(V2)).toEqual([[130, 160]]);
    for (const c of clipsOnTrack(p, V1)) expect(offset(p, c)).toBe(0);
  });
  it('Extrahieren ist blockiert, wenn auf einer mitrückenden Spur ein Clip im Bereich beginnt – Projekt unverändert', () => {
    const { p, put, title, V1, V2, A1 } = setup();
    put(0, 0, 200);
    title(60, 100);
    const before = JSON.stringify(p);
    expect(seq.extractRange(p, 50, 80, [V1, A1])).toEqual({ ok: false, blocked: V2 });
    expect(JSON.stringify(p)).toBe(before);
    p.tracks.find((t) => t.id === V2)!.syncLock = false;
    expect(seq.extractRange(p, 50, 80, [V1, A1]).ok).toBe(true);
  });
  it('durchlaufende Musik blockiert nicht und wird nicht geschnitten (nicht Zielspur)', () => {
    const { p, put, music, row, V1, A1, A2 } = setup();
    put(0, 0, 200);
    music(0, 300);
    expect(seq.extractRange(p, 50, 80, [V1, A1]).ok).toBe(true);
    expect(row(A2)).toEqual([[0, 300]]);
  });
  it('Q/W: Bereich bis zum vorigen/nächsten Schnitt', () => {
    const { p, put, V1, A1 } = setup();
    put(0, 0, 100);
    put(100, 100, 200);
    expect(seq.rangeToEdit(p, 130, 'prev', [V1, A1])).toEqual({ a: 100, b: 130 });
    expect(seq.rangeToEdit(p, 130, 'next', [V1, A1])).toEqual({ a: 130, b: 200 });
    expect(seq.rangeToEdit(p, 0, 'prev', [V1])).toBeNull();
    expect(seq.rangeToEdit(p, 200, 'next', [V1])).toBeNull();
  });
});

describe('Löschen mit Lücke schliessen', () => {
  it('Paar entfernen: Bild, Ton und Titel rücken gemeinsam nach', () => {
    const { p, put, title, row, V1, V2, A1 } = setup();
    put(0, 0, 100);
    const [v, a] = put(100, 100, 150);
    put(150, 150, 250);
    title(160, 20);
    expect(seq.rippleDeleteClips(p, [v.id, a.id])).toEqual({ removed: 2, blocked: null });
    expect(row(V1)).toEqual([[0, 100], [100, 200]]);
    expect(row(A1)).toEqual(row(V1));
    expect(row(V2)).toEqual([[110, 130]]);
  });
  it('liegt ein Titel im Bereich, wird gelöscht, aber die Lücke bleibt (wie in Premiere)', () => {
    const { p, put, title, row, V1, V2 } = setup();
    put(0, 0, 100);
    const [v, a] = put(100, 100, 150);
    put(150, 150, 250);
    title(120, 20);
    expect(seq.rippleDeleteClips(p, [v.id, a.id])).toEqual({ removed: 2, blocked: V2 });
    expect(row(V1)).toEqual([[0, 100], [150, 250]]);
    expect(row(V2)).toEqual([[120, 140]]);
  });
  it('mitgewählter Titel im Bereich blockiert nicht', () => {
    const { p, put, title, row, V1 } = setup();
    put(0, 0, 100);
    const [v, a] = put(100, 100, 150);
    put(150, 150, 250);
    const t = title(120, 20);
    expect(seq.rippleDeleteClips(p, [v.id, t.id, a.id]).blocked).toBeNull();
    expect(row(V1)).toEqual([[0, 100], [100, 200]]);
  });
  it('mehrere getrennte Clips: jede Lücke schliesst sich', () => {
    const { p, put, row, V1, A1 } = setup();
    const x = [0, 50, 100, 150].map((at) => put(at, at, at + 50));
    seq.rippleDeleteClips(p, [...x[0], ...x[2]].map((c) => c.id));
    expect(row(V1)).toEqual([[0, 50], [50, 100]]);
    expect(row(A1)).toEqual(row(V1));
    expect(clipsOnTrack(p, V1).map((c) => c.srcIn)).toEqual([50, 150]);
  });
  it('J-Schnitt: geschlossen wird der gemeinsame Bereich, der Sync danach bleibt', () => {
    const { p, put, V1, A1 } = setup();
    put(0, 0, 90);
    const [v, a] = put(100, 100, 150);
    seq.trimEdges(p, [{ id: a.id, side: 'l' }], -10); // Ton beginnt 10 Frames früher
    put(150, 150, 250);
    seq.rippleDeleteClips(p, [v.id, a.id]);
    const last = clipsOnTrack(p, V1).at(-1)!;
    expect(last.start).toBe(100);
    expect(offset(p, last)).toBe(0);
    expect(clipsOnTrack(p, A1).at(-1)!.start).toBe(100);
  });
  it('Lücke anklicken und schliessen; alle Lücken schliessen', () => {
    const { p, put, title, row, V1, V2 } = setup();
    put(20, 0, 50);
    put(100, 100, 150);
    title(110, 10);
    expect(seq.gapAt(p, V1, 80)).toEqual({ start: 70, end: 100 });
    expect(seq.gapAt(p, V1, 30)).toBeNull();
    expect(seq.gapAt(p, V1, 500)).toBeNull();
    expect(seq.closeTrackGap(p, V1, 80)).toEqual({ ok: true });
    expect(row(V1)).toEqual([[20, 70], [70, 120]]);
    expect(row(V2)).toEqual([[80, 90]]);
    expect(seq.closeAllGaps(p)).toBe(1);
    expect(row(V1)).toEqual([[0, 50], [50, 100]]);
    expect(row(V2)).toEqual([[60, 70]]);
  });
});

describe('Kanten: Trimmen, Ripple, Rollen, Dehnen', () => {
  const three = () => {
    const s = setup();
    const A = s.put(0, 0, 100);
    const B = s.put(100, 200, 300);
    const C = s.put(200, 400, 500);
    return { ...s, A, B, C };
  };
  it('verknüpfte Kanten: nur gleich liegende', () => {
    const { p, B } = three();
    expect(seq.linkedEdges(p, { id: B[0].id, side: 'r' })).toHaveLength(2);
    expect(seq.linkedEdges(p, { id: B[0].id, side: 'r' }, false)).toHaveLength(1);
    seq.trimEdges(p, [{ id: B[1].id, side: 'r' }], -10);
    expect(seq.linkedEdges(p, { id: B[0].id, side: 'r' })).toHaveLength(1);
  });
  it('Trimmen: Bild und Ton zusammen, der engere begrenzt, Nachbarn bleiben stehen', () => {
    const { p, B, row, V1, A1 } = three();
    const e = seq.linkedEdges(p, { id: B[0].id, side: 'r' });
    expect(seq.trimEdges(p, e, 30)).toBe(0); // C liegt direkt an
    expect(seq.trimEdges(p, e, -30)).toBe(-30);
    expect(row(V1)).toEqual([[0, 100], [100, 170], [200, 300]]);
    expect(row(A1)).toEqual(row(V1));
  });
  it('Ripple rechts: länger/kürzer, alles Folgende rückt mit', () => {
    const { p, B, title, row, V1, V2, A1 } = three();
    title(210, 20);
    const e = seq.linkedEdges(p, { id: B[0].id, side: 'r' });
    expect(seq.rippleEdges(p, e, -40)).toBe(-40);
    expect(row(V1)).toEqual([[0, 100], [100, 160], [160, 260]]);
    expect(row(A1)).toEqual(row(V1));
    expect(row(V2)).toEqual([[170, 190]]);
    expect(seq.rippleEdges(p, e, 90)).toBe(90);
    expect(row(V1)).toEqual([[0, 100], [100, 250], [250, 350]]);
    expect(row(V2)).toEqual([[260, 280]]);
  });
  it('Ripple links: Clip-Anfang bleibt, Quell-In wandert; Titel über dem Clip bleibt am Inhalt', () => {
    const { p, B, title, row, V1, V2 } = three();
    title(150, 20);
    const e = seq.linkedEdges(p, { id: B[0].id, side: 'l' });
    expect(seq.rippleEdges(p, e, 25)).toBe(25);
    expect(row(V1)).toEqual([[0, 100], [100, 175], [175, 275]]);
    expect(p.clips[B[0].id].srcIn).toBe(225);
    expect(row(V2)).toEqual([[125, 145]]);
    expect(seq.rippleEdges(p, e, -25)).toBe(-25);
    expect(row(V1)).toEqual([[0, 100], [100, 200], [200, 300]]);
    expect(row(V2)).toEqual([[150, 170]]);
  });
  it('Ripple verkürzen stoppt, wenn ein Clip auf einer mitrückenden Spur anstösst', () => {
    const { p, B, title } = three();
    title(140, 45);
    title(200, 20);
    const e = seq.linkedEdges(p, { id: B[0].id, side: 'r' });
    expect(seq.rippleEdges(p, e, -60)).toBe(-15);
  });
  it('Ripple ist am Ende des Quellmaterials begrenzt', () => {
    const { p, C } = three();
    expect(seq.rippleEdges(p, seq.linkedEdges(p, { id: C[0].id, side: 'r' }), 5000)).toBe(500);
    expect(seq.rippleEdges(p, seq.linkedEdges(p, { id: C[0].id, side: 'l' }), -5000)).toBe(-400);
  });
  it('Marken: im gekürzten Stück fallen sie auf den Schnitt, dahinter rücken sie mit', () => {
    const { p, B } = three();
    for (const f of [110, 120, 180, 250]) marks.addMarker(p, f);
    seq.rippleEdges(p, seq.linkedEdges(p, { id: B[0].id, side: 'l' }), 15);
    expect(p.markers!.map((m) => m.frame)).toEqual([100, 105, 165, 235]);
  });
  it('Rollen: Bild und Ton gemeinsam, Gesamtlänge bleibt', () => {
    const { p, B, row, V1, A1 } = three();
    expect(seq.rollEdges(p, seq.linkedEdges(p, { id: B[0].id, side: 'l' }), 20)).toBe(20);
    expect(row(V1)).toEqual([[0, 120], [120, 200], [200, 300]]);
    expect(row(A1)).toEqual(row(V1));
    expect(p.clips[B[0].id].srcIn).toBe(220);
  });
  it('Rate dehnen: gleiches Material, andere Dauer; durch Nachbarn begrenzt', () => {
    const { p, C, B } = three();
    expect(seq.stretchEdges(p, seq.linkedEdges(p, { id: B[0].id, side: 'r' }), 50)).toBe(0);
    expect(seq.stretchEdges(p, seq.linkedEdges(p, { id: C[0].id, side: 'r' }), 100)).toBe(100);
    for (const c of C) {
      const x = p.clips[c.id] as MediaClip;
      expect([x.duration, clipSpeed(x), x.srcIn]).toEqual([200, 0.5, 400]);
    }
    expect(seq.stretchEdges(p, seq.linkedEdges(p, { id: C[0].id, side: 'r' }), -5000)).toBe(-190); // 1000 %
  });
  it('vorigen Schnitt zum Playhead rollen (Umschalt+Q)', () => {
    const { p, row, V1, A1 } = three();
    expect(seq.extendEditToFrame(p, 130, 'prev', [V1, A1])).toBe(30);
    expect(row(V1)).toEqual([[0, 130], [130, 200], [200, 300]]);
    expect(row(A1)).toEqual(row(V1));
  });
  it('Slip und Slide wirken auf Bild und Ton', () => {
    const { p, B, row, V1, A1 } = three();
    expect(seq.slipClips(p, B.map((c) => c.id), 30)).toBe(30);
    expect(B.map((c) => p.clips[c.id].srcIn)).toEqual([230, 230]);
    expect(seq.slideClips(p, B.map((c) => c.id), -10)).toBe(-10);
    expect(row(V1)).toEqual([[0, 90], [90, 190], [190, 300]]);
    expect(row(A1)).toEqual(row(V1));
  });
});

describe('Verschieben und Kopieren', () => {
  it('Ziehen überschreibt am Ziel und lässt am Ursprung eine Lücke', () => {
    const { p, put, row, V1, A1 } = setup();
    put(0, 0, 100);
    const [v, a] = put(100, 200, 250);
    expect(seq.moveClipsTo(p, [{ id: v.id, start: 30, trackId: V1 }, { id: a.id, start: 30, trackId: A1 }], { mode: 'overwrite' })).toBe(true);
    expect(row(V1)).toEqual([[0, 30], [30, 80], [80, 100]]);
    expect(row(A1)).toEqual(row(V1));
  });
  it('nur das Bild auf V2 ziehen: Ton bleibt auf A1', () => {
    const { p, put, row, V1, V2, A1 } = setup();
    const [v, a] = put(0, 0, 50);
    expect(seq.moveClipsTo(p, [{ id: v.id, start: 10, trackId: V2 }, { id: a.id, start: 10, trackId: A1 }], { mode: 'overwrite' })).toBe(true);
    expect([row(V1), row(V2), row(A1)]).toEqual([[], [[10, 60]], [[10, 60]]]);
  });
  it('Strg-Ziehen fügt ein; mit geschlossener Ursprungslücke wird umsortiert', () => {
    const { p, put, row, V1, A1 } = setup();
    put(0, 0, 100);
    put(100, 100, 200);
    const [v, a] = put(200, 300, 350);
    seq.moveClipsTo(p, [{ id: v.id, start: 100, trackId: V1 }, { id: a.id, start: 100, trackId: A1 }], { mode: 'insert', closeOrigin: true });
    expect(row(V1)).toEqual([[0, 100], [100, 150], [150, 250]]);
    expect(clipsOnTrack(p, V1).map((c) => c.srcIn)).toEqual([0, 300, 100]);
    // nach rechts: Ziel rückt um die geschlossene Lücke mit
    seq.moveClipsTo(p, [{ id: v.id, start: 250, trackId: V1 }, { id: a.id, start: 250, trackId: A1 }], { mode: 'insert', closeOrigin: true });
    expect(clipsOnTrack(p, V1).map((c) => c.srcIn)).toEqual([0, 100, 300]);
    expect(row(V1)).toEqual([[0, 100], [100, 200], [200, 250]]);
  });
  it('unzulässig: falsche Spur, gesperrt, gegenseitige Überlappung → false, unverändert', () => {
    const { p, put, V1, A1, A2 } = setup();
    const [v, a] = put(0, 0, 50);
    const before = JSON.stringify(p);
    expect(seq.moveClipsTo(p, [{ id: v.id, start: 0, trackId: A1 }], { mode: 'overwrite' })).toBe(false);
    p.tracks.find((t) => t.id === A2)!.locked = true;
    expect(seq.moveClipsTo(p, [{ id: a.id, start: 0, trackId: A2 }], { mode: 'overwrite' })).toBe(false);
    p.tracks.find((t) => t.id === A2)!.locked = false;
    expect(JSON.stringify(p)).toBe(before);
    expect(seq.moveClipsTo(p, [{ id: v.id, start: 0, trackId: V1 }], { mode: 'overwrite' })).toBe(false); // keine Bewegung
  });
  it('Kopien sind eigenständig verknüpft', () => {
    const { p, put, V1, A1 } = setup();
    const [v, a] = put(0, 0, 50);
    const ids = seq.placeCopies(p, [{ clip: v, start: 100, trackId: V1 }, { clip: a, start: 100, trackId: A1 }], { mode: 'overwrite' });
    expect(ids).toHaveLength(2);
    const [cv, ca] = ids.map((id) => p.clips[id]);
    expect(cv.link).toBeTruthy();
    expect(cv.link).toBe(ca.link);
    expect(cv.link).not.toBe(v.link);
  });
  it('per Taste: Frames überschreibend, Spur hoch nur für das Bild, am Anfang geklemmt', () => {
    const { p, put, row, V2, A1 } = setup();
    const pair = put(3, 0, 50);
    const ids = pair.map((c) => c.id);
    expect(seq.nudgeClips(p, ids, -5)).toBe(true);
    expect(row(A1)).toEqual([[0, 50]]);
    expect(seq.nudgeClips(p, ids, 0, 1)).toBe(true);
    expect([row(V2), row(A1)]).toEqual([[[0, 50]], [[0, 50]]]);
    expect(seq.nudgeClips(p, ids, 0, 1)).toBe(false); // keine V3
  });
});

describe('Tempo, Verbinden, Attribute', () => {
  it('Geschwindigkeit mit Nachrücken: Folgendes rückt mit, Bild und Ton gleich lang', () => {
    const { p, put, row, V1, A1 } = setup();
    const x = put(0, 0, 100);
    put(100, 100, 200);
    const ids = x.map((c) => c.id);
    expect(seq.setSpeed(p, ids, 2, { ripple: true })).toMatchObject({ clamped: false, blocked: null });
    expect(row(V1)).toEqual([[0, 50], [50, 150]]);
    seq.setSpeed(p, ids, 0.5, { ripple: true });
    expect(row(V1)).toEqual([[0, 200], [200, 300]]);
    expect(row(A1)).toEqual(row(V1));
  });
  it('ohne Nachrücken begrenzt der nächste Clip', () => {
    const { p, put, row, V1 } = setup();
    const x = put(0, 0, 100);
    put(100, 100, 200);
    expect(seq.setSpeed(p, x.map((c) => c.id), 0.5).clamped).toBe(true);
    expect(row(V1)).toEqual([[0, 100], [100, 200]]);
    expect(clipSpeed(p.clips[x[0].id])).toBe(0.5);
  });
  it('durchgehenden Schnitt erkennen und verbinden', () => {
    const { p, put, row, V1, A1 } = setup();
    put(0, 0, 100);
    seq.addEdit(p, p.tracks.map((t) => t.id), 40);
    const [l, r] = clipsOnTrack(p, V1);
    expect(seq.isThroughEdit(l, r)).toBe(true);
    expect(seq.joinThroughEdits(p)).toBe(2);
    expect(row(V1)).toEqual([[0, 100]]);
    expect(row(A1)).toEqual([[0, 100]]);
    put(100, 300, 400);
    expect(seq.joinThroughEdits(p)).toBe(0);
  });
  it('Attribute: Bewegung/Farbe nur auf Bild, Pegel nur auf Ton', () => {
    const { p, put } = setup();
    const [v, a] = put(0, 0, 50);
    const [v2, a2] = put(50, 100, 150);
    p.clips[v.id].transform.scale = 2;
    p.clips[v.id].fx = { exposure: 1 };
    p.clips[a.id].gain = 0.5;
    p.clips[a.id].keyframes.gain = [{ t: 0, v: 0.5, ease: 'linear' }];
    seq.pasteAttributes(p, p.clips[v.id], [v2.id, a2.id], { motion: true, color: true });
    seq.pasteAttributes(p, p.clips[a.id], [v2.id, a2.id], { volume: true });
    expect(p.clips[v2.id].transform.scale).toBe(2);
    expect(p.clips[v2.id].fx).toEqual({ exposure: 1 });
    expect(p.clips[v2.id].gain).toBe(0);
    expect(p.clips[a2.id].gain).toBe(0.5);
    expect(p.clips[a2.id].keyframes.gain).toHaveLength(1);
    expect(p.clips[a2.id].fx).toBeUndefined();
  });
});

describe('Clip ersetzen', () => {
  it('Inhalt wechselt, Position/Länge/Effekte bleiben, der verknüpfte Ton geht mit', () => {
    const { p, put } = setup();
    p.assets.n = { id: 'n', name: 'neu.mp4', kind: 'video', size: 1, lastModified: 0, duration: 40, width: 1920, height: 1080, audio: true };
    const [v, a] = put(20, 100, 150);
    p.clips[v.id].transform.scale = 1.5;
    p.clips[a.id].gain = 0.5;
    expect(seq.replaceClip(p, v.id, 'n', 300)).toBe(true);
    expect(p.clips[v.id]).toMatchObject({ assetId: 'n', srcIn: 300, start: 20, duration: 50, name: 'neu', transform: { scale: 1.5 }, gain: 0 });
    expect(p.clips[a.id]).toMatchObject({ assetId: 'n', srcIn: 300, start: 20, duration: 50, gain: 0.5, kind: 'audio' });
    expect(offset(p, p.clips[v.id])).toBe(0);
  });
  it('zu kurzes Material kürzt; Bild ohne Ton löst den alten Ton; Ton ersetzt kein Bild', () => {
    const { p, put } = setup();
    p.assets.i = { id: 'i', name: 'bild.png', kind: 'image', size: 1, lastModified: 0, width: 10, height: 10 };
    const [v, a] = put(0, 0, 100);
    expect(seq.replaceClip(p, v.id, 'mu', 0)).toBe(false);
    expect(seq.replaceClip(p, v.id, 'm', 960)).toBe(true);
    expect([p.clips[v.id].duration, p.clips[a.id].duration]).toEqual([40, 40]);
    expect(seq.replaceClip(p, v.id, 'i', 0)).toBe(true);
    expect(p.clips[v.id].kind).toBe('image');
    expect(p.clips[a.id].link).toBeUndefined();
  });
});

describe('Deaktivieren, Pegel-Keyframes, Marken, ältere Projekte', () => {
  it('deaktivierter Clip ist weder zu sehen noch zu hören', () => {
    const { p, put } = setup();
    const [v, a] = put(0, 0, 50);
    p.clips[v.id].disabled = true;
    expect(evaluateFrame(p, 10).visual).toHaveLength(0);
    expect(evaluateFrame(p, 10).audio).toHaveLength(1);
    p.clips[a.id].disabled = true;
    expect(evaluateFrame(p, 10).audio).toHaveLength(0);
  });
  it('Pegel-Keyframes werden ausgewertet und beim Teilen vererbt', () => {
    const { p, put } = setup();
    const [, a] = put(0, 0, 100);
    p.clips[a.id].keyframes.gain = [{ t: 0, v: 1, ease: 'linear' }, { t: 100, v: 0, ease: 'linear' }];
    expect(evaluateFrame(p, 50).audio[0].gain).toBeCloseTo(0.5, 6);
    seq.splitAt(p, [a.id], 50);
    expect(evaluateFrame(p, 75).audio[0].gain).toBeCloseTo(0.25, 6);
  });
  it('In/Out: Out schliesst den angezeigten Frame ein, unmögliche Paare lösen sich', () => {
    const { p } = setup();
    marks.setIn(p, 10);
    marks.setOut(p, 19);
    expect(marks.rangeOf(p, 100)).toEqual({ a: 10, b: 20 });
    marks.setIn(p, 50);
    expect([p.inPoint, p.outPoint]).toEqual([50, undefined]);
    marks.setOut(p, 5);
    expect([p.inPoint, p.outPoint]).toEqual([undefined, 6]);
    marks.clearInOut(p);
    expect(marks.rangeOf(p, 100)).toBeNull();
  });
  it('Marken: eine je Frame, sortiert, Speichern/Laden; Zielspur, Sync-Sperre, Gruppe bleiben erhalten', () => {
    const { p, put, V2 } = setup();
    const [v] = put(0, 0, 50);
    marks.addMarker(p, 40, 'B');
    marks.addMarker(p, 10, 'A');
    expect(marks.addMarker(p, 10).created).toBe(false);
    marks.updateMarker(p, p.markers![0].id, { color: 'red', note: 'x' });
    marks.setRange(p, 5, 45);
    Object.assign(p.tracks.find((t) => t.id === V2)!, { target: true, syncLock: false });
    p.clips[v.id].disabled = true;
    const q = parseProject(serializeProject(p));
    expect(q.markers).toEqual(p.markers);
    expect([q.inPoint, q.outPoint]).toEqual([5, 45]);
    expect(q.tracks.find((t) => t.id === V2)).toMatchObject({ target: true, syncLock: false });
    expect(q.clips[v.id].disabled).toBe(true);
    expect(marks.markerAfter(q, 10)!.frame).toBe(40);
    expect(marks.markerBefore(q, 10)).toBeUndefined();
  });
  it('defekte Marken und Punkte aus Dateien werden verworfen', () => {
    const { p } = setup();
    (p as unknown as { markers: unknown }).markers = [{ id: 'a', frame: 'x' }, null, { id: 'b', frame: 3.4, name: 7, color: 'pink' }];
    p.inPoint = 9;
    p.outPoint = 4;
    const q = parseProject(serializeProject(p));
    expect(q.markers).toEqual([{ id: 'b', frame: 3, name: '' }]);
    expect([q.inPoint, q.outPoint]).toEqual([9, undefined]);
  });
  it('eingebetteter Ton älterer Projekte wird zu eigenen, verknüpften Clips samt Pegel, Fades und Überblendung', () => {
    const { p, put, V1, A1, music } = setup();
    const [v1, a1] = put(0, 0, 100);
    const [v2, a2] = put(100, 200, 300);
    for (const a of [a1, a2]) delete p.clips[a.id];
    for (const v of [v1, v2]) Object.assign(p.clips[v.id], { gain: 0.8, link: undefined });
    p.clips[v1.id].fadeIn = 12;
    setTransition(p, v2.id, 'in', { kind: 'dissolve', duration: 20 });
    void music;
    expect(detachEmbeddedAudio(p)).toBe(2);
    const audio = clipsOnTrack(p, A1);
    expect(audio.map((c) => [c.kind, c.start, c.duration, c.srcIn, c.gain])).toEqual([['audio', 0, 100, 0, 0.8], ['audio', 100, 100, 200, 0.8]]);
    expect(audio[0].fadeIn).toBe(12);
    expect(audio[1].transitionIn).toEqual({ kind: 'dissolve', duration: 20 });
    expect(clipsOnTrack(p, V1).every((c) => c.gain === 0 && linkedPartners(p, c.id).length === 1)).toBe(true);
    expect(detachEmbeddedAudio(p)).toBe(0);
  });
  it('… und weicht auf eine freie bzw. neue Tonspur aus', () => {
    const { p, put, A1 } = setup();
    const [v, a] = put(0, 0, 100);
    p.clips[v.id].gain = 1;
    delete p.clips[v.id].link;
    delete p.clips[a.id].link; // A1 ist belegt
    const n = p.tracks.length;
    detachEmbeddedAudio(p);
    const partner = linkedPartners(p, v.id)[0];
    expect(partner.trackId).not.toBe(A1);
    expect(p.tracks).toHaveLength(n); // A2 war frei
    addTrack(p, 'audio');
  });
});
