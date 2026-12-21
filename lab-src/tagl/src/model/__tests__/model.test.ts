import { describe, expect, it } from 'vitest';
import { effectiveTrackGain } from '../audioMix';
import { produce } from 'immer';
import { createProject } from '../defaults';
import { framesToTimecode, parseTimecode } from '../timecode';
import {
  addTrack, applyCrossfade, clipEnd, createMediaClip, createLowerThirdClip, deleteClips, findFreeStart,
  insertClip, moveClips, projectDuration, splitClip, trimClip,
} from '../ops';
import { evalKeyframes, setKeyframe } from '../keyframes';
import { snapRange } from '../snap';
import { evaluateFrame } from '../../engine/evaluate';
import type { Asset, Project } from '../types';

const video: Asset = { id: 'a1', name: 'clip.mp4', kind: 'video', size: 1, lastModified: 0, duration: 10, width: 1920, height: 1080 };
const audio: Asset = { id: 'a2', name: 'music.wav', kind: 'audio', size: 1, lastModified: 0, duration: 30 };

function setup(): { p: Project; v1: string; a1: string; g1: string } {
  let p = createProject({ fps: 25 });
  p = produce(p, (d) => { d.assets[video.id] = video; d.assets[audio.id] = audio; });
  return { p, v1: p.tracks.find((t) => t.kind === 'video')!.id, a1: p.tracks.find((t) => t.kind === 'audio')!.id, g1: p.tracks.find((t) => t.kind === 'graphic')!.id };
}

describe('timecode', () => {
  it('formatiert und parst', () => {
    expect(framesToTimecode(0, 25)).toBe('00:00:00:00');
    expect(framesToTimecode(25 * 3661 + 7, 25)).toBe('01:01:01:07');
    expect(parseTimecode('01:01:01:07', 25)).toBe(25 * 3661 + 7);
    expect(parseTimecode('2:05', 25)).toBe(55);
    expect(parseTimecode('120', 25)).toBe(120);
    expect(parseTimecode('x', 25)).toBeNull();
  });
});

describe('keyframes', () => {
  it('interpoliert linear, hält ausserhalb', () => {
    const m = {};
    setKeyframe(m, 'x', 0, 0);
    setKeyframe(m, 'x', 10, 100);
    expect(evalKeyframes((m as any).x, 5, 0)).toBe(50);
    expect(evalKeyframes((m as any).x, -3, 0)).toBe(0);
    expect(evalKeyframes((m as any).x, 99, 0)).toBe(100);
  });
});

describe('ops', () => {
  it('fügt Clips kollisionsfrei ein', () => {
    const { p, v1 } = setup();
    const q = produce(p, (d) => {
      insertClip(d, createMediaClip(video, 'video', v1, 25), 0);
      insertClip(d, createMediaClip(video, 'video', v1, 25), 10);
    });
    const starts = Object.values(q.clips).map((c) => c.start).sort((a, b) => a - b);
    expect(starts).toEqual([0, 250]);
    expect(projectDuration(q)).toBe(500);
  });

  it('wirft bei falschem Spurtyp', () => {
    const { p, a1 } = setup();
    expect(() => produce(p, (d) => { insertClip(d, createMediaClip(video, 'video', a1, 25), 0); })).toThrow();
  });

  it('teilt Clips frame-genau inkl. srcIn und Keyframes', () => {
    const { p, v1 } = setup();
    let id = '';
    let q = produce(p, (d) => {
      const c = insertClip(d, createMediaClip(video, 'video', v1, 25), 0);
      id = c.id;
      setKeyframe(c.keyframes, 'x', 0, 0);
      setKeyframe(c.keyframes, 'x', 100, 200);
      c.fadeIn = 10; c.fadeOut = 10;
    });
    let right: string | null = null;
    q = produce(q, (d) => { right = splitClip(d, id, 50); });
    const l = q.clips[id]; const r = q.clips[right!];
    expect(l.duration).toBe(50);
    expect(r.start).toBe(50); expect(r.duration).toBe(200); expect(r.srcIn).toBe(50);
    expect(l.fadeOut).toBe(0); expect(r.fadeIn).toBe(0); expect(l.fadeIn).toBe(10); expect(r.fadeOut).toBe(10);
    expect(evalKeyframes(l.keyframes.x, 50, -1)).toBe(100);
    expect(evalKeyframes(r.keyframes.x, 0, -1)).toBe(100);
    expect(evalKeyframes(r.keyframes.x, 50, -1)).toBe(200);
  });

  it('trimmt innerhalb der Medienlänge und der Nachbarn', () => {
    const { p, v1 } = setup();
    let ids: string[] = [];
    let q = produce(p, (d) => {
      const a = insertClip(d, createMediaClip(video, 'video', v1, 25), 0);
      const b = insertClip(d, createMediaClip(video, 'video', v1, 25), 300);
      ids = [a.id, b.id];
    });
    // a: 0..250. Ende verlängern ist durch Medienende (10 s = 250) begrenzt
    q = produce(q, (d) => { trimClip(d, ids[0], { end: 400 }); });
    expect(clipEnd(q.clips[ids[0]])).toBe(250);
    // a kürzen, dann verlängern bis max. Medienende
    q = produce(q, (d) => { trimClip(d, ids[0], { end: 100 }); });
    expect(q.clips[ids[0]].duration).toBe(100);
    q = produce(q, (d) => { trimClip(d, ids[0], { start: 40 }); });
    expect(q.clips[ids[0]].start).toBe(40); expect(q.clips[ids[0]].srcIn).toBe(40); expect(q.clips[ids[0]].duration).toBe(60);
    // b Start nicht vor Ende von a ziehen
    q = produce(q, (d) => { trimClip(d, ids[1], { start: 0 }); });
    expect(q.clips[ids[1]].start).toBeGreaterThanOrEqual(clipEnd(q.clips[ids[0]]));
  });

  it('verschiebt atomar und lehnt Kollisionen ab', () => {
    const { p, v1 } = setup();
    let ids: string[] = [];
    const q = produce(p, (d) => {
      ids = [insertClip(d, createMediaClip(video, 'video', v1, 25), 0).id, insertClip(d, createMediaClip(video, 'video', v1, 25), 300).id];
    });
    let ok = true;
    produce(q, (d) => { ok = moveClips(d, [{ id: ids[1], start: 100, trackId: v1 }]); });
    expect(ok).toBe(false);
    produce(q, (d) => { ok = moveClips(d, [{ id: ids[1], start: 250, trackId: v1 }]); });
    expect(ok).toBe(true);
    expect(findFreeStart(q, v1, 100, 100)).toBe(550); // Lücke 250..300 ist zu klein
  });

  it('Ripple-Löschen schliesst die Lücke', () => {
    const { p, v1 } = setup();
    let ids: string[] = [];
    let q = produce(p, (d) => {
      ids = [0, 1, 2].map((i) => insertClip(d, createMediaClip(video, 'video', v1, 25), i * 250).id);
    });
    q = produce(q, (d) => { deleteClips(d, [ids[0]], true); });
    expect(q.clips[ids[1]].start).toBe(0);
    expect(q.clips[ids[2]].start).toBe(250);
  });

  it('neue Spuren: Grafik oben, Audio unten', () => {
    const { p } = setup();
    const q = produce(p, (d) => { addTrack(d, 'graphic'); addTrack(d, 'audio'); });
    expect(q.tracks[0].kind).toBe('graphic');
    expect(q.tracks[q.tracks.length - 1].kind).toBe('audio');
  });

  it('Crossfade über zwei Spuren', () => {
    const { p, a1 } = setup();
    let ids: string[] = [];
    let q = produce(p, (d) => {
      const a2 = addTrack(d, 'audio');
      ids = [insertClip(d, createMediaClip(audio, 'audio', a1, 25), 0).id, insertClip(d, createMediaClip(audio, 'audio', a2, 25), 500).id];
      d.clips[ids[1]].start = 500; // überlappt a (0..750) um 250
    });
    q = produce(q, (d) => { expect(applyCrossfade(d, ids[1])).toBe(true); });
    expect(q.clips[ids[1]].fadeIn).toBe(250);
    expect(q.clips[ids[0]].fadeOut).toBe(250);
  });
});

describe('snap', () => {
  it('rastet Anfang oder Ende ein', () => {
    expect(snapRange(98, 50, [0, 100, 300], 5)).toEqual({ start: 100, snapTo: 100 });
    expect(snapRange(248, 50, [0, 300], 5)).toEqual({ start: 250, snapTo: 300 });
    expect(snapRange(150, 50, [0, 300], 5).snapTo).toBeNull();
  });
});

describe('evaluateFrame', () => {
  it('ordnet Ebenen, wendet Fades an, respektiert Mute/Solo', () => {
    const { p, v1, a1, g1 } = setup();
    let ids: string[] = [];
    let q = produce(p, (d) => {
      const vc = insertClip(d, createMediaClip(video, 'video', v1, 25), 0);
      vc.fadeIn = 10;
      const lt = insertClip(d, createLowerThirdClip('bar', g1, 25), 0);
      const ac = insertClip(d, createMediaClip(audio, 'audio', a1, 25), 0);
      ids = [vc.id, lt.id, ac.id];
    });
    let s = evaluateFrame(q, 5);
    expect(s.visual.map((l) => l.kind)).toEqual(['video', 'lowerThird']); // unten -> oben
    expect(s.visual[0].transform.opacity).toBeCloseTo(0.5);
    expect(s.audio).toHaveLength(2);
    expect(s.visual[1].pin).toBeCloseTo(5 / 12);

    // Mute/Solo sitzen im Kanalzug (model/audioMix.ts), evaluateFrame liefert nur Clip-Pegel + Spur
    expect(s.audio.find((a) => a.clipId === ids[2])!.trackId).toBe(a1);
    q = produce(q, (d) => { d.tracks.find((t) => t.id === a1)!.muted = true; });
    expect(effectiveTrackGain(q, q.tracks.find((t) => t.id === a1)!)).toBe(0);
    expect(effectiveTrackGain(q, q.tracks.find((t) => t.id === v1)!)).toBe(1);

    q = produce(q, (d) => { const t = d.tracks.find((t) => t.id === a1)!; t.muted = false; t.solo = true; });
    expect(effectiveTrackGain(q, q.tracks.find((t) => t.id === v1)!)).toBe(0); // Video-Ton wird durch Solo ausgeschlossen
    expect(effectiveTrackGain(q, q.tracks.find((t) => t.id === a1)!)).toBe(1);

    expect(evaluateFrame(q, 100000).visual).toHaveLength(0);
  });
});
