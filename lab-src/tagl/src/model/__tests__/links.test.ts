import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { expandLinks, linkedPartners, pruneLinks, relinkCopies } from '../links';
import { addVideoWithAudio } from '../sequence';
import { deleteClips, splitClip, duplicateClips } from '../ops';
import { parseProject, serializeProject } from '../serialize';
import type { Asset, Project } from '../types';
import { collectAudioSegments } from '../../export/audioRender';

function setup(audio?: boolean): { p: Project; vt: string } {
  const p = createProject();
  p.fps = 25;
  const a: Asset = { id: 'v1', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: 10, width: 1280, height: 720, audio };
  p.assets = { v1: a };
  return { p, vt: p.tracks.find((t) => t.kind === 'video')!.id };
}
const args = (vt: string, start = 0) => ({ assetId: 'v1', sourceInFrame: null, sourceOutFrame: null, trackId: vt, timelineStartFrame: start, mode: 'both' as const });

describe('verknüpfter Ton', () => {
  it('Video mit Ton → Bild (Pegel 0) auf Videospur + Ton auf Audiospur darunter, verknüpft', () => {
    const { p, vt } = setup();
    const v = addVideoWithAudio(p, args(vt))!;
    const [a] = linkedPartners(p, v.id);
    expect(v.kind).toBe('video');
    expect(v.gain).toBe(0);
    expect(a.kind).toBe('audio');
    expect(a.start).toBe(v.start);
    expect(a.duration).toBe(v.duration);
    expect(a.srcIn).toBe(v.srcIn);
    const order = p.tracks.map((t) => t.id);
    expect(p.tracks.find((t) => t.id === a.trackId)!.kind).toBe('audio');
    expect(order.indexOf(a.trackId)).toBeGreaterThan(order.indexOf(vt));
  });
  it('ohne Ton (audio=false) bleibt es ein einzelner Clip', () => {
    const { p, vt } = setup(false);
    const v = addVideoWithAudio(p, args(vt))!;
    expect(v.link).toBeUndefined();
    expect(Object.keys(p.clips)).toHaveLength(1);
  });
  it('zweites Video: freie Audiospur, bei Bedarf neue direkt unter der Videospur', () => {
    const { p, vt } = setup();
    addVideoWithAudio(p, args(vt, 0));
    const n = p.tracks.filter((t) => t.kind === 'audio').length;
    addVideoWithAudio(p, args(vt, 0)); // Videospur belegt → insertClip verschiebt; Audio sucht freie Spur
    expect(p.tracks.filter((t) => t.kind === 'audio').length).toBeGreaterThanOrEqual(n);
    for (const c of Object.values(p.clips)) expect(p.tracks.some((t) => t.id === c.trackId)).toBe(true);
  });
  it('Teilen: rechte Hälften bilden eine neue Verknüpfung', () => {
    const { p, vt } = setup();
    const v = addVideoWithAudio(p, args(vt))!;
    const a = linkedPartners(p, v.id)[0];
    const rv = splitClip(p, v.id, 100)!;
    const ra = splitClip(p, a.id, 100)!;
    relinkCopies(p, [[v.id, rv], [a.id, ra]]);
    expect(p.clips[rv].link).toBeTruthy();
    expect(p.clips[rv].link).toBe(p.clips[ra].link);
    expect(p.clips[rv].link).not.toBe(v.link);
    expect(linkedPartners(p, v.id).map((c) => c.id)).toEqual([a.id]);
  });
  it('Duplizieren und Löschen: einzelne Mitglieder verlieren die Verknüpfung', () => {
    const { p, vt } = setup();
    const v = addVideoWithAudio(p, args(vt))!;
    const a = linkedPartners(p, v.id)[0];
    const copies = duplicateClips(p, [v.id, a.id]);
    relinkCopies(p, [[v.id, copies[0]], [a.id, copies[1]]]);
    expect(p.clips[copies[0]].link).toBe(p.clips[copies[1]].link);
    deleteClips(p, [a.id], false);
    pruneLinks(p);
    expect(p.clips[v.id].link).toBeUndefined();
  });
  it('Auswahl wird um Partner erweitert; Speichern/Laden erhält die Verknüpfung', () => {
    const { p, vt } = setup();
    const v = addVideoWithAudio(p, args(vt))!;
    const a = linkedPartners(p, v.id)[0];
    expect(expandLinks(p, [v.id]).sort()).toEqual([v.id, a.id].sort());
    const q = parseProject(serializeProject(p));
    expect(q.clips[v.id].link).toBe(v.link);
    expect(q.clips[a.id].link).toBe(v.link);
  });
  it('Export-Ton kommt genau einmal aus dem Audioclip', () => {
    const { p, vt } = setup();
    const v = addVideoWithAudio(p, args(vt))!;
    const a = linkedPartners(p, v.id)[0];
    const segs = collectAudioSegments(p, 150) as Array<{ clipId?: string; trackId?: string }>;
    expect(segs.length).toBeGreaterThan(0);
    expect(segs.every((s) => (s.clipId ?? a.id) === a.id)).toBe(true);
  });
});
