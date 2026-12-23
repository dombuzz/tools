import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import { evaluateFrame, makeEvaluator } from '../../engine/evaluate';
import { frameKey } from '../../engine/frameKey';
import { collectAudioSegments, planAudioMix } from '../../export/audioRender';
import { createProject } from '../defaults';
import { groupTracks } from '../groups';
import { addClipFromRange, createTextClip, insertClip, projectDuration, removeAsset, setBusFx, setTrackSend } from '../ops';
import { parseProject, serializeProject } from '../serialize';
import { activate, activeSequence, addSequence, allClips, clipAtFps, closeSequence, duplicateSequence, ensureSequences, inEachSequence, removeSequence, renameSequence, sequencesOf, titleOf } from '../tabs';
import type { Clip, MediaClip, Project } from '../types';

const file = (project: unknown) => JSON.stringify({ format: 'nle-project', version: 1, project });
const audio = (p: Project) => p.tracks.filter((t) => t.kind === 'audio');
const names = (p: Project) => sequencesOf(p).map((s) => (s.id === p.activeSequenceId ? `*${s.name}` : s.name));
/** Projekt, dessen Startsequenz etwas von allem enthält */
function setup() {
  const p = createProject({ name: 'Beitrag' });
  p.assets = { a: { id: 'a', name: 'a.wav', kind: 'audio', size: 1, lastModified: 0, duration: 60 }, v: { id: 'v', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: 60, width: 1920, height: 1080 } };
  const [a1] = audio(p);
  const v1 = p.tracks.find((t) => t.kind === 'video')!;
  const put = (trackId: string, at: number, assetId: string) => addClipFromRange(p, { assetId, sourceInFrame: 10, sourceOutFrame: 110, trackId, timelineStartFrame: at, mode: assetId === 'a' ? 'audio' : 'video' })!;
  const [sound, picture] = [put(a1.id, 20, 'a'), put(v1.id, 20, 'v')];
  sound.link = picture.link = 'lnk_1';
  a1.gainKeyframes = [{ t: 0, v: 1, ease: 'linear' }, { t: 50, v: 0.2, ease: 'linear' }];
  p.markers = [{ id: 'mk_1', frame: 33, name: 'Hier' }];
  p.inPoint = 5;
  p.outPoint = 90;
  groupTracks(p, [v1.id], 'Bild');
  setBusFx(p, 'A', { reverbMix: 0.5 });
  setTrackSend(p, a1.id, 'A', 1);
  p.master = { gain: 0.8 };
  return { p, first: p.activeSequenceId!, sound, picture, a1, v1 };
}
/** Ohne Liste, wie eine Datei aus der Zeit vor den Tabs */
const old = (p: Project) => {
  const { sequences: _s, activeSequenceId: _a, ...rest } = structuredClone(p);
  return rest as Project;
};

describe('Ältere Projekte', () => {
  it('werden beim Laden zur Startsequenz, ihr Inhalt bleibt Wort für Wort gleich', () => {
    const before = old(parseProject(file(setup().p)));
    const p = parseProject(file(before));
    expect(names(p)).toEqual(['*Sequenz 1']);
    expect(p.sequences![0].content).toBeUndefined();
    expect(old(p)).toEqual(before);
  });
  it('funktionieren auch ohne Liste; die erste Änderung an den Tabs legt sie an und lässt sich zurücknehmen', () => {
    const p0 = old(setup().p);
    expect(sequencesOf(p0)).toHaveLength(1);
    expect(titleOf(p0)).toBe('Beitrag');
    activate(p0, 'gibt es nicht');
    closeSequence(p0, '');
    removeSequence(p0, '');
    expect('sequences' in p0).toBe(false);
    const p1 = produce(p0, (d) => void addSequence(d));
    expect(names(p1)).toEqual(['Sequenz 1', '*Sequenz 2']);
    expect('sequences' in p0).toBe(false); // der Stand davor ist unberührt, Undo führt genau dorthin
  });
});

describe('Wechsel', () => {
  it('tauscht den ganzen Inhalt aus und wieder zurück', () => {
    const { p, first } = setup();
    const before = structuredClone(p);
    const second = addSequence(p);
    expect(names(p)).toEqual(['Sequenz 1', '*Sequenz 2']);
    expect([Object.keys(p.clips).length, p.markers, p.inPoint, p.outPoint, p.groups, p.buses, p.master]).toEqual([0, undefined, undefined, undefined, undefined, undefined, undefined]);
    expect(p.tracks).toHaveLength(4);
    p.width = 1080;
    p.height = 1920;
    activate(p, first);
    expect({ ...p, sequences: undefined }).toEqual({ ...before, sequences: undefined });
    expect(p.sequences!.find((s) => s.id === second)!.content).toMatchObject({ width: 1080, height: 1920, clips: {} });
    activate(p, second);
    expect([p.width, p.height]).toEqual([1080, 1920]);
    expect(p.assets).toBe(p.assets); // Medien gelten für alle
    expect(Object.keys(p.assets)).toEqual(['a', 'v']);
  });
  it('kopiert nichts: Die Teile bleiben dieselben Objekte (schnell, wenig Speicher)', () => {
    const { p, first } = setup();
    const a = produce(p, (d) => void addSequence(d));
    const inner = a.sequences!.find((s) => s.id === first)!.content!;
    const b = produce(a, (d) => activate(d, first));
    expect(b.clips).toBe(inner.clips);
    expect(b.tracks).toBe(inner.tracks);
    expect(produce(b, (d) => activate(d, first))).toBe(b); // schon offen: nichts geschieht
    expect(produce(b, (d) => activate(d, 'weg'))).toBe(b);
  });
});

describe('Anlegen, duplizieren, umbenennen, schliessen, löschen', () => {
  it('neue Sequenz: leer, im Format der offenen, rechts daneben, mit freiem Namen', () => {
    const { p, first } = setup();
    p.fps = 50;
    const s2 = addSequence(p);
    expect(p.fps).toBe(50);
    activate(p, first);
    addSequence(p);
    expect(names(p)).toEqual(['Sequenz 1', '*Sequenz 3', 'Sequenz 2']);
    renameSequence(p, s2, '  Social  ');
    renameSequence(p, first, '   ');
    addSequence(p, 'Trailer');
    expect(names(p)).toEqual(['Sequenz 1', 'Sequenz 3', '*Trailer', 'Social']);
    expect(titleOf(p)).toBe('Beitrag - Trailer');
  });
  it('Kopie: gleicher Inhalt, lauter eigene Kennungen, Verweise stimmen', () => {
    const { p, first } = setup();
    duplicateSequence(p, first);
    const src = p.sequences!.find((s) => s.id === first)!.content!;
    expect(names(p)).toEqual(['Sequenz 1', '*Sequenz 1 Kopie']);
    const ids = (c: Pick<Project, 'tracks' | 'clips' | 'groups' | 'markers'>) => [...c.tracks.map((t) => t.id), ...Object.keys(c.clips), ...Object.keys(c.groups ?? {}), ...(c.markers ?? []).map((m) => m.id), ...Object.values(c.clips).flatMap((x) => x.link ?? [])];
    expect(ids(p).filter((x) => ids(src).includes(x))).toEqual([]);
    expect(Object.entries(p.clips).every(([id, c]) => c.id === id && p.tracks.some((t) => t.id === c.trackId))).toBe(true);
    expect(new Set(Object.values(p.clips).map((c) => c.link)).size).toBe(1); // Bild und Ton bleiben verknüpft
    expect(p.tracks.filter((t) => t.groupId).every((t) => p.groups![t.groupId!].id === t.groupId)).toBe(true);
    const plain = (c: Pick<Project, 'tracks' | 'clips'>) => JSON.stringify([c.tracks.map((t) => ({ ...t, id: 0, groupId: 0 })), Object.values(c.clips).map((x) => ({ ...x, id: 0, trackId: 0, link: 0 }))]);
    expect(plain(p)).toBe(plain(src));
    duplicateSequence(p, p.activeSequenceId!);
    expect(names(p)).toEqual(['Sequenz 1', 'Sequenz 1 Kopie', '*Sequenz 1 Kopie 2']);
    // Änderungen an der Kopie lassen das Original in Ruhe
    p.tracks[0].name = 'anders';
    Object.values(p.clips)[0].start = 999;
    expect(JSON.stringify(src)).not.toMatch(/anders|999/);
    expect(duplicateSequence(p, 'weg')).toBeNull();
  });
  it('schliessen lässt die Sequenz im Projekt, der letzte offene Tab bleibt', () => {
    const { p, first } = setup();
    const second = addSequence(p);
    closeSequence(p, second);
    expect(activeSequence(p).id).toBe(first);
    expect(p.sequences!.map((s) => !!s.closed)).toEqual([false, true]);
    closeSequence(p, first);
    expect(p.sequences!.map((s) => !!s.closed)).toEqual([false, true]);
    activate(p, second); // wieder öffnen
    expect(p.sequences!.some((s) => s.closed)).toBe(false);
    closeSequence(p, first); // eine andere als die offene
    expect([activeSequence(p).id, p.sequences![0].closed]).toEqual([second, true]);
  });
  it('löschen öffnet die Nachbarin, notfalls eine geschlossene; die letzte bleibt', () => {
    const { p, first, sound } = setup();
    const second = addSequence(p);
    closeSequence(p, first);
    removeSequence(p, second);
    expect(names(p)).toEqual(['*Sequenz 1']);
    expect(p.clips[sound.id]).toBeDefined();
    expect(p.sequences![0].closed).toBeUndefined();
    removeSequence(p, first);
    expect(names(p)).toEqual(['*Sequenz 1']);
  });
  it('jede Sequenz der Reihe nach bearbeiten: danach ist alles offen und geschlossen wie zuvor', () => {
    const { p, first } = setup();
    const second = addSequence(p);
    const third = addSequence(p);
    closeSequence(p, second);
    const seen: string[] = [];
    inEachSequence(p, (d) => void seen.push(d.activeSequenceId!));
    expect(seen.sort()).toEqual([first, second, third].sort());
    expect(activeSequence(p).id).toBe(third);
    expect(p.sequences!.map((s) => !!s.closed)).toEqual([false, true, false]);
  });
});

describe('Speichern und Laden', () => {
  it('alle Sequenzen samt offener und geschlossenen', () => {
    const { p, first } = setup();
    const second = addSequence(p, 'Kurzfassung');
    insertClip(p, createTextClip(p.tracks.find((t) => t.kind === 'graphic')!.id, p.fps), 7);
    closeSequence(p, first);
    const q = parseProject(serializeProject(p));
    expect(names(q)).toEqual(['Sequenz 1', '*Kurzfassung']);
    expect(q.activeSequenceId).toBe(second);
    expect(q.sequences![0].closed).toBe(true);
    expect(allClips(q)).toHaveLength(3);
    expect(parseProject(serializeProject(q))).toEqual(q);
  });
  it('auch ruhende Sequenzen werden ergänzt und bereinigt', () => {
    const { p } = setup();
    addSequence(p);
    const raw = JSON.parse(serializeProject(p));
    const rest = raw.project.sequences[0].content;
    delete rest.tracks[2].eq;
    rest.tracks[2].pan = 7;
    rest.buses.A.fx.reverbMix = 99;
    for (const c of Object.values(rest.clips) as any[]) delete c.transform;
    const q = parseProject(JSON.stringify(raw)).sequences![0].content!;
    expect(q.tracks[2]).toMatchObject({ pan: 1, eq: { lowGainDb: 0 } });
    expect(q.buses!.A!.fx!.reverbMix).toBe(1);
    expect(Object.values(q.clips).every((c) => c.transform.scale === 1)).toBe(true);
  });
  it('beschädigte Listen: Unbrauchbares fällt weg, der offene Inhalt geht nie verloren', () => {
    const { p, sound } = setup();
    addSequence(p);
    const good = JSON.parse(JSON.stringify(p.sequences![0]));
    activate(p, good.id);
    const load = (sequences: unknown, activeSequenceId: unknown) => parseProject(file({ ...p, sequences, activeSequenceId }));
    for (const x of [null, 'x', 5, [], {}]) {
      const q = load(x, 'weg');
      expect(names(q)).toEqual(['*Sequenz 1']);
      expect(q.clips[sound.id]).toBeDefined();
    }
    // Eintrag ohne Inhalt, doppelte und leere Kennungen, fehlender Name
    const q = load([{ id: 'x' }, null, { ...good, id: 'b', name: 3 }, { ...good, id: 'b' }, { ...good, id: '' }, { id: 'c', name: 'C', content: { tracks: 'nein' } }], 'offen');
    expect(names(q)).toEqual(['*Sequenz 2', 'Sequenz 1']);
    expect(q.clips[sound.id]).toBeDefined();
    // Die offene darf keinen zweiten Inhalt mitbringen und nicht geschlossen sein
    const r = load([{ ...good, id: 'o', closed: true }], 'o');
    expect(r.sequences).toEqual([{ id: 'o', name: good.name }]);
  });
  it('ensureSequences ändert nichts, wo es schon eine Liste gibt', () => {
    const { p } = setup();
    const list = p.sequences;
    expect(ensureSequences(p)).toBe(list);
  });
});

describe('Isolierung', () => {
  const two = () => {
    const s = setup();
    const { p, first } = s;
    const second = addSequence(p);
    const c = addClipFromRange(p, { assetId: 'a', sourceInFrame: 500, sourceOutFrame: 540, trackId: audio(p)[0].id, timelineStartFrame: 20, mode: 'audio' })!;
    return { ...s, second, other: c, at: (id: string) => produce(p, (d) => activate(d, id)) };
  };
  it('Bild, Ton, Dauer und Mischplan kennen nur die offene Sequenz', () => {
    const { first, second, sound, picture, other, at } = two();
    const [p1, p2] = [at(first), at(second)];
    expect([projectDuration(p1), projectDuration(p2)]).toEqual([120, 60]);
    for (const [p, ids, pics] of [[p1, [sound.id], [picture.id]], [p2, [other.id], []]] as const) {
      const evalAt = makeEvaluator(p);
      for (const f of [20, 40, 59, 100]) {
        const s = evalAt(f);
        expect(s).toEqual(evaluateFrame(p, f));
        expect(s.audio.map((x) => x.clipId).filter((id) => !(ids as readonly string[]).includes(id))).toEqual([]);
        expect(s.visual.map((x) => x.clipId).filter((id) => !(pics as readonly string[]).includes(id))).toEqual([]);
      }
      expect(collectAudioSegments(p, 200).map((x) => x.clipId)).toEqual(ids);
    }
    // Hall auf dem Bus der ersten Sequenz: nur dort braucht ein Ausschnitt Vorlauf
    expect(planAudioMix(p1, 20, undefined, 60).lead).toBeGreaterThan(0);
    expect(planAudioMix(p2, 20, undefined, 30).lead).toBe(0);
  });
  it('ein Auswerter der einen Sequenz merkt vom Wechsel nichts', () => {
    const { first, second, at } = two();
    const before = makeEvaluator(at(first));
    const want = JSON.stringify(before(40));
    makeEvaluator(at(second))(40);
    expect(JSON.stringify(before(40))).toBe(want);
  });
  it('Bild-Cache: gleicher Schlüssel nur bei gleichem Bild, egal aus welcher Sequenz', () => {
    const { p, first } = setup();
    const copy = duplicateSequence(p, first)!;
    const key = (q: Project, f: number) => frameKey(evaluateFrame(q, f), q.width, q.height);
    const [p1, p2] = [produce(p, (d) => activate(d, first)), produce(p, (d) => activate(d, copy))];
    expect(key(p1, 40)).toBe(key(p2, 40).replaceAll(Object.keys(p2.groups!)[0], Object.keys(p1.groups!)[0]));
    const moved = produce(p2, (d) => void (Object.values(d.clips).find((c) => c.kind === 'video')!.srcIn += 1));
    expect(key(moved, 40)).not.toBe(key(p2, 40));
    expect(key({ ...p1, width: 1080, height: 1920 }, 40)).not.toBe(key(p1, 40));
  });
  it('Medium entfernen räumt in allen Sequenzen auf und lässt die offene offen', () => {
    const { p, first, second, picture } = two();
    expect(removeAsset(p, 'a')).toBe(2);
    expect(activeSequence(p).id).toBe(second);
    expect(allClips(p).map((c) => c.id)).toEqual([picture.id]);
    expect(p.sequences!.find((s) => s.id === first)!.content!.markers).toHaveLength(1);
  });
});

describe('Clips zwischen Bildraten', () => {
  const clip = (start: number, duration: number, extra: Partial<MediaClip> = {}): Clip => ({ id: 'c', kind: 'audio', assetId: 'a', trackId: 't', name: 'c', start, duration, srcIn: 30, fadeIn: 5, fadeOut: 0, gain: 1, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, keyframes: {}, ...extra }) as Clip;
  it('behält Zeiten in Sekunden und lässt Schnitte ohne Lücke', () => {
    const c = clipAtFps(clip(25, 50, { keyframes: { gain: [{ t: 0, v: 1, ease: 'linear' }, { t: 10, v: 0, ease: 'linear' }] }, transitionIn: { kind: 'fade', duration: 5 } }), 25, 50);
    expect([c.start, c.duration, c.srcIn, c.fadeIn, c.transitionIn!.duration, c.keyframes.gain!.map((k) => k.t)]).toEqual([50, 100, 60, 10, 10, [0, 20]]);
    for (const [from, to] of [[50, 24], [60, 25], [30, 24]]) {
      let at = 3;
      let end: number | null = null;
      for (const d of [7, 1, 13, 22, 5]) {
        const x = clipAtFps(clip(at, d), from, to);
        if (end !== null) expect(x.start).toBeLessThanOrEqual(end);
        expect(x.duration).toBeGreaterThanOrEqual(1);
        if (d > 3) end = x.start + x.duration;
        else end = null;
        at += d;
      }
    }
  });
  it('legt keine zwei Keyframes auf denselben Frame und ändert bei gleicher Rate nichts', () => {
    const c = clip(0, 50, { keyframes: { gain: [{ t: 0, v: 1, ease: 'linear' }, { t: 1, v: 0.5, ease: 'linear' }, { t: 2, v: 0, ease: 'linear' }] } });
    const ts = clipAtFps(c, 50, 24).keyframes.gain!.map((k) => k.t);
    expect(new Set(ts).size).toBe(ts.length);
    expect(clipAtFps(c, 25, 25)).toBe(c);
  });
});
