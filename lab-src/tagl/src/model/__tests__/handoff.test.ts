/** Erneute Übergabe aus Tun: denselben O-Ton wiederfinden und ersetzen, ohne die Arbeit in Tagl zu verlieren */
import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import { captionsForClip } from '../transcript';
import { createProject } from '../defaults';
import { cleanHandoff, handoffProblem, moveBetween, placeHandoff, type HandoffMark, type Part, type Placement } from '../handoff';
import { linkMarker, updateMarker } from '../markers';
import * as ops from '../ops';
import { setSpeed } from '../sequence';
import { parseProject, serializeProject } from '../serialize';
import { activate, activeSequence, addSequence, closeSequence, clipsIn, duplicateSequence, sequencesOf } from '../tabs';
import type { Asset, CaptionClip, MediaClip, Project } from '../types';

const FPS = 25;
let n = 0;
/** Tun: Aufnahme «r» mit einem Wort je Sekunde, daraus die Stücke [von, bis). `say` korrigiert Wörter, `marks` = [Kennung, Sekunde der Aufnahme, Name] */
function oton(cuts: [number, number][], o: { id?: string; at?: number; name?: string; say?: Record<number, string>; marks?: [string, number, string][]; text?: boolean; parts?: boolean } = {}): Asset {
  const parts: Part[] = [];
  let at = 0;
  for (const [a, b] of cuts) { parts.push(['r', a, b - a, at]); at += b - a; }
  const words = parts.flatMap(([, a, d, s]) => Array.from({ length: Math.round(d) }, (_, i) => ({ a: s + i + 0.1, b: s + i + 0.8, t: o.say?.[a + i] ?? `pled${a + i}` })));
  const marks = (o.marks ?? []).flatMap(([id, t, name]): HandoffMark[] => { const p = parts.find(([, a, d]) => t >= a && t < a + d); return p ? [{ id, t: p[3] + t - p[1], name }] : []; });
  return {
    id: `asset${++n}`, name: `${o.name ?? 'Interview'}.wav`, kind: 'audio', size: 1, lastModified: 0, duration: at, kept: true,
    ...(o.text === false ? {} : { transcript: { lang: 'rm', words } }),
    handoff: { id: o.id ?? 'x', at: o.at ?? n, ...(o.parts === false ? {} : { parts }), ...(marks.length ? { marks } : {}) },
  };
}
const world = () => createProject({ fps: FPS });
const sound = (p: Project) => Object.values(p.clips).filter((c): c is MediaClip => c.kind === 'audio').sort((a, b) => a.start - b.start);
const caps = (p: Project) => Object.values(p.clips).filter((c): c is CaptionClip => c.kind === 'caption').sort((a, b) => a.start - b.start);
const text = (p: Project) => caps(p).map((c) => c.caption.text.replace(/\n/g, ' ')).join(' ');
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => `pled${a + i}`).join(' ');
const marks = (p: Project) => (p.markers ?? []).map((m) => [m.frame, m.name]);
const noOverlap = (p: Project) => p.tracks.every((t) => ops.clipsOnTrack(p, t.id).every((c, i, l) => c.duration >= 1 && (!i || ops.clipEnd(l[i - 1]) <= c.start)));
/** Wie im Store: als Immer-Entwurf */
function put(p: Project, a: Asset, at = 0): [Project, Placement] {
  let r!: Placement;
  const next = produce(p, (d) => { r = placeHandoff(d, a, at); });
  expect(noOverlap(next)).toBe(true);
  return [next, r];
}
const edit = (p: Project, f: (d: Project) => void) => produce(p, f);

describe('Übergabe prüfen', () => {
  const ok = { v: 1, from: 'tun', at: 1000, clips: [{ id: 'x' }] };
  it('nennt jeden Fehler beim Namen', () => {
    expect(handoffProblem(ok, 1000 + 12 * 3_600_000)).toBeNull();
    expect(handoffProblem(ok, 1001 + 12 * 3_600_000)).toBe('expired');
    expect(handoffProblem(undefined, 0)).toBe('empty');
    expect(handoffProblem({ ...ok, v: 2 }, 1000)).toBe('newer');
    for (const bad of [{ ...ok, v: 0 }, { ...ok, clips: [] }, { ...ok, clips: 'x' }, { ...ok, clips: [null] }, { ...ok, at: 'gestern' }, 7]) expect(handoffProblem(bad, 1000)).toBe('broken');
  });
  it('lässt nur gültige Angaben zur Herkunft durch', () => {
    for (const bad of [undefined, null, 7, 'x', {}, { id: 5 }, { id: '' }]) expect(cleanHandoff(bad)).toBeUndefined();
    expect(cleanHandoff({ id: 'x'.repeat(99), at: 'x', parts: [['r', 0, 5, 0], ['r', 0, 0, 0], ['r', NaN, 1, 1], 'x', null], marks: [{ t: 1, name: 'A' }, { t: 'x' }, null, { id: 'm', t: 2 }], weg: 1 }))
      .toEqual({ id: 'x'.repeat(80), at: 0, parts: [['r', 0, 5, 0]], marks: [{ id: '0', t: 1, name: 'A' }, { id: 'm', t: 2, name: '' }] });
  });
});

describe('Alte Zeit in neue umrechnen', () => {
  it('bleibt beim selben Material; fehlt es, gilt das nächste dahinter oder das letzte davor', () => {
    const m = moveBetween([['r', 10, 10, 0]], [['r', 10, 3, 0], ['r', 15, 5, 3]]);   // 13–15 herausgeschnitten
    expect([m(1, -1), m(3, 1), m(3, -1), m(4, -1), m(4, 1), m(6, -1), m(10, 1)]).toEqual([1, 3, 3, 3, 3, 4, 8]);
    expect(m(10, -1)).toBeNull();
    expect(m(0, 1)).toBeNull();
  });
  it('ohne Angaben oder ohne gemeinsames Material gilt die gleiche Zeit', () => {
    for (const m of [moveBetween(undefined, [['r', 0, 5, 0]]), moveBetween([['r', 0, 5, 0]], undefined), moveBetween([['r', 0, 5, 0]], [['s', 0, 5, 0]])]) expect([m(2, -1), m(9, 1)]).toEqual([2, 9]);
  });
});

describe('Ersetzen', () => {
  it('tauscht Ton, Text und Marken im selben Clip, ohne Duplikat; Lage und Einstellungen bleiben', () => {
    let [p] = put(world(), oton([[0, 20]], { marks: [['a', 4, 'Fahrplan'], ['b', 12, 'Preis']] }), 100);
    const before = sound(p)[0];
    p = edit(p, (d) => { Object.assign(d.clips[before.id], { gain: 0.5, fadeIn: 5, role: 'sfx' }); });
    const next = oton([[0, 8], [10, 20]], { say: { 11: 'nov' }, marks: [['a', 4, 'Fahrplan'], ['b', 12, 'Preis']] });
    const [q, r] = put(p, next, 700);
    expect(r).toMatchObject({ how: 'replaced', clip: before.id, id: 'x', own: 0 });
    expect(r).not.toHaveProperty('short');
    expect(sound(q)).toHaveLength(1);
    expect(sound(q)[0]).toMatchObject({ id: before.id, assetId: next.id, start: 100, duration: 18 * FPS, srcIn: 0, gain: 0.5, fadeIn: 5, role: 'sfx', trackId: before.trackId, group: before.group });
    expect(Object.keys(q.assets)).toEqual([next.id]);
    expect(text(q)).toBe(`${range(0, 8)} pled10 nov ${range(12, 20)}`);
    expect(caps(q).every((c) => c.group === before.group && c.caption.src === next.id)).toBe(true);
    expect(new Set(caps(q).map((c) => c.trackId)).size).toBe(1);
    expect(marks(q)).toEqual([[200, 'Fahrplan'], [350, 'Preis']]);
    expect(r.captions.sort()).toEqual(caps(q).map((c) => c.id).sort());
  });
  it('wächst bis zum nächsten Clip der Spur und meldet es; der verschiebt sich nicht', () => {
    let [p] = put(world(), oton([[0, 10]]));
    [p] = put(p, oton([[50, 60]], { id: 'y' }), 12 * FPS);
    const [q, r] = put(p, oton([[0, 20]]), 0);
    expect(r).toMatchObject({ how: 'replaced', short: true });
    expect(sound(q).map((c) => [c.start, c.duration])).toEqual([[0, 300], [300, 250]]);
    expect(text(q)).toBe(`${range(0, 12)} ${range(50, 60)}`);
    // Platz genug: der ganze neue O-Ton, und danach wieder kürzer: es bleibt eine Lücke
    const [w] = put(put(world(), oton([[0, 10]]))[0], oton([[0, 20]]));
    expect(sound(w)[0].duration).toBe(500);
    expect(sound(put(w, oton([[0, 7]]))[0])[0]).toMatchObject({ start: 0, duration: 175 });
  });
  it('gekürzte Ränder bleiben beim selben Wort, auch wenn davor oder darin geschnitten wurde', () => {
    let [p] = put(world(), oton([[0, 20]]));
    const id = sound(p)[0].id;
    p = edit(p, (d) => { ops.trimClip(d, id, { start: 5 * FPS }); ops.trimClip(d, id, { end: 15 * FPS }); });
    // «pled2» und «pled3» fehlen jetzt: Der Ausschnitt beginnt trotzdem bei «pled5» und endet mit «pled14»
    const [q] = put(p, oton([[0, 2], [4, 20]]));
    expect(sound(q)[0]).toMatchObject({ start: 125, duration: 250, srcIn: 3 * FPS });
    expect(text(q)).toBe(range(5, 15));
    // «pled8» fehlt auch noch: eine Sekunde kürzer
    const [w] = put(p, oton([[0, 2], [4, 8], [9, 20]]));
    expect(sound(w)[0]).toMatchObject({ start: 125, duration: 225, srcIn: 3 * FPS });
    // das Wort am Rand selbst fehlt: weiter mit dem nächsten
    const [z] = put(p, oton([[0, 4], [7, 13], [18, 20]]));
    expect(text(z)).toBe(range(7, 13));
    expect(sound(z)[0]).toMatchObject({ start: 125, duration: 150 });
    // ohne Angaben zu den Stücken gilt die gleiche Zeit
    expect(sound(put(p, oton([[0, 2], [4, 20]], { parts: false }))[0])[0]).toMatchObject({ start: 125, duration: 250, srcIn: 125 });
  });
  it('zeigt den ganzen O-Ton, wenn vom Ausschnitt nichts übrig ist', () => {
    let [p] = put(world(), oton([[0, 20]]));
    p = edit(p, (d) => { ops.trimClip(d, sound(d)[0].id, { end: 3 * FPS }); ops.trimClip(d, sound(d)[0].id, { start: 1 * FPS }); });
    const [q] = put(p, oton([[5, 20]]));
    expect(sound(q)[0]).toMatchObject({ start: 25, duration: 375, srcIn: 0 });
  });
  it('hält Tempo und Richtung; rückwärts liegt der Anfang des O-Tons rechts', () => {
    let [p] = put(world(), oton([[0, 20]]));
    const id = sound(p)[0].id;
    p = edit(p, (d) => void setSpeed(d, [id], 2));
    expect(sound(put(p, oton([[0, 16]]))[0])[0]).toMatchObject({ start: 0, duration: 200, speed: 2, srcIn: 0 });
    let b = edit(p, (d) => void setSpeed(d, [id], 1, { reverse: true }));
    b = edit(b, (d) => void ops.trimClip(d, id, { start: 5 * FPS }));   // nimmt hinten 5 s weg
    const c = sound(b)[0];
    expect([c.srcIn, c.duration, c.reverse]).toEqual([0, 125, true].map((v, i) => (i === 1 ? c.duration : v)));
    const [q] = put(b, oton([[2, 20]]));
    expect(sound(q)[0]).toMatchObject({ start: 125, srcIn: 0, reverse: true, duration: c.duration - 2 * FPS });
    // Der nächste Clip begrenzt das rechte Ende, also den Anfang des O-Tons
    const [w, r] = put(put(b, oton([[50, 60]], { id: 'y' }), ops.clipEnd(c))[0], oton([[-4, 20]]));
    expect(r.short).toBe(true);
    expect(sound(w)[0]).toMatchObject({ start: 125, duration: c.duration, srcIn: 4 * FPS });
  });
  it('Pegelpunkte bleiben beim selben Wort', () => {
    let [p] = put(world(), oton([[0, 20]]));
    p = edit(p, (d) => { sound(d)[0].keyframes.gain = [[50, 1], [175, 0.2], [250, 1]].map(([t, v]) => ({ t, v, ease: 'linear' })); });
    const [q] = put(p, oton([[0, 4], [6, 20]]));
    expect(sound(q)[0].keyframes.gain!.map((k) => [k.t, k.v])).toEqual([[50, 1], [125, 0.2], [200, 1]]);
  });
  it('übernimmt den neuen Namen, ausser der Clip trägt einen eigenen', () => {
    const [p] = put(world(), oton([[0, 5]]));
    expect(sound(put(p, oton([[0, 5]], { name: 'Caprez' }))[0])[0].name).toBe('Caprez');
    const own = edit(p, (d) => { sound(d)[0].name = 'Schluss'; });
    expect(sound(put(own, oton([[0, 5]], { name: 'Caprez' }))[0])[0].name).toBe('Schluss');
  });
});

describe('Neu statt ersetzt', () => {
  it('beim ersten Mal ohne Grund, gelöscht mit Grund; die alte Fassung geht mit', () => {
    const [p, first] = put(world(), oton([[0, 5]], { marks: [['a', 1, 'A'], ['b', 2, 'B']] }), 40);
    expect(first.how).toBe('new');
    expect(first).not.toHaveProperty('why');
    const gone = edit(p, (d) => { updateMarker(d, d.markers![1].id, { note: 'fragen' }); ops.deleteClips(d, Object.keys(d.clips)); });
    const next = oton([[0, 5]], { marks: [['a', 1, 'A']] });
    const [q, r] = put(gone, next, 500);
    expect(r).toMatchObject({ how: 'new', why: 'deleted' });
    expect(sound(q).map((c) => c.start)).toEqual([500]);
    expect(Object.keys(q.assets)).toEqual([next.id]);
    expect(marks(q)).toEqual([[90, 'B'], [525, 'A']]);   // die mit der Notiz bleibt, als eigene
    expect(q.markers![0]).not.toHaveProperty('src');
  });
  it('geteilt oder kopiert: neu am Playhead. Danach zählt die jüngste Fassung', () => {
    let [p] = put(world(), oton([[0, 10]]));
    p = edit(p, (d) => void ops.splitClip(d, sound(d)[0].id, 100));
    const [q, r] = put(p, oton([[0, 9]]), 1000);
    expect(r).toMatchObject({ how: 'new', why: 'many', older: ['Sequenz 1'] });
    expect(sound(q).map((c) => c.start)).toEqual([0, 100, 1000]);
    const [w, s] = put(q, oton([[0, 8]]), 0);
    expect(s).toMatchObject({ how: 'replaced', older: ['Sequenz 1'] });
    expect(sound(w).map((c) => [c.start, c.duration])).toEqual([[0, 100], [100, 150], [1000, 200]]);
    expect(Object.keys(w.assets)).toHaveLength(2);
  });
  it('gesperrte Spur: bleibt unberührt', () => {
    let [p] = put(world(), oton([[0, 10]]));
    p = edit(p, (d) => { d.tracks.find((t) => t.id === sound(d)[0].trackId)!.locked = true; });
    const [q, r] = put(p, oton([[0, 9]]), 0);
    expect(r).toMatchObject({ how: 'new', why: 'locked' });
    expect(sound(q).map((c) => c.duration).sort()).toEqual([225, 250]);
  });
  it('andere Kennung oder gar keine: nie ein Ersatz', () => {
    const [p] = put(world(), oton([[0, 5]]));
    expect(put(p, oton([[0, 5]], { id: 'y' }), 500)[1].how).toBe('new');
    const plain = oton([[0, 5]]);
    delete plain.handoff;
    expect(put(put(world(), plain)[0], { ...plain, id: 'q' }, 500)[1]).toMatchObject({ how: 'new', id: '' });
  });
});

describe('Mehrere Sequenzen', () => {
  it('liegt er nur in einer anderen, wird er dort ersetzt; offen bleibt, was offen war, zu bleibt zu', () => {
    let [p] = put(world(), oton([[0, 10]], { marks: [['a', 5, 'A']] }));
    const first = activeSequence(p).id || 'x';
    p = edit(p, (d) => { addSequence(d, 'Social'); closeSequence(d, sequencesOf(d)[0].id); });
    const [q, r] = put(p, oton([[2, 10]], { marks: [['a', 5, 'A']] }), 30);
    expect(first).toBeTruthy();
    expect(r).toMatchObject({ how: 'replaced', sequence: 'Sequenz 1' });
    expect(activeSequence(q).name).toBe('Social');
    expect(Object.keys(q.clips)).toEqual([]);
    const other = sequencesOf(q)[0];
    expect(other.closed).toBe(true);
    expect(Object.values(other.content!.clips).find((c) => c.kind === 'audio')).toMatchObject({ start: 0, duration: 200 });
    expect(other.content!.markers!.map((m) => m.frame)).toEqual([75]);
    expect(Object.keys(q.assets)).toHaveLength(1);
  });
  it('in der offenen zuerst; die Kopie behält die bisherige Fassung und wird genannt', () => {
    let [p] = put(world(), oton([[0, 10]]));
    p = edit(p, (d) => void duplicateSequence(d, sequencesOf(d)[0].id));
    const [q, r] = put(p, oton([[0, 9]]), 30);
    expect(r).toMatchObject({ how: 'replaced', older: ['Sequenz 1'] });
    expect(r).not.toHaveProperty('sequence');
    expect(sound(q)[0].duration).toBe(225);
    // in der anderen nochmals übergeben: auch dort ersetzt, die alte Fassung ist weg
    const back = edit(q, (d) => activate(d, sequencesOf(d)[0].id));
    const [w, s] = put(back, oton([[0, 8]]), 30);
    expect(s).toMatchObject({ how: 'replaced', older: ['Sequenz 1 Kopie'] });
    expect(sound(w)[0].duration).toBe(200);
    expect(Object.keys(w.assets)).toHaveLength(2);
    // in zwei anderen Sequenzen: nicht eindeutig
    expect(put(edit(w, (d) => void addSequence(d, 'Leer')), oton([[0, 7]]), 0)[1]).toMatchObject({ how: 'new', why: 'many', older: ['Sequenz 1', 'Sequenz 1 Kopie'] });
  });
});

describe('Untertitel', () => {
  const start = () => put(world(), oton([[0, 20]]))[0];
  it('geänderte bleiben und rücken mit, der übrige Text kommt neu', () => {
    let p = start();
    const [, second, third] = caps(p);
    p = edit(p, (d) => { (d.clips[third.id] as CaptionClip).caption.text = 'von Hand übersetzt'; });
    // vor dem dritten fällt eine Sekunde weg, im vierten wird ein Wort korrigiert
    const [q, r] = put(p, oton([[0, 1], [2, 20]], { say: { 19: 'nov' } }));
    const kept = q.clips[third.id] as CaptionClip;
    expect(r.own).toBe(1);
    expect(kept).toMatchObject({ start: third.start - FPS, duration: third.duration, caption: { text: 'von Hand übersetzt', src: sound(q)[0].assetId } });
    expect(text(q)).toContain('nov');
    // jedes Wort steht genau einmal da, ausser denen des übersetzten Untertitels
    const words = text(q).split(' ').filter((w) => /^pled|^nov/.test(w));
    const gone = third.caption.text.split(/\s/);
    expect(words).toEqual(['pled0', ...range(2, 19).split(' '), 'nov'].filter((w) => !gone.includes(w)));
    expect(second.start).toBeLessThan(third.start);
  });
  it('unveränderte mit gleichem Wortlaut rücken nur mit: eigene Zeiten und eigener Stil überleben', () => {
    let p = start();
    const [first, , , fourth] = caps(p);
    p = edit(p, (d) => {
      ops.trimClip(d, first.id, { end: ops.clipEnd(first) - 10 });
      (d.clips[fourth.id] as CaptionClip).caption.style = { position: 'top' };
    });
    const [q] = put(p, oton([[0, 20]]));
    expect(caps(q).map((c) => [c.id, c.start, c.duration])).toEqual(caps(p).map((c) => [c.id, c.start, c.duration]));
    // Ändert sich sein Text, trägt der neue Untertitel an derselben Stelle den Stil weiter
    const word = fourth.caption.text.split(/\s/)[0];
    const [w] = put(p, oton([[0, 20]], { say: { [word.slice(4)]: 'curregì' } }));
    const styled = caps(w).filter((c) => c.caption.style);
    expect(styled).toHaveLength(1);
    expect(styled[0].caption.text).toContain('curregì');
    expect(styled[0].id).not.toBe(fourth.id);
  });
  it('gelöschte bleiben weg, einzeln und alle; neues Material bekommt Text', () => {
    const p = start();
    const second = caps(p)[1];
    const one = edit(p, (d) => { delete d.clips[second.id]; });
    const [q] = put(one, oton([[0, 25]]));
    expect(text(q).split(' ')).toEqual(range(0, 25).split(' ').filter((w) => !second.caption.text.split(/\s/).includes(w)));
    const none = edit(p, (d) => { for (const c of caps(d)) delete d.clips[c.id]; });
    expect(caps(put(none, oton([[0, 25]]))[0])).toEqual([]);
    // Beim ersten Mal war noch kein Text da: jetzt schon
    expect(text(put(put(world(), oton([[0, 5]], { text: false }))[0], oton([[0, 5]]))[0])).toBe(range(0, 5));
  });
  it('verschwindet das Material eines geänderten Untertitels, geht er mit; auf gesperrter Spur bleibt alles stehen', () => {
    let p = start();
    const second = caps(p)[1];
    p = edit(p, (d) => { (d.clips[second.id] as CaptionClip).caption.text = 'von Hand'; });
    const a = Math.floor(second.start / FPS), b = Math.ceil(ops.clipEnd(second) / FPS);
    expect(put(p, oton([[0, a], [b, 20]]))[1].own).toBe(0);
    const locked = edit(p, (d) => { d.tracks.find((t) => t.kind === 'caption')!.locked = true; });
    const [q, r] = put(locked, oton([[0, 19]]));
    expect(r.own).toBe(0);
    expect(caps(q).map((c) => [c.id, c.start, c.caption.text])).toEqual(caps(p).map((c) => [c.id, c.start, c.caption.text]));
  });
  it('löst der Nutzer die Gruppe auf, bleibt sie aufgelöst; ohne neuen Text bleiben die alten', () => {
    const p = edit(start(), (d) => { for (const c of Object.values(d.clips)) delete c.group; });
    const [q] = put(p, oton([[0, 20]], { say: { 3: 'nov' } }));
    expect(Object.values(q.clips).some((c) => c.group)).toBe(false);
    expect(text(q)).toContain('nov');
    expect(text(put(start(), oton([[0, 20]], { text: false }))[0])).toBe(range(0, 20));
  });
});

describe('Marken', () => {
  it('eigener Name, Farbe und Notiz bleiben, gelöschte bleiben weg, neue kommen dazu', () => {
    let [p] = put(world(), oton([[0, 20]], { marks: [['a', 2, 'A'], ['b', 6, 'B'], ['c', 9, 'C'], ['d', 12, 'D'], ['e', 14, 'E']] }), 0);
    const by = (name: string) => p.markers!.find((m) => m.name === name)!.id;
    const [b, c, d0, e] = ['B', 'C', 'D', 'E'].map(by);
    p = edit(p, (d) => {
      updateMarker(d, b, { color: 'red', note: 'prüfen' });
      updateMarker(d, c, { name: 'Zitat' });
      d.markers = d.markers!.filter((m) => m.id !== d0);
      linkMarker(d, 7, 'eigene', undefined);
      updateMarker(d, e, { note: 'nur hier' });
    });
    // in Tun: eine Sekunde am Anfang weg, «a» umbenannt, «e» gelöscht, «f» neu
    const [q] = put(p, oton([[1, 20]], { marks: [['a', 2, 'Anfang'], ['b', 6, 'B neu'], ['c', 9, 'C'], ['d', 12, 'D'], ['f', 19, 'F']] }));
    expect(q.markers!.map(({ frame, name, color, note }) => [frame, name, color, note])).toEqual([
      [7, 'eigene', undefined, undefined], [25, 'Anfang', undefined, undefined], [125, 'B neu', 'red', 'prüfen'], [200, 'Zitat', undefined, undefined], [350, 'E', undefined, 'nur hier'], [450, 'F', undefined, undefined],
    ]);
    expect(q.markers!.map((m) => !!m.src)).toEqual([false, true, true, true, false, true]);
  });
  it('nur, was im Ausschnitt zu sehen ist; wird er wieder länger, sind auch sie wieder da', () => {
    const all = { marks: [['a', 2, 'A'], ['b', 10, 'B'], ['c', 3, 'C']] as [string, number, string][] };
    let [p] = put(world(), oton([[0, 20]], { marks: all.marks.slice(0, 2) }));
    p = edit(p, (d) => void ops.trimClip(d, sound(d)[0].id, { start: 5 * FPS }));
    const [q] = put(p, oton([[0, 20]], all));
    expect(marks(q)).toEqual([[250, 'B']]);
    const long = edit(q, (d) => void ops.trimClip(d, sound(d)[0].id, { start: 0 }));
    expect(marks(put(long, oton([[0, 20]], all))[0])).toEqual([[50, 'A'], [75, 'C'], [250, 'B']]);
  });
});

describe('Speichern', () => {
  it('Herkunft und Bezug der Marken überleben Speichern und Laden, danach wird weiter ersetzt', () => {
    const [p] = put(world(), oton([[0, 20]], { marks: [['a', 2, 'A']] }));
    const q = parseProject(serializeProject(p));
    expect(q.assets).toEqual(p.assets);
    expect(q.markers).toEqual(p.markers);
    expect(put(q, oton([[1, 20]]), 900)[1].how).toBe('replaced');
  });
  it('Unbrauchbares fällt beim Laden weg, ältere Projekte bleiben ohne neue Felder', () => {
    const [p] = put(world(), oton([[0, 5]], { marks: [['a', 2, 'A']] }));
    const broken = JSON.parse(serializeProject(p));
    const asset = Object.values(broken.project.assets)[0] as Record<string, unknown>;
    asset.handoff = { id: 4 };
    broken.project.markers[0].src = ['weg', 'a'];
    const q = parseProject(JSON.stringify(broken));
    expect(Object.values(q.assets)[0]).not.toHaveProperty('handoff');
    expect(q.markers![0]).not.toHaveProperty('src');
  });
});

it('Zufall: 400 Folgen aus Schnitt in Tun und Arbeit in Tagl', () => {
  let seed = 11;
  const rnd = (k: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % k;
  for (let run = 0; run < 400; run++) {
    /** 1 bis 4 aufsteigende Stücke, ganze Sekunden */
    const cuts = (): [number, number][] => { const at = [...new Set(Array.from({ length: 2 + 2 * rnd(4) }, () => rnd(40)))].sort((a, b) => a - b); return at.length < 2 ? [[0, 20]] : at.flatMap((a, i): [number, number][] => (i % 2 === 0 && at[i + 1] ? [[a, at[i + 1]]] : [])); };
    let [p] = put(world(), oton([[0, 40]]), rnd(300));
    if (rnd(2)) [p] = put(p, oton([[90, 100]], { id: 'y' }), 1200 + rnd(300));
    const id = sound(p).find((c) => p.assets[c.assetId].handoff!.id === 'x')!.id;
    p = edit(p, (d) => {
      const c = d.clips[id];
      if (rnd(2)) ops.trimClip(d, id, { start: c.start + rnd(500) });
      if (rnd(2)) ops.trimClip(d, id, { end: ops.clipEnd(c) - rnd(400) });
      const l = caps(d);
      if (rnd(2) && l.length) l[rnd(l.length)].caption.text = 'eigener Text';
      if (rnd(3) === 0 && l.length) delete d.clips[l[rnd(l.length)].id];
    });
    /** Wörter der Aufnahme, die der Clip gerade zeigt, und die in unveränderten Untertiteln */
    const said = (x: Project) => { const c = x.clips[id] as MediaClip; return captionsForClip(c, x.assets[c.assetId].transcript!, FPS).flatMap((u) => u.text.split(/\s/)); };
    const shown = (x: Project) => caps(x).filter((c) => c.start < ops.clipEnd(x.clips[id]) && ops.clipEnd(c) > x.clips[id].start).flatMap((c) => c.caption.text.split(/\s/)).filter((w) => /^pled/.test(w));
    for (let k = 0; k < 3; k++) {
      const was = sound(p).find((c) => c.id === id)!;
      // Tun gibt nur dann dieselbe Kennung, wenn sich die Fassungen Material teilen
      const parts = p.assets[was.assetId].handoff!.parts!;
      let next = cuts();
      while (!next.some(([x, y]) => parts.some(([, from, d]) => x < from + d && y > from))) next = cuts();
      const [q, r] = put(p, oton(next), 0);
      const c = q.clips[id] as MediaClip, a = q.assets[c.assetId];
      expect(r).toMatchObject({ how: 'replaced', clip: id });
      expect(c.start).toBe(was.start);
      expect(c.srcIn).toBeGreaterThanOrEqual(0);
      expect((c.srcIn + c.duration) / FPS).toBeLessThanOrEqual(a.duration! + 1 / FPS);
      const now = said(q), text0 = shown(p), text1 = shown(q), had = said(p);
      expect(new Set(text1).size).toBe(text1.length);
      for (const w of text1) {
        expect(now).toContain(w);                                         // nichts, was nicht zu hören ist
        if (had.includes(w)) expect(text0).toContain(w);                  // was ohne Untertitel war, bleibt ohne
      }
      if (!caps(p).some((x) => x.caption.text === 'eigener Text')) for (const w of now) if (!had.includes(w) || text0.includes(w)) {
        if (caps(p).length) expect(text1).toContain(w);                   // und nichts geht verloren
      }
      expect(clipsIn(q, activeSequence(q).id)).toBe(q.clips);
      p = q;
    }
  }
});
