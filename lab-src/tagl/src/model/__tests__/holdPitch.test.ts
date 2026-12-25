/** «Tonhöhe halten» im Modell: ein Haken am Clip, der nur zählt, wenn das Tempo ein anderes ist */
import { describe, expect, it } from 'vitest';
import { makeEvaluator } from '../../engine/evaluate';
import { heldSource, holdId, holdsPitch } from '../clipKinds';
import { createProject } from '../defaults';
import { createTextClip, insertClip, setClipSpeed, setHoldPitch, splitClip } from '../ops';
import * as seq from '../sequence';
import { parseProject, serializeProject } from '../serialize';
import { audioTracks, visualTracks } from '../tracks';
import type { MediaClip, Project } from '../types';

function setup() {
  const p = createProject({ fps: 25 });
  p.assets.m = { id: 'm', name: 'm.mp4', kind: 'video', size: 1, lastModified: 0, duration: 40, width: 1920, height: 1080, audio: true };
  const [V1, V2] = visualTracks(p).map((t) => t.id), [A1] = audioTracks(p).map((t) => t.id);
  const put = (at: number, i: number, o: number) => seq.editFromSource(p, { assetId: 'm', sourceIn: i, sourceOut: o, at, videoTrack: V1, audioTrack: A1 }, { mode: 'overwrite' }) as [MediaClip, MediaClip];
  return { p, V1, V2, A1, put, get: (id: string) => p.clips[id] as MediaClip };
}
const sound = (p: Project, f: number) => makeEvaluator(p, 'sound')(f).audio;

describe('Haken setzen', () => {
  it('wirkt nur bei anderem Tempo, bleibt aber gemerkt', () => {
    const { p, put, get } = setup(), [, a] = put(0, 0, 100);
    expect(setHoldPitch(p, a.id, true)).toBe(true);
    expect(setHoldPitch(p, a.id, true)).toBe(false);
    expect([get(a.id).holdPitch, holdsPitch(get(a.id))]).toEqual([true, false]);
    expect(sound(p, 10)[0].assetId).toBe('m');
    setClipSpeed(p, a.id, 2);
    expect(holdsPitch(get(a.id))).toBe(true);
    expect(sound(p, 10)[0]).toMatchObject({ assetId: holdId('m', 2), rate: 1 });
    expect(setHoldPitch(p, a.id, false)).toBe(true);
    expect('holdPitch' in get(a.id)).toBe(false);
    expect(sound(p, 10)[0]).toMatchObject({ assetId: 'm', rate: 2 });
  });
  it('nicht auf gesperrten Spuren und nicht für Titel', () => {
    const { p, V2, A1, put } = setup(), [, a] = put(0, 0, 100), t = insertClip(p, createTextClip(V2, 25), 0);
    p.tracks.find((x) => x.id === A1)!.locked = true;
    expect(setHoldPitch(p, a.id, true)).toBe(false);
    expect(setHoldPitch(p, t.id, true)).toBe(false);
    expect(setHoldPitch(p, 'weg', true)).toBe(false);
  });
  it('mit Tempo und Richtung in einem Zug, für Bild und Ton', () => {
    const { p, put, get } = setup(), ids = put(0, 0, 100).map((c) => c.id);
    expect(seq.setSpeed(p, ids, 2, { reverse: true, holdPitch: true })).toMatchObject({ changed: 2 });
    expect(ids.map((id) => [get(id).speed, get(id).reverse, get(id).holdPitch, get(id).duration])).toEqual([[2, true, true, 50], [2, true, true, 50]]);
    expect(seq.setSpeed(p, ids, 2, { holdPitch: false })).toMatchObject({ changed: 2 });
    expect(seq.setSpeed(p, ids, 2, {})).toMatchObject({ changed: 0 });
    expect(ids.some((id) => 'holdPitch' in get(id))).toBe(false);
  });
});

describe('Schnitt', () => {
  it('Teile und Kopien behalten den Haken; am Bild und an der Länge ändert er nichts', () => {
    const { p, put, A1 } = setup(), [v, a] = put(0, 0, 100);
    seq.setSpeed(p, [v.id, a.id], 0.5, { ripple: true });
    const before = [0, 60, 199].map((f) => makeEvaluator(p)(f).visual);
    seq.setSpeed(p, [v.id, a.id], 0.5, { holdPitch: true });
    expect([0, 60, 199].map((f) => makeEvaluator(p)(f).visual)).toEqual(before);
    splitClip(p, a.id, 70);
    seq.placeCopies(p, [{ clip: p.clips[a.id], start: 300, trackId: A1 }], { mode: 'overwrite' });
    const all = Object.values(p.clips).filter((c) => c.trackId === A1) as MediaClip[];
    expect(all).toHaveLength(3);
    expect(all.every((c) => c.holdPitch)).toBe(true);
  });
  it('durchgehende Schnitte verbinden: nur, wenn beide Hälften gleich klingen', () => {
    const { p, put, A1, get } = setup(), [v, a] = put(0, 0, 100);
    seq.setSpeed(p, [v.id, a.id], 2);
    seq.addEdit(p, [A1], 20);
    const right = Object.values(p.clips).find((c) => c.trackId === A1 && c.start === 20)!;
    setHoldPitch(p, right.id, true);
    expect(seq.isThroughEdit(p.clips[a.id], right)).toBe(false);
    expect(seq.joinThroughEdits(p)).toBe(0);
    setHoldPitch(p, a.id, true);
    expect(seq.joinThroughEdits(p)).toBe(1);
    expect(get(a.id)).toMatchObject({ duration: 50, holdPitch: true });
    seq.setSpeed(p, [v.id, a.id], 1);
    seq.addEdit(p, [A1], 20);
    setHoldPitch(p, a.id, false); // bei Tempo 1 hört man ihn nicht
    expect(seq.isThroughEdit(p.clips[a.id], Object.values(p.clips).find((c) => c.trackId === A1 && c.start === 20)!)).toBe(true);
  });
});

describe('Speichern', () => {
  it('alte Projekte bleiben Zeichen für Zeichen gleich', () => {
    const { p, put } = setup(), ids = put(0, 0, 100).map((c) => c.id);
    seq.setSpeed(p, ids, 1.7);
    const text = serializeProject(p);
    expect(text).not.toContain('holdPitch');
    const at = (s: string) => JSON.parse(s).project.clips;
    expect(at(serializeProject(parseProject(text)))).toEqual(at(text));
  });
  it('der Haken bleibt; Unfug und Haken an Titeln fallen weg', () => {
    const { p, put, V2 } = setup(), [v, a] = put(0, 0, 100), t = insertClip(p, createTextClip(V2, 25), 0);
    setHoldPitch(p, a.id, true);
    Object.assign(p.clips[v.id], { holdPitch: 'ja' });
    Object.assign(p.clips[t.id], { holdPitch: true });
    const { clips } = parseProject(serializeProject(p));
    expect([v, a, t].map((c) => (clips[c.id] as MediaClip).holdPitch)).toEqual([undefined, true, undefined]);
    expect('holdPitch' in clips[v.id]).toBe(false);
  });
});

it('Quelle in anderem Tempo: Name und zurück', () => {
  for (const speed of [0.1, 0.333, 1.5015, 10]) for (const source of ['m', 'seq:a:b', 'hold:x']) expect(heldSource(holdId(source, speed))).toEqual({ source, speed });
  for (const id of ['m', 'seq:a']) expect(heldSource(id)).toBeNull();
});
