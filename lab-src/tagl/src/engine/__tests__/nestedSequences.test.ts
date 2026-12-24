/** Verschachtelte Sequenzen im Bild: Auswertung, Bildschlüssel, benötigte Videos, Durchgänge in WebGL und Canvas 2D */
import { produce } from 'immer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mixId } from '../../model/clipKinds';
import { sourceFrame } from '../../model/clipTime';
import { createProject, makeTrack } from '../../model/defaults';
import { buildNested, sequenceFrames } from '../../model/nesting';
import { clipEnd, createAdjustmentClip, createTextClip, insertClip, projectDuration, setTransition } from '../../model/ops';
import { activate, addSequence, clipsIn, duplicateSequence, renameSequence, viewOf } from '../../model/tabs';
import { transitionLook } from '../../model/transitions';
import type { Clip, MediaClip, Project, SequenceClip, TrackGroup } from '../../model/types';
import { stateNeedsGl } from '../backend';
import { lastBackend, renderFrame } from '../compositor';
import { evaluateFrame, makeEvaluator, type FrameState } from '../evaluate';
import { frameIsCacheable, frameKey } from '../frameKey';
import { STALE_FRAMES, type GlGroup, type GlLayer } from '../gl/glCompositor';
import { clipsOnPath, isInner, motionOf, videosOf } from '../videoUses';
import { fakeCanvas, fakeGl } from './fakeGl';
import { NO_MEDIA, PICTURE, composed, expected, layer, nest, paper, setup } from './pictureLog';

afterEach(() => vi.unstubAllGlobals());

const V = (p: Project) => p.tracks.findLast((t) => t.kind === 'video')!.id;
const A = (p: Project) => p.tracks.find((t) => t.kind === 'audio')!.id;
const media = (over: Partial<MediaClip> & { duration: number }): MediaClip => ({
  id: 'm', kind: 'video', assetId: 'v', trackId: '', name: 'v', start: 0, srcIn: 0, speed: 1, reverse: false, fadeIn: 0, fadeOut: 0, gain: 0,
  transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, keyframes: {}, ...over,
});
/**
 * Hauptsequenz H und darin B (ab Bild 10): Video von 0 bis 100 mit bewegter Position, darüber von 40 bis 80 ein Titel. In B liegt ab
 * Bild 100 noch C mit einem Titel.
 */
function scene(fps = { outer: 25, inner: 25 }) {
  const p = createProject({ width: 640, height: 360, fps: fps.inner });
  p.assets = { v: { id: 'v', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: 60, width: 640, height: 360 } };
  const text = (id: string, at: number, frames: number) => {
    const c = createTextClip(p.tracks[0].id, p.fps);
    return insertClip(p, { ...c, id, duration: frames, text: { ...c.text, text: id } } as Clip, at);
  };
  const c = addSequence(p, 'C');
  text('tief', 0, 50);
  const b = addSequence(p, 'B');
  insertClip(p, media({ duration: 100, trackId: V(p), srcIn: 5, keyframes: { x: [{ t: 0, v: 0, ease: 'linear' }, { t: 99, v: 99, ease: 'linear' }] } }), 0);
  text('titel', 40, 40);
  const [cc] = buildNested(p, c, 100, V(p), null);
  insertClip(p, cc, 100);
  const h = addSequence(p, 'H');
  p.fps = fps.outer;
  const [picture, sound] = buildNested(p, b, 10, V(p), A(p));
  insertClip(p, picture, 10);
  insertClip(p, sound, 10);
  return { p, b, c, h, picture: p.clips[picture.id] as SequenceClip, sound: p.clips[sound.id] as SequenceClip, cc };
}
/** Bild einer Sequenz für sich, ohne die Wege in den Kennungen */
const strip = (s: FrameState): unknown => ({
  ...s, audio: undefined, frame: undefined,
  visual: s.visual.map((L) => ({ ...L, clipId: L.clipId.split('/').at(-1), ...(L.nested ? { nested: { ...L.nested, state: strip(L.nested.state) } } : {}) })),
});
const innerAt = (p: Project, frame: number) => evaluateFrame(p, frame).visual.find((L) => L.nested)?.nested;

describe('Auswertung', () => {
  it('zeigt an jeder Stelle genau das Bild, das die innere Sequenz für sich dort hat', () => {
    const { p, b, picture } = scene();
    const alone = evaluateFrame(viewOf(p, b)!, 0);
    expect(alone.visual).toHaveLength(1);
    for (let f = 0; f < clipEnd(picture) + 5; f++) {
      const got = innerAt(p, f);
      if (f < 10 || f >= 160) expect(got).toBeUndefined();
      else {
        expect(got).toMatchObject({ width: 640, height: 360, fps: 25 });
        expect(strip(got!.state)).toEqual(strip(evaluateFrame(viewOf(p, b)!, f - 10)));
      }
    }
  });
  it('Kennungen führen den ganzen Weg, auch zwei Stufen tief', () => {
    const { p, picture, cc } = scene();
    expect(innerAt(p, 15)!.state.visual.map((L) => L.clipId)).toEqual([`${picture.id}/m`]);
    const deep = innerAt(p, 115)!.state.visual[0];
    expect(deep.clipId).toBe(`${picture.id}/${cc.id}`);
    expect(deep.nested!.state.visual[0].clipId).toBe(`${picture.id}/${cc.id}/tief`);
  });
  it('Quellzeit, Tempo und Richtung wirken wie an einem Video mit derselben Bildrate', () => {
    for (const [srcIn, speed, reverse] of [[0, 1, false], [30, 1, false], [20, 2, false], [20, 0.5, false], [0, 1, true], [12, 2, true], [40, 0.25, true], [7, 1.37, false], [7, 1.37, true]] as const) {
      const { p, picture } = scene();
      Object.assign(p.clips[picture.id], { srcIn, speed, reverse, duration: Math.min(150, Math.floor((150 - srcIn) / speed)) });
      const seq = p.clips[picture.id] as SequenceClip;
      // dasselbe als Video: Dort bestimmt `srcSeconds`, welches Bild zu sehen ist
      const q = createProject({ fps: 25 });
      q.assets = p.assets;
      insertClip(q, media({ ...seq, kind: 'video', id: 'x', trackId: V(q) } as never), 10);
      for (let f = 10; f < clipEnd(seq); f += 3) {
        const want = Math.floor(evaluateFrame(q, f).visual[0].srcSeconds * 25 + 1e-6);
        expect(innerAt(p, f)!.state.frame, `Bild ${f} bei ${speed} ${reverse}`).toBe(want);
        expect(want).toBe(Math.floor(sourceFrame(seq, f - 10) + 1e-6));
      }
    }
  });
  it('andere Bildraten: jede innere läuft mit ihrer eigenen, gleich schnell in Sekunden', () => {
    for (const [outer, inner] of [[25, 50], [50, 25], [25, 30], [30, 25], [24, 60], [25, 29.97], [29.97, 25]]) {
      const { p, picture } = scene({ outer, inner });
      expect(picture.duration).toBe(Math.round((150 / inner) * outer));
      let last = -1;
      for (let f = 0; f < picture.duration; f++) {
        const at = innerAt(p, 10 + f)!.state.frame;
        expect(at).toBe(Math.min(Math.floor((f / outer) * inner + 1e-6)));
        expect(at).toBeGreaterThanOrEqual(last);
        last = at;
      }
      if (inner === 2 * outer) expect(last).toBe(148); // jedes zweite Bild
      expect(last).toBeLessThan(150);
      expect(last).toBeGreaterThanOrEqual(150 - Math.ceil(inner / outer) - 1);
    }
  });
  it('hinter dem Ende der inneren (sie wurde gekürzt) ist nichts zu sehen und zu hören', () => {
    const { p, b, picture } = scene();
    p.sequences = p.sequences!.map((s) => (s.id === b ? { ...s, content: { ...s.content!, clips: { m: s.content!.clips.m } } } : s));
    expect(sequenceFrames(p, b)).toBe(100);
    expect(innerAt(p, 109)!.state.visual).toHaveLength(1);
    const s = evaluateFrame(p, 115);
    expect(s.visual.map((L) => [L.clipId, L.nested!.state.visual.length])).toEqual([[picture.id, 0]]);
    expect(s.audio).toEqual([]);
  });
  it('Übergänge zu den Nachbarn: Der Partner läuft über seinen Rand hinaus und bleibt am Ende stehen', () => {
    const { p, picture } = scene();
    const first = p.clips[picture.id] as SequenceClip;
    first.duration = 60; // 10 … 70, danach läge noch Material
    const next = insertClip(p, media({ id: 'n', duration: 50, trackId: first.trackId, srcIn: 0 }), 70);
    for (const kind of ['dissolve', 'wipeLeft'] as const) {
      setTransition(p, next.id, 'in', { kind, duration: 20 });
      const s = evaluateFrame(p, 75);
      const [from, to] = s.visual;
      expect([from.clipId, to.clipId]).toEqual([picture.id, 'n']);
      expect(from.nested!.state.frame).toBe(65); // fünf Bilder über den eigenen Rand hinaus
      expect(from.hold).toBeUndefined();
      if (kind === 'wipeLeft') expect([from.run, to.run, to.transition!.kind]).toEqual([0, 0, 'wipeLeft']);
      else expect(to.transform.opacity).toBeCloseTo(0.775, 6);
      expect(evaluateFrame(p, 64).visual.map((L) => !!L.nested)).toEqual([true, false]);
    }
    // ohne Material dahinter wird das letzte Bild gehalten
    first.srcIn = 90;
    const s = evaluateFrame(p, 75);
    expect(s.visual[0]).toMatchObject({ hold: true, nested: { state: { frame: 149 } } });
    expect(frameIsCacheable(s, true)).toBe(false);
    // … auch wenn die Sequenz die kommende Seite ist und vor ihrem Anfang nichts hat
    const q = scene().p;
    const second = Object.values(q.clips).find((c): c is SequenceClip => c.kind === 'sequence' && !c.sound)!;
    second.start = 50;
    insertClip(q, media({ id: 'n', duration: 50, trackId: second.trackId }), 0);
    setTransition(q, second.id, 'in', { kind: 'dissolve', duration: 20 });
    expect(evaluateFrame(q, 42).visual[1]).toMatchObject({ hold: true, nested: { state: { frame: 0 } } });
    expect(evaluateFrame(q, 55).visual[1].nested!.state.frame).toBe(5);
  });
  it('Transform, Blenden, Mischmodus und Effekte gehören der Ebene, nicht dem Inhalt', () => {
    const { p, picture } = scene();
    Object.assign(p.clips[picture.id], { blend: 'multiply', fadeIn: 10, fx: { exposure: 1 }, transform: { x: 5, y: 6, scale: 0.5, rotation: 7, opacity: 0.8 } });
    const L = evaluateFrame(p, 15).visual[0];
    expect(L).toMatchObject({ kind: 'sequence', blend: 'multiply', transform: { x: 5, y: 6, scale: 0.5, rotation: 7, opacity: 0.4 }, fx: { exposure: 1 } });
    expect(L.nested!.state.visual[0].transform).toMatchObject({ x: 5, scale: 1, opacity: 1 });
  });
  it('Ton: eine Quelle wie ein Medium, mit Tempo, Richtung und Pegel des Clips', () => {
    const { p, b, sound } = scene();
    expect(evaluateFrame(p, 30).audio).toEqual([{ clipId: sound.id, assetId: mixId(b), srcSeconds: 20 / 25, rate: 1, reverse: false, trackId: sound.trackId, gain: 1 }]);
    Object.assign(p.clips[sound.id], { speed: 2, reverse: true, srcIn: 10, duration: 60, gain: 0.5, fadeOut: 20 });
    const [a] = evaluateFrame(p, 60).audio; // 50 Bilder nach dem Anfang
    expect(a).toMatchObject({ rate: 2, reverse: true, gain: 0.25 });
    expect(a.srcSeconds).toBeCloseTo((10 + 60 * 2 - 50 * 2) / 25, 9);
    p.tracks.find((t) => t.id === sound.trackId)!.muted = true;
    expect(evaluateFrame(p, 60).visual).toHaveLength(1); // die Stummschaltung wirkt im Kanalzug, das Bild bleibt
  });
  it('stumm geschaltete Spur und deaktivierter Clip: kein Bild', () => {
    const { p, picture } = scene();
    p.clips[picture.id].disabled = true;
    expect(evaluateFrame(p, 30).visual).toEqual([]);
    delete p.clips[picture.id].disabled;
    p.tracks.find((t) => t.id === picture.trackId)!.muted = true;
    expect(evaluateFrame(p, 30).visual).toEqual([]);
  });
  it('nur Bild oder nur Ton: dasselbe, je zur Hälfte', () => {
    const { p } = scene();
    for (const f of [0, 15, 60, 115, 158]) {
      const all = evaluateFrame(p, f);
      expect(evaluateFrame(p, f, 'picture')).toEqual({ ...all, audio: [] });
      expect(evaluateFrame(p, f, 'sound')).toEqual({ ...all, visual: [], groups: undefined });
      for (const only of ['picture', 'sound', undefined] as const) expect(makeEvaluator(p, only)(f)).toEqual(evaluateFrame(p, f, only));
    }
  });
  it('der Auswerter für den Export gibt in beliebiger Reihenfolge dasselbe wie die Einzelbilder', () => {
    let seed = 3;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    for (let round = 0; round < 25; round++) {
      const { p, b, h, picture, sound } = scene({ outer: [25, 30, 50][round % 3], inner: [25, 24, 60][(round / 3) % 3 | 0] });
      for (const id of [picture.id, sound.id]) {
        const speed = [0.5, 1, 1.5, 3][Math.floor(rnd() * 4)];
        Object.assign(p.clips[id], { speed, reverse: rnd() < 0.5, srcIn: Math.floor(rnd() * 30), duration: Math.max(5, Math.floor(90 / speed)) });
      }
      const tail = insertClip(p, { ...buildNested(p, b, 0, picture.trackId, null)[0], id: 'zwei' }, clipEnd(p.clips[picture.id]));
      setTransition(p, tail.id, 'in', { kind: rnd() < 0.5 ? 'dissolve' : 'zoom', duration: 12 });
      activate(p, b);
      p.groups = { g: { id: 'g', name: 'g', isolated: true, blend: 'screen', opacity: 0.5 } };
      p.tracks[0].groupId = 'g';
      activate(p, h);
      const at = makeEvaluator(p);
      for (let i = 0; i < 30; i++) {
        const f = Math.floor(rnd() * projectDuration(p));
        expect(at(f)).toEqual(evaluateFrame(p, f));
      }
    }
  });
  it('ein von Hand gebauter Ring endet, statt endlos zu laufen', () => {
    const { p, b, h, c } = scene();
    activate(p, c);
    p.clips.ring = { ...buildNested(p, h, 0, V(p), null)[0], id: 'ring', start: 0, duration: 50 };
    activate(p, h);
    for (const s of [evaluateFrame(p, 115), makeEvaluator(p)(115)]) {
      const inB = s.visual[0].nested!.state.visual[0];
      expect(inB.nested!.state.visual.map((L) => L.clipId.split('/').at(-1))).toEqual(['tief']); // der Weg zurück nach H fällt weg
    }
    expect(clipsIn(p, b)).toBeTruthy();
  });
});

describe('Bildschlüssel', () => {
  const key = (p: Project, f: number) => frameKey(evaluateFrame(p, f), p.width, p.height);
  /** in einer Sequenz etwas ändern, während H offen ist */
  const change = (p: Project, id: string, run: (d: Project) => void) => produce(p, (d) => {
    const now = d.activeSequenceId!;
    activate(d, id);
    run(d);
    activate(d, now);
  });
  it('eine sichtbare Änderung in der inneren Sequenz macht die Bilder der äusseren ungültig, sofort und nur dort, wo sie zu sehen ist', () => {
    const { p, b } = scene();
    const q = change(p, b, (d) => void Object.assign((d.clips.titel as any).text, { text: 'neu' }));
    for (let f = 0; f < 170; f++) expect(key(q, f) !== key(p, f), `Bild ${f}`).toBe(f >= 50 && f < 90);
  });
  it('auch zwei Stufen tief', () => {
    const { p, c } = scene();
    const q = change(p, c, (d) => void (d.clips.tief.transform.x = 3));
    for (let f = 0; f < 170; f++) expect(key(q, f) !== key(p, f), `Bild ${f}`).toBe(f >= 110 && f < 160);
  });
  it('alles, was das Bild bestimmt, zählt; Ton, Namen, Rollen und Marken nicht', () => {
    const { p, b } = scene();
    const base = key(p, 60);
    const seen: [string, (d: Project) => void][] = [
      ['verschoben', (d) => void (d.clips.m.start = 1)], ['Ausschnitt', (d) => void (d.clips.m.srcIn = 6)], ['Keyframe', (d) => void (d.clips.m.keyframes.x![1].v = 50)],
      ['Effekt', (d) => void (d.clips.m.fx = { exposure: 0.1 })], ['Mischmodus', (d) => void (d.clips.titel.blend = 'screen')], ['gelöscht', (d) => void delete d.clips.titel],
      ['Spur aus', (d) => void (d.tracks[0].muted = true)], ['Grösse', (d) => void (d.width = 641)], ['Farbraum', (d) => void (d.colorSpace = 'linear')], ['Bildrate', (d) => void (d.fps = 24)],
      ['Gruppe', (d) => {
        d.groups = { g: { id: 'g', name: 'g', isolated: true, opacity: 0.5 } };
        d.tracks[0].groupId = 'g';
      }],
    ];
    for (const [what, run] of seen) expect(key(change(p, b, run), 60), what).not.toBe(base);
    const unseen: [string, (d: Project) => void][] = [
      ['Pegel', (d) => void (d.clips.m.gain = 0.3)], ['Name', (d) => void (d.clips.m.name = 'anders')], ['Regler', (d) => void (d.tracks[2].gain = 0.2)], ['Marke', (d) => void (d.markers = [{ id: 'x', frame: 3, name: '' }])],
      ['woanders', (d) => void (d.clips.titel.duration = 39)], ['Clip dahinter', (d) => void Object.values(d.clips).forEach((c) => c.kind === 'sequence' && delete d.clips[c.id])],
    ];
    for (const [what, run] of unseen) expect(key(change(p, b, run), 60), what).toBe(base);
    const named = produce(p, (d) => renameSequence(d, b, 'Neuer Name'));
    expect(key(named, 60)).toBe(base);
  });
  it('gleicher Inhalt = gleicher Schlüssel, auch über eine Kopie mit eigenen Kennungen; Tab offen oder nicht spielt keine Rolle', () => {
    const { p, b, h, picture } = scene();
    const q = structuredClone(p);
    const copy = duplicateSequence(q, b)!;
    activate(q, h);
    (q.clips[picture.id] as SequenceClip).sequenceId = copy;
    for (const f of [15, 60, 115]) expect(key(q, f)).toBe(key(p, f));
    const s = evaluateFrame(p, 60);
    expect(frameKey(s, 640, 360, 1)).not.toBe(frameKey(s, 640, 360, 2)); // neu verknüpftes Medium
  });
  it('ein gehaltenes Bild in der inneren wird nicht abgelegt', () => {
    const { p, b } = scene();
    expect(frameIsCacheable(evaluateFrame(p, 15), true)).toBe(true);
    expect(frameIsCacheable(evaluateFrame(p, 15), false)).toBe(false);
    const q = change(p, b, (d) => {
      Object.assign(d.clips.m, { srcIn: 60 * 25 - 40, duration: 40 });
      insertClip(d, media({ id: 'n', duration: 30, trackId: d.clips.m.trackId }), 40);
      setTransition(d, 'n', 'in', { kind: 'dissolve', duration: 20 });
    });
    expect(frameIsCacheable(evaluateFrame(q, 10 + 45), true)).toBe(false);
    expect(frameIsCacheable(evaluateFrame(q, 10 + 60), true)).toBe(true);
  });
  it('WebGL nur, wenn drinnen oder draussen etwas es braucht', () => {
    const { p, b, picture } = scene();
    const needs = (q: Project, f = 60) => stateNeedsGl(evaluateFrame(q, f));
    expect(needs(p)).toBe(false);
    expect(needs(change(p, b, (d) => void (d.clips.titel.blend = 'screen')))).toBe(true);
    expect(needs(change(p, b, (d) => void (d.clips.titel.blend = 'screen')), 20)).toBe(false); // dort ist er nicht zu sehen
    expect(needs(change(p, b, (d) => void (d.colorSpace = 'linear')))).toBe(true);
    expect(needs(produce(p, (d) => void (d.clips[picture.id].fx = { blur: 0.2 })))).toBe(true);
    expect(needs(produce(change(p, b, (d) => void (d.clips.titel.blend = 'screen')), (d) => void (d.clips[picture.id].transform.opacity = 0)))).toBe(false);
  });
});

describe('Benötigte Videos', () => {
  it('auch die in der Tiefe, mit eigener Kennung je Weg und der Bildrate ihrer Sequenz', () => {
    const { p, b, picture } = scene({ outer: 25, inner: 50 });
    const second = insertClip(p, { ...buildNested(p, b, 0, p.tracks[0].id, null)[0], id: 'zwei' }, 12);
    insertClip(p, media({ id: 'direkt', duration: 20, trackId: makeOwn(p) }), 0);
    const uses = videosOf(evaluateFrame(p, 15), p.fps);
    expect(uses.map((u) => [u.clipId, u.fps, u.assetId, u.hold])).toEqual([[`${picture.id}/m`, 50, 'v', false], [`${second.id}/m`, 50, 'v', false], ['direkt', 25, 'v', false]]);
    expect(uses[0].srcSeconds).toBeCloseTo((10 + 5) / 50, 9);
    expect(uses[1].srcSeconds).toBeCloseTo((6 + 5) / 50, 9);
    expect(uses.map((u) => isInner(u.clipId))).toEqual([true, true, false]);
  });
  /** eigene Spur für einen Clip neben den verschachtelten */
  const makeOwn = (p: Project) => {
    const t = makeTrack('video', 'Oben');
    p.tracks.unshift(t);
    return t.id;
  };
  it('steht die Sequenz still, stehen auch ihre Videos', () => {
    const { p, picture } = scene();
    Object.assign(p.clips[picture.id], { srcIn: 90, duration: 10 });
    insertClip(p, media({ id: 'n', duration: 50, trackId: picture.trackId }), 20);
    setTransition(p, 'n', 'in', { kind: 'dissolve', duration: 10 });
    const inner = p.sequences!.find((s) => s.id === picture.sequenceId)!.content!;
    inner.clips = { m: inner.clips.m }; // die innere endet bei Bild 100, der Clip braucht für die Überblendung mehr
    const uses = videosOf(evaluateFrame(p, 23), p.fps);
    expect(uses.map((u) => [u.clipId, u.hold])).toEqual([[`${picture.id}/m`, true], ['n', false]]);
  });
  it('Clips auf dem Weg, ihr Tempo und ihre Richtung zusammengenommen', () => {
    const { p, b, cc, picture } = scene();
    const path = `${picture.id}/${cc.id}/tief`;
    expect(clipsOnPath(p, path)!.map((c) => c.kind)).toEqual(['sequence', 'sequence', 'text']);
    expect(clipsOnPath(p, picture.id)!.map((c) => c.id)).toEqual([picture.id]);
    for (const gone of ['fehlt', `${picture.id}/fehlt`, `${picture.id}/m/tief`, `${path}/x`]) expect(clipsOnPath(p, gone)).toBeNull();
    Object.assign(p.clips[picture.id], { speed: 2, reverse: true });
    const m = p.sequences!.find((s) => s.id === b)!.content!.clips.m as MediaClip;
    Object.assign(m, { speed: 1.5, reverse: true });
    expect(motionOf(clipsOnPath(p, `${picture.id}/m`)!)).toEqual({ speed: 3, reverse: false }); // rückwärts im Rückwärts
    m.reverse = false;
    expect(motionOf(clipsOnPath(p, `${picture.id}/m`)!)).toEqual({ speed: 3, reverse: true });
  });
});

describe('WebGL', () => {
  const G: Record<string, GlGroup> = { X: { blend: 1, opacity: 0.8 }, Y: { blend: 2, opacity: 0.6, parentGroupId: 'X' } };
  it('die innere Sequenz wird fertig gemischt und liegt dann als eine Ebene da', () => {
    const { c, draw } = setup();
    expect(draw([layer(1), nest(5, [layer(2), layer(3, { blend: 3 })], { blend: 2 }), layer(6)])).toBe('1 [2 3~3]5~2 6');
    expect(c.poolSize()).toBe(1);
  });
  it('Gruppen, Einstellungsebenen und Übergänge drinnen und draussen', () => {
    const { draw } = setup();
    const inner = [layer(1, { group: 'X' }), layer(2, { group: 'Y' }), layer(3, { source: { type: 'backdrop' } })];
    expect(draw([layer(9), nest(5, inner, { group: 'Y' }, { groups: G }), layer(6, { group: 'X' })], G)).toBe('9 ([(1 (2)2/600)1/800 *3]5)2/600 6)1/800'.replace('9 (', '9 (('));
    const transition = transitionLook('zoom', 0.4);
    expect(draw([nest(5, [layer(1)], { run: 0 }), nest(6, [layer(2, { run: 0 }), layer(3, { run: 0, transition })], { run: 0, transition })])).toBe('<[1]5|[<2|3>]6>');
  });
  it('jede in ihrer Grösse und ihrem Farbraum, umgerechnet erst beim Auflegen', () => {
    for (const ext of [['EXT_color_buffer_float'], []]) {
      const lin = setup(true, ext);
      expect(lin.draw([layer(1), nest(5, [layer(2)], {}, { w: 32, h: 40 }), nest(6, [layer(3)], {}, { linear: true })])).toBe('1 [2→L]5 [3]6');
      expect(lin.c.stageCount()).toBe(3); // Hauptbild, 32×40 in sRGB, 32×40 in Licht; die dritte Ebene hat Grösse und Farbraum des Hauptbilds
      const plain = setup(false, ext);
      expect(plain.draw([layer(1), nest(5, [nest(2, [layer(7)], {}, { linear: false }), layer(8)], { blend: 1 }, { linear: true })])).toBe('1 [[7→L]2 8→S]5~1');
    }
  });
  it('vier Stufen tief, Geschwister teilen sich die Puffer', () => {
    const { c, draw } = setup();
    let tree = nest(4, [layer(1)]);
    for (const n of [5, 6, 7]) tree = nest(n, [layer(2), tree, layer(3)]);
    expect(draw([tree, tree])).toBe(Array(2).fill('[2 [2 [2 [1]4 3]5 3]6 3]7').join(' '));
    expect(c.poolSize()).toBe(4);
  });
  it('beliebige Bäume aus Sequenzen, Gruppen, Übergängen und Farbräumen ohne Rückkopplung', () => {
    let seed = 11;
    const int = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % 65536 % n;
    for (const [linear, ext] of [[false, []], [true, ['EXT_color_buffer_float']], [true, []]] as [boolean, string[]][]) {
      const { c, draw } = setup(linear, ext);
      let n = 0;
      const scene = (depth: number): { layers: GlLayer[]; groups: Record<string, GlGroup> } => {
        const groups: Record<string, GlGroup> = {};
        const names = 'ABC'.slice(0, int(4));
        [...names].forEach((g, i) => (groups[g] = { blend: int(3), opacity: (1 + int(9)) / 10, ...(i && int(2) ? { parentGroupId: names[int(i)] } : {}) }));
        const layers: GlLayer[] = [];
        const one = (extra: Partial<GlLayer>): GlLayer => {
          n = (n % 900) + 1;
          if (depth >= 4 || int(3)) return layer(n, extra);
          const own = scene(depth + 1);
          return nest(n, own.layers, extra, { w: [64, 32][int(2)], h: [36, 18][int(2)], linear: !!int(2), groups: own.groups });
        };
        const add = (group?: string) => {
          for (let k = int(3); k >= 0; k--) {
            const blend = int(3) ? 0 : 1 + int(4);
            if (int(6) === 0) {
              const run = layers.length;
              layers.push(one({ group, blend, run }), one({ group, blend, run, transition: transitionLook(int(2) ? 'wipeRight' : 'zoom', 0.3) }));
            } else if (int(5) === 0) layers.push(layer((n = (n % 900) + 1), { group, source: { type: 'backdrop' } }));
            else layers.push(one({ group, blend }));
          }
          for (const child of names) if (groups[child].parentGroupId === group) add(child);
        };
        add();
        return { layers, groups };
      };
      let nested = 0;
      for (let round = 0; round < 150; round++) {
        const { layers, groups } = scene(0);
        const want = expected(layers, groups, linear);
        if (want.includes('[')) nested++;
        expect(draw(layers, groups), `Runde ${round}`).toBe(want);
      }
      expect(nested).toBeGreaterThan(75);
      expect(c.stageCount()).toBeLessThanOrEqual(8); // 2 × 2 Grössen in zwei Farbräumen
    }
  });
  it('Flächen und Puffer werden frei, wenn die verschachtelte Sequenz nicht mehr vorkommt', () => {
    const { c, log, draw } = setup();
    /** so viele Texturen und Framebuffer sind seit Beginn dazugekommen */
    let alive = [0, 0];
    const step = (layers: GlLayer[]) => {
      const text = draw(layers);
      alive = ['Texture', 'Framebuffer'].map((x, i) => alive[i] + log.names().filter((n) => n === `create${x}`).length - log.names().filter((n) => n === `delete${x}`).length);
      return text;
    };
    const deep = [nest(5, [nest(4, [layer(1)], {}, { w: 16, h: 16 })], {}, { w: 32, h: 40, linear: true })];
    step([layer(1)]);
    const idle = alive;
    step(deep);
    expect(c.stageCount()).toBe(5); // Hauptbild, 16² in sRGB und in Licht, 32×40 in Licht und in sRGB
    expect(alive).toEqual([idle[0] + 8, idle[1] + 4]); // je ein Puffer und eine Hintergrund-Kopie
    const full = alive;
    step(deep);
    expect(alive).toEqual(full);
    for (let i = 0; i <= STALE_FRAMES; i++) step([layer(1)]);
    expect([c.stageCount(), c.poolSize()]).toEqual([1, 0]);
    expect(alive).toEqual(idle);
    expect(step(deep)).toBe('[[1→L]4→S]5');
  });
  it('nach einem Abbruch in der Tiefe geht es beim nächsten Bild weiter', () => {
    const { c, draw } = setup();
    const bad = layer(2, { source: { type: 'image', id: 'gross', src: PICTURE, w: 9999, h: 9999 } });
    for (let i = 0; i < 3; i++) expect(() => draw([nest(5, [layer(1, { group: 'X' }), { ...bad, group: 'X' }], {}, { groups: G })])).toThrow('MAX_TEXTURE_SIZE');
    expect(draw([nest(5, [layer(1, { group: 'X' })], {}, { groups: G })])).toBe('[(1)1/800]5');
    expect(c.poolSize()).toBe(2);
    expect(() => draw([nest(5, [layer(1)], {}, { w: 9999, h: 20 })])).toThrow('MAX_TEXTURE_SIZE');
    expect(draw([layer(1)])).toBe('1');
  });
});

describe('Vom Projekt zum Bild', () => {
  /** Titel `name` auf einer eigenen Spur */
  const project = (names: string[], extra: Partial<Project> = {}): Project => {
    const p = Object.assign(createProject({ width: 64, height: 36 }), extra);
    p.tracks = names.map((n) => makeTrack('graphic', n));
    names.forEach((n, i) => {
      const c = createTextClip(p.tracks[i].id, p.fps);
      insertClip(p, { ...c, id: n, text: { ...c.text, text: n } } as Clip, 0);
    });
    return p;
  };
  /** Inhalt von `inner` als Sequenz in `outer` einsetzen, zuunterst */
  const into = (outer: Project, inner: Project, extra: Partial<SequenceClip> = {}): Project => {
    const p = structuredClone(outer);
    p.sequences = [{ id: 'aussen', name: 'Aussen' }, { id: 'innen', name: 'Innen', content: inner }];
    p.activeSequenceId = 'aussen';
    p.tracks.push(makeTrack('graphic', 'Unten'));
    insertClip(p, { ...buildNested(p, 'innen', 0, p.tracks.at(-1)!.id, null)[0], id: 'nest', ...extra } as Clip, 0);
    return p;
  };
  const group = (id: string, extra: Partial<TrackGroup> = {}): TrackGroup => ({ id, name: id, isolated: true, ...extra });

  it('Canvas 2D: eigene durchsichtige Leinwand, darauf alles wie sonst, dann als ein Bild aufgelegt', () => {
    const inner = project(['c', 'b', 'a'], { groups: { X: group('X', { blend: 'multiply', opacity: 0.8 }) } });
    inner.tracks[0].groupId = inner.tracks[1].groupId = 'X';
    const p = into(project(['oben']), inner, { blend: 'screen', transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 0.5 } });
    const { ctx, made } = paper();
    for (let i = 0; i < 2; i++) {
      ctx.seen = '';
      renderFrame(ctx, 64, 36, evaluateFrame(p, i), NO_MEDIA); // kein WebGL2: Canvas 2D springt ein
      expect(lastBackend).toBe('2d');
      expect(ctx.seen).toBe('(a (b c)multiply/0.8)screen/0.5 oben');
    }
    expect(made.filter((c) => c.ctx)).toHaveLength(2); // dieselben beiden Leinwände für jedes Bild
  });
  it('Canvas 2D: jede Leinwand in der Grösse ihrer Sequenz, verkleinert wie die Vorschau', () => {
    const p = into(project(['oben']), project(['a'], { width: 1080, height: 1920 }));
    const { made } = paper();
    for (const q of [1, 0.5]) {
      const ctx = new Proxy({ canvas: { width: 64 * q, height: 36 * q } } as any, { get: (t, k) => (k in t ? t[k] : () => ({ width: 1 })), set: () => true });
      const bounds = renderFrame(ctx, 64, 36, evaluateFrame(p, 0), NO_MEDIA, q);
      expect(bounds.map((b) => b.clipId)).toEqual(['nest', 'oben']); // der Auswahlrahmen gehört dem Clip, nicht dem Inhalt
      expect(bounds[0]).toMatchObject({ cx: 32, cy: 18, w: 36 * (1080 / 1920), h: 36 }); // eingepasst wie ein Video
    }
    expect(made.filter((c) => c.ctx).map((c) => [c.width, c.height])).toEqual([[1080, 1920], [540, 960]]);
  });
  it('Canvas 2D: eine Einstellungsebene in der inneren macht Halbtransparentes nicht deckender', () => {
    const inner = project(['weg', 'a']);
    delete inner.clips.weg;
    insertClip(inner, { ...createAdjustmentClip(inner.tracks[0].id, 25), fx: { exposure: 1 }, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 0.4 } }, 0);
    const p = into(project([]), inner);
    const { ctx } = paper();
    renderFrame(ctx, 64, 36, evaluateFrame(p, 0), NO_MEDIA);
    expect(ctx.seen).toBe('(a -0.4 ((a)source-over/0.4)lighter/1)source-over/1');
  });
  it('WebGL: dieselben Ebenen, Gruppen und Farbräume kommen beim Compositor an', () => {
    const inner = project(['c', 'b', 'a'], { colorSpace: 'linear', groups: { X: group('X', { blend: 'multiply', opacity: 0.8 }) } });
    inner.tracks[1].groupId = 'X';
    ['a', 'b', 'c'].forEach((id, i) => (inner.clips[id].transform.opacity = (i + 1) / 1000 + 0.1));
    const p = into(project(['oben']), inner, { blend: 'screen', transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 0.5 } });
    const { gl, log } = fakeGl({ extensions: ['EXT_color_buffer_float'] });
    vi.stubGlobal('OffscreenCanvas', fakeCanvas(gl));
    vi.stubGlobal('window', {});
    const out = new Proxy({ canvas: { width: 64, height: 36 }, measureText: () => ({ width: 10 }) } as any, { get: (t, k) => (k in t ? t[k] : () => {}), set: () => true });
    renderFrame(out, 64, 36, evaluateFrame(p, 0), { ...NO_MEDIA, glScope: 'verschachtelt' });
    expect(lastBackend).toBe('gl');
    expect(composed(log)).toBe('[101 (102)1/800 103→S]500~2 1000');
  });
});
