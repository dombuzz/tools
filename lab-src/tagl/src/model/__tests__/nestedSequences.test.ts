/** Verschachtelte Sequenzen im Modell: Schutz vor Ringen und zu grosser Tiefe, Laden, Löschen, Umbenennen, Schneiden */
import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import { canPlace, isSound, isTimed } from '../clipKinds';
import { createProject } from '../defaults';
import { linkedPartners } from '../links';
import { MAX_SEQUENCE_DEPTH, buildNested, nestProblem, nestProblemOf, nestReason, nestedSequences, nestedUses, sequenceFrames } from '../nesting';
import { clipEnd, createTextClip, deleteSequence, insertClip, projectDuration, removeAsset, splitClip, trimClip } from '../ops';
import { moveClipsTo, placeCopies, placeNew, setSpeed, slipClips, trimEdges } from '../sequence';
import { parseProject, serializeProject } from '../serialize';
import { hasSound } from '../sound';
import { activate, activeSequence, addSequence, clipsIn, closeSequence, duplicateSequence, renameSequence, sequencesOf, viewOf } from '../tabs';
import type { Clip, Project, SequenceClip } from '../types';

const file = (project: unknown) => JSON.stringify({ format: 'nle-project', version: 1, project });
const track = (p: Project, kind: 'video' | 'audio') => p.tracks.findLast((t) => t.kind === kind)!.id;
const nested = (p: Project, id = activeSequence(p).id) => Object.values(clipsIn(p, id)!).filter((c): c is SequenceClip => c.kind === 'sequence');
/** Text von `frames` Bildern ab `at` auf die oberste Spur der offenen Sequenz legen; dort liegt sonst nichts */
function title(p: Project, at: number, frames: number) {
  const c = createTextClip(p.tracks[0].id, p.fps);
  c.duration = frames;
  return insertClip(p, c, at);
}
/** `inner` in die Sequenz `outer` legen (Bild und Ton) */
function nest(p: Project, inner: string, outer: string, at = 0) {
  activate(p, outer);
  const clips = buildNested(p, inner, at, track(p, 'video'), track(p, 'audio'));
  for (const c of clips) insertClip(p, c, at);
  return clips;
}
/** Projekt mit den Sequenzen A, B, C …, in jeder ein Titel von 100 Bildern */
function setup(n = 3) {
  const p = createProject({ name: 'Beitrag' });
  addSequence(p, 'A');
  const ids = [p.activeSequenceId!];
  for (let i = 1; i < n; i++) ids.push(addSequence(p, String.fromCharCode(65 + i)));
  p.sequences = p.sequences!.filter((s) => ids.includes(s.id)); // die leere Startsequenz weg
  for (const id of ids) {
    activate(p, id);
    title(p, 500, 100);
  }
  activate(p, ids[0]);
  return { p, ids, a: ids[0], b: ids[1], c: ids[2] };
}

describe('Verschachteln', () => {
  it('ergibt Bild und Ton als verknüpftes Paar in der Länge der Sequenz', () => {
    const { p, a, b } = setup();
    const [picture, sound] = nest(p, b, a);
    expect(picture).toMatchObject({ kind: 'sequence', sequenceId: b, name: 'B', start: 0, duration: 600, srcIn: 0, speed: 1, reverse: false, gain: 0 });
    expect('sound' in picture).toBe(false);
    expect(sound).toMatchObject({ kind: 'sequence', sequenceId: b, sound: true, start: 0, duration: 600, gain: 1 });
    expect(linkedPartners(p, picture.id).map((c) => c.id)).toEqual([sound.id]);
    expect([isSound(picture), isSound(sound), hasSound(picture), hasSound(sound), isTimed(picture), isTimed(sound)]).toEqual([false, true, false, true, true, true]);
    expect(p.tracks.find((t) => t.id === sound.trackId)!.kind).toBe('audio');
  });
  it('Bild gehört auf Bildspuren, Ton auf Tonspuren', () => {
    for (const kind of ['video', 'graphic', 'audio', 'caption'] as const) {
      expect(canPlace(kind, 'sequence')).toBe(kind === 'video' || kind === 'graphic');
      expect(canPlace(kind, 'sequence', true)).toBe(kind === 'audio');
    }
    const { p, a, b } = setup();
    const [picture, sound] = buildNested(p, b, 0, track(p, 'audio'), track(p, 'video'));
    expect(() => insertClip(p, picture, 0)).toThrow(/passt nicht/);
    expect(() => insertClip(p, sound, 0)).toThrow(/passt nicht/);
    expect(placeNew(p, [picture], { mode: 'overwrite' })).toBe(false);
    expect(nested(p, a)).toHaveLength(0);
  });
  it('rechnet die Länge auf die Bildrate der äusseren um', () => {
    const { p, a, b } = setup();
    activate(p, b);
    p.fps = 50;
    activate(p, a);
    expect(sequenceFrames(p, b)).toBe(300); // 600 Bilder bei 50 = 12 s = 300 bei 25
    expect(sequenceFrames(p, b, 30)).toBe(360);
    expect(nest(p, b, a)[0].duration).toBe(300);
    expect(sequenceFrames(p, 'fehlt')).toBeNull();
    const empty = addSequence(p);
    activate(p, a);
    expect(sequenceFrames(p, empty)).toBe(0);
    expect(buildNested(p, empty, 0, 'v', 'a')).toEqual([]);
  });
});

describe('Schutz vor Ringen', () => {
  it('weder sich selbst noch auf Umwegen', () => {
    const { p, a, b, c } = setup();
    expect(nestProblem(p, a)).toBe('self');
    expect(nestProblem(p, b)).toBeNull();
    nest(p, b, a);
    activate(p, b);
    expect(nestProblem(p, a)).toBe('ring'); // A → B → A
    nest(p, c, b);
    activate(p, c);
    expect(nestProblem(p, a)).toBe('ring'); // A → B → C → A
    expect(nestProblem(p, b)).toBe('ring');
    activate(p, a);
    expect(nestProblem(p, c)).toBeNull(); // A enthält C dann zweimal, einmal in B: kein Ring
    expect(nestProblem(p, 'fehlt')).toBe('missing');
    expect(new Set(['missing', 'self', 'ring', 'deep'].map((x) => nestReason(x as never))).size).toBe(4);
  });
  it('jeder Weg, einen Clip zu setzen, lehnt ab und lässt das Projekt, wie es ist', () => {
    const { p, a, b } = setup();
    nest(p, b, a);
    activate(p, b);
    const [v, au] = [track(p, 'video'), track(p, 'audio')];
    for (const id of [a, b]) {
      const before = JSON.stringify(p);
      for (const clip of buildNested(p, id, 0, v, au)) {
        expect(() => insertClip(p, clip, 0)).toThrow(nestReason(id === b ? 'self' : 'ring'));
        expect(placeNew(p, [clip], { mode: 'overwrite' })).toBe(false);
        expect(placeNew(p, [clip], { mode: 'insert' })).toBe(false);
        expect(placeCopies(p, [{ clip, start: 0, trackId: clip.trackId }], { mode: 'overwrite' })).toEqual([]);
        expect(nestProblemOf(p, [title(structuredClone(p), 0, 10), clip])).toBe(id === b ? 'self' : 'ring');
      }
      expect(JSON.stringify(p)).toBe(before);
    }
  });
  it(`höchstens ${MAX_SEQUENCE_DEPTH} ineinander, von oben wie von unten gezählt`, () => {
    const { p, ids } = setup(7);
    for (let i = 0; i < MAX_SEQUENCE_DEPTH; i++) nest(p, ids[i + 1], ids[i]); // 0 → 1 → 2 → 3 → 4
    activate(p, ids[MAX_SEQUENCE_DEPTH]);
    expect(nestProblem(p, ids[5])).toBe('deep'); // unten anhängen
    activate(p, ids[5]);
    expect(nestProblem(p, ids[0])).toBe('deep'); // oben darumlegen
    expect(nestProblem(p, ids[1])).toBeNull(); // 5 → 1 → 2 → 3 → 4: gerade noch
    nest(p, ids[1], ids[5]);
    activate(p, ids[6]);
    expect(nestProblem(p, ids[5])).toBe('deep');
    expect(nestedSequences(p)).toEqual([]);
    activate(p, ids[0]);
    expect(new Set(nestedSequences(p))).toEqual(new Set(ids.slice(1, 5)));
  });
  it('zufällig verschachtelt entsteht nie ein Ring und nie mehr als die erlaubte Tiefe', () => {
    let seed = 7;
    const rnd = (n: number) => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
    const { p, ids } = setup(8);
    let refused = 0;
    for (let i = 0; i < 400; i++) {
      const [inner, outer] = [ids[rnd(8)], ids[rnd(8)]];
      activate(p, outer);
      if (nestProblem(p, inner)) {
        refused++;
        expect(() => insertClip(p, { ...buildNested(p, inner, 0, track(p, 'video'), null)[0] }, 9e4)).toThrow();
      } else insertClip(p, buildNested(p, inner, 0, track(p, 'video'), null)[0], rnd(4000));
      if (rnd(5) === 0) for (const c of nested(p).slice(rnd(3))) delete p.clips[c.id];
    }
    const depth = (id: string, path: string[]): number => {
      expect(path).not.toContain(id);
      return Math.max(0, ...nested(p, id).map((c) => 1 + depth(c.sequenceId, [...path, id])));
    };
    expect(Math.max(...ids.map((id) => depth(id, [])))).toBe(MAX_SEQUENCE_DEPTH);
    expect(refused).toBeGreaterThan(50);
    // Laden ändert an einem erlaubten Stand nichts
    expect(parseProject(serializeProject(p))).toEqual(parseProject(serializeProject(parseProject(serializeProject(p)))));
    expect(ids.map((id) => nested(parseProject(serializeProject(p)), id).length)).toEqual(ids.map((id) => nested(p, id).length));
  });
});

describe('Laden', () => {
  it('Projekte ohne verschachtelte Sequenzen bleiben Wort für Wort gleich', () => {
    const { p } = setup();
    const once = parseProject(file(p));
    expect(parseProject(file(once))).toEqual(once);
    expect(JSON.stringify(once)).not.toMatch(/sequenceId|"sound"/);
  });
  it('ein erlaubter Stand kommt unverändert zurück', () => {
    const { p, a, b, c } = setup();
    nest(p, c, b);
    nest(p, b, a);
    p.clips[nested(p)[0].id].speed = 2;
    const back = parseProject(file(p));
    for (const id of [a, b, c]) expect(nested(back, id)).toEqual(nested(p, id));
  });
  it('Selbst- und Ringverweise, zu Tiefes und Verweise ins Leere fallen weg, alles andere bleibt', () => {
    const { p, ids } = setup(7);
    const put = (inner: string, outer: string) => {
      const clips = outer === activeSequence(p).id ? p.clips : p.sequences!.find((s) => s.id === outer)!.content!.clips;
      const id = `clip_${inner}_${outer}`;
      clips[id] = { ...(title(structuredClone(p), 0, 10) as unknown as SequenceClip), id, kind: 'sequence', sequenceId: inner, start: 1000 + Object.keys(clips).length * 10 };
    };
    put(ids[0], ids[0]); // sich selbst
    put(ids[1], ids[0]);
    put(ids[0], ids[1]); // A → B → A
    put('fehlt', ids[1]);
    for (let i = 1; i < 6; i++) put(ids[i + 1], ids[i]); // Kette von sechs
    const back = parseProject(file(p));
    const got = Object.fromEntries(ids.map((id, i) => [i, nested(back, id).map((c) => ids.indexOf(c.sequenceId))]));
    expect(got).toEqual({ 0: [1], 1: [2], 2: [3], 3: [4], 4: [], 5: [6], 6: [] });
    for (const id of ids) expect(Object.values(clipsIn(back, id)!).filter((c) => c.kind === 'text')).toHaveLength(1);
    expect(parseProject(file(back))).toEqual(back); // danach ist nichts mehr zu tun
  });
  it('unbrauchbare Angaben an solchen Clips werden bereinigt', () => {
    const { p, a, b } = setup();
    const [picture, sound] = nest(p, b, a);
    Object.assign(p.clips[picture.id], { speed: -3, reverse: 1, sound: 0, gain: undefined });
    Object.assign(p.clips[sound.id], { speed: 'schnell', role: 'music' });
    const back = parseProject(file(p));
    expect(back.clips[picture.id]).toMatchObject({ reverse: false });
    expect((back.clips[picture.id] as SequenceClip).speed).toBeGreaterThan(0);
    expect('sound' in back.clips[picture.id]).toBe(false);
    expect(back.clips[sound.id]).toMatchObject({ speed: 1, sound: true, role: 'music' });
  });
});

describe('Tabs', () => {
  it('Löschen nimmt die Clips in allen anderen Sequenzen mit, in einem Schritt', () => {
    const { p: p0, a, b, c } = setup();
    nest(p0, c, a);
    nest(p0, c, a, 2000);
    nest(p0, c, b);
    nest(p0, b, a, 5000);
    expect(nestedUses(p0, c).map((u) => [u.sequence.name, u.clips])).toEqual([['A', 2], ['B', 1]]); // Bild und Ton = ein Clip
    let removed: number | null = -1;
    const p1 = produce(p0, (d) => void (removed = deleteSequence(d, c)));
    expect(removed).toBe(6);
    expect(sequencesOf(p1).map((s) => s.name)).toEqual(['A', 'B']);
    expect(nested(p1, a).map((x) => x.sequenceId)).toEqual([b, b]);
    expect(nested(p1, b)).toEqual([]);
    expect(Object.values(clipsIn(p1, b)!)).toHaveLength(1); // der Titel ist noch da
    expect(nestedUses(p0, c)).toHaveLength(2); // Undo führt genau hierhin zurück
  });
  it('auch die offene lässt sich löschen; die letzte bleibt', () => {
    const { p, a, b } = setup(2);
    nest(p, b, a);
    activate(p, b);
    expect(deleteSequence(p, b)).toBe(2);
    expect(activeSequence(p).id).toBe(a);
    expect(nested(p)).toEqual([]);
    expect(deleteSequence(p, a)).toBeNull();
    expect(sequencesOf(p)).toHaveLength(1);
    expect(deleteSequence(p, 'fehlt')).toBeNull();
  });
  it('Umbenennen zieht die Clips mit, ausser sie tragen einen eigenen Namen', () => {
    const { p, a, b, c } = setup();
    const [picture, sound] = nest(p, b, a);
    p.clips[sound.id].name = 'Atmo';
    nest(p, b, c);
    activate(p, a);
    renameSequence(p, b, '  Vorspann ');
    expect([p.clips[picture.id].name, p.clips[sound.id].name]).toEqual(['Vorspann', 'Atmo']);
    expect(nested(p, c).map((x) => x.name)).toEqual(['Vorspann', 'Vorspann']);
    renameSequence(p, b, ' ');
    expect(p.clips[picture.id].name).toBe('Vorspann');
  });
  it('Schliessen ändert am Clip nichts', () => {
    const { p, a, b } = setup();
    nest(p, b, a);
    closeSequence(p, b);
    expect(sequencesOf(p).find((s) => s.id === b)!.closed).toBe(true);
    expect(nested(p)).toHaveLength(2);
    expect(viewOf(p, b)).not.toBeNull();
    expect(projectDuration(viewOf(p, b)!)).toBe(600);
  });
  it('eine Kopie der äusseren zeigt dieselbe innere', () => {
    const { p, a, b } = setup();
    const [picture] = nest(p, b, a);
    duplicateSequence(p, a);
    const copy = nested(p);
    expect(copy.map((c) => c.sequenceId)).toEqual([b, b]);
    expect(copy.map((c) => c.id)).not.toContain(picture.id);
    expect(copy[0].link).toBe(copy[1].link);
    expect(copy[0].link).not.toBe(picture.link);
    expect(nestedUses(p, b)).toHaveLength(2);
  });
  it('ein gelöschtes Medium macht die innere kürzer, der Clip bleibt', () => {
    const { p, a, b } = setup();
    p.assets = { x: { id: 'x', name: 'x.mp4', kind: 'video', size: 1, lastModified: 0, duration: 60 } };
    activate(p, b);
    insertClip(p, { ...title(structuredClone(p), 0, 10), id: 'm', kind: 'video', assetId: 'x', start: 700, duration: 300, trackId: track(p, 'video') } as unknown as Clip, 700);
    const [picture] = nest(p, b, a);
    expect(picture.duration).toBe(1000);
    removeAsset(p, 'x');
    expect(sequenceFrames(p, b)).toBe(600);
    expect(p.clips[picture.id].duration).toBe(1000);
  });
});

describe('Schneiden wie an einem Medium', () => {
  it('Trimmen geht höchstens bis zum Ende der Sequenz', () => {
    const { p, a, b } = setup();
    const [picture] = nest(p, b, a, 100);
    expect(trimClip(p, picture.id, { start: 150, end: undefined })).toBe(true);
    expect(p.clips[picture.id]).toMatchObject({ start: 150, srcIn: 50, duration: 550 });
    trimClip(p, picture.id, { end: 400 });
    trimClip(p, picture.id, { end: 9999 });
    expect(clipEnd(p.clips[picture.id])).toBe(700);
    trimClip(p, picture.id, { start: 0 });
    expect(p.clips[picture.id]).toMatchObject({ start: 100, srcIn: 0 });
    // Wird die innere länger, ist mehr Material da
    activate(p, b);
    title(p, 700, 100);
    activate(p, a);
    trimClip(p, picture.id, { end: 9999 });
    expect(clipEnd(p.clips[picture.id])).toBe(900);
  });
  it('Teilen, Tempo, Rückwärts und Slip rechnen mit der Quellzeit', () => {
    const { p, a, b } = setup();
    const [picture, sound] = nest(p, b, a);
    const right = p.clips[splitClip(p, picture.id, 200)!];
    expect(right).toMatchObject({ kind: 'sequence', sequenceId: b, start: 200, srcIn: 200, duration: 400 });
    delete p.clips[right.id];
    trimClip(p, sound.id, { end: 200 });
    expect(setSpeed(p, [picture.id, sound.id], 2, { reverse: true })).toMatchObject({ changed: 2, blocked: null });
    for (const c of nested(p)) expect(c).toMatchObject({ start: 0, duration: 100, srcIn: 0, speed: 2, reverse: true });
    const before = nested(p).map((c) => c.srcIn);
    slipClips(p, [picture.id, sound.id], 10);
    expect(nested(p).map((c, i) => Math.abs(c.srcIn - before[i]))).toEqual([20, 20]);
    expect(nestProblemOf(p, nested(p))).toBeNull();
  });
  it('Verschieben und Kopieren in derselben Sequenz bleibt frei, auch an der Tiefengrenze', () => {
    const { p, ids } = setup(5);
    for (let i = 3; i >= 0; i--) nest(p, ids[i + 1], ids[i]);
    activate(p, ids[0]);
    const [picture, sound] = nested(p);
    expect(moveClipsTo(p, [{ id: picture.id, start: 3000, trackId: picture.trackId }, { id: sound.id, start: 3000, trackId: sound.trackId }], { mode: 'overwrite' })).toBe(true);
    expect(nested(p).map((c) => c.start)).toEqual([3000, 3000]);
    expect(placeCopies(p, nested(p).map((clip) => ({ clip, start: 8000, trackId: clip.trackId })), { mode: 'overwrite' })).toHaveLength(2);
    trimEdges(p, [{ id: picture.id, side: 'r' }], -20);
    expect(p.clips[picture.id].duration).toBe(sound.duration - 20);
  });
});
