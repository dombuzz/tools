/** GPU-Übergänge: Verlauf, Grenzen des Fensters, Gültigkeit, Auswertung, Rückfall auf die Überblendung und Bild-Schlüssel */
import { describe, expect, it } from 'vitest';
import { stateNeedsGl } from '../../engine/backend';
import { dissolveProgress, evaluateFrame, makeEvaluator, type FrameState } from '../../engine/evaluate';
import { frameKey } from '../../engine/frameKey';
import { createProject, makeTrack } from '../defaults';
import { detachEmbeddedAudio } from '../links';
import { createAdjustmentClip, createMediaClip, createTextClip, insertClip, setTransition, splitClip, trimClip } from '../ops';
import { parseProject, serializeProject } from '../serialize';
import { CUT_TRANSITIONS, GPU_TRANSITIONS, TRANSITION_KINDS, isGpu, isOverlap, isPaired, pruneTransitions, transitionLook, type CutTransition } from '../transitions';
import type { Asset, Clip, Project } from '../types';

const FPS = 25;
const VIDEO: Asset = { id: 'v', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: 40, width: 1920, height: 1080 };
const TON: Asset = { id: 't', name: 't.wav', kind: 'audio', size: 1, lastModified: 0, duration: 40 };

/** Clips dieser Längen lückenlos auf einer Bildspur, alle mit Material davor und danach */
function row(...lengths: number[]): { p: Project; c: Clip[]; track: string } {
  const p = createProject({ fps: FPS });
  p.assets = { v: structuredClone(VIDEO), t: structuredClone(TON) };
  const track = p.tracks.find((t) => t.kind === 'video')!.id;
  let at = 0;
  const c = lengths.map((n) => {
    const m = createMediaClip(p.assets.v, 'video', track, FPS);
    Object.assign(m, { duration: n, srcIn: 200, gain: 0 });
    const done = insertClip(p, m, at);
    at += n;
    return done;
  });
  return { p, c, track };
}
const cut = (p: Project, b: Clip, kind: CutTransition, duration: number) => expect(setTransition(p, b.id, 'in', { kind, duration })).toBe(true);
const ids = (s: FrameState) => s.visual.map((L) => L.clipId);

describe('Verlauf', () => {
  const steps = Array.from({ length: 101 }, (_, i) => i / 100);
  it('am Anfang steht das alte Bild unverändert da, am Ende das neue', () => {
    for (const k of GPU_TRANSITIONS) {
      const a = transitionLook(k, 0);
      const b = transitionLook(k, 1);
      expect([a.mix, a.zoom[0], a.streak[0], a.blur]).toEqual([0, 1, 0, 0]);
      expect([b.mix, b.zoom[1], b.streak[1]]).toEqual([1, 1, 0]);
      expect(b.blur).toBeCloseTo(0, 12);
      expect(transitionLook(k, -3)).toEqual(a);
      expect(transitionLook(k, 7)).toEqual(b);
    }
  });
  it('das Neue nimmt nie ab, und rückwärts gelesen ist es derselbe Übergang', () => {
    for (const k of GPU_TRANSITIONS) {
      steps.forEach((t, i) => {
        const L = transitionLook(k, t);
        const R = transitionLook(k, 1 - t);
        if (i) expect(L.mix).toBeGreaterThanOrEqual(transitionLook(k, steps[i - 1]).mix);
        expect(L.mix).toBeCloseTo(1 - R.mix, 9);
        expect(L.zoom[0]).toBeCloseTo(R.zoom[1], 9);
        expect(L.streak[0]).toBeCloseTo(R.streak[1], 9);
        expect(L.blur).toBeCloseTo(R.blur, 9);
        expect(Math.min(...L.zoom)).toBeGreaterThanOrEqual(1); // kleiner als 1 zeigte einen schwarzen Rand
      });
    }
  });
  it('die Arten unterscheiden sich: Kante links oder rechts, Vergrösserung, Unschärfe', () => {
    const at = Object.fromEntries(GPU_TRANSITIONS.map((k) => [k, transitionLook(k, 0.5)]));
    expect([at.wipeLeft.wipe, at.wipeRight.wipe, at.zoom.wipe, at.blurDissolve.wipe]).toEqual([1, -1, 0, 0]);
    expect([at.wipeLeft.mix, at.wipeLeft.zoom, at.wipeLeft.blur]).toEqual([0.5, [1, 1], 0]);
    expect(at.zoom.zoom[0]).toBeCloseTo(2, 9);
    expect(at.zoom.zoom[0]).toBe(at.zoom.zoom[1]);
    expect(at.blurDissolve.blur).toBeGreaterThan(0.03);
  });
  it('Einteilung der Arten', () => {
    expect(TRANSITION_KINDS.filter(isPaired)).toEqual([...CUT_TRANSITIONS]);
    expect(TRANSITION_KINDS.filter(isOverlap)).toEqual(['dissolve', ...GPU_TRANSITIONS]);
    expect(TRANSITION_KINDS.filter(isGpu)).toEqual([...GPU_TRANSITIONS]);
    expect([isGpu(undefined), isGpu('fade')]).toEqual([false, false]);
  });
});

describe('Grenzen des Fensters', () => {
  it('gerade, ungerade und kürzeste Dauer: beide Seiten genau von cut-⌊d/2⌋ bis cut+⌈d/2⌉', () => {
    for (const kind of GPU_TRANSITIONS) for (const d of [1, 2, 7, 20, 120]) {
      const { p, c: [a, b] } = row(60, 60);
      cut(p, b, kind, d);
      const from = 60 - Math.floor(d / 2);
      const to = from + d;
      for (let f = 0; f < 120; f++) {
        const s = evaluateFrame(p, f);
        const within = f >= from && f < to;
        expect(ids(s)).toEqual(within ? [a.id, b.id] : [f < 60 ? a.id : b.id]);
        expect(s.visual.map((L) => L.transition)).toEqual(within ? [undefined, { kind, t: (f - from + 0.5) / d }] : [undefined]);
        expect(s.visual.map((L) => L.run)).toEqual(within ? [0, 0] : [undefined]);
        for (const L of s.visual) expect(L.transform.opacity).toBe(1); // der Fortschritt steckt nur im Übergang
      }
    }
  });
  it('dieselben Quellbilder und derselbe Ton wie bei der Überblendung', () => {
    for (const kind of GPU_TRANSITIONS) {
      const { p, c } = row(60, 60);
      c.forEach((x) => (x.gain = 0.8));
      const q = structuredClone(p);
      cut(p, c[1], kind, 25);
      cut(q, q.clips[c[1].id], 'dissolve', 25);
      for (let f = 40; f < 80; f++) {
        const [x, y] = [evaluateFrame(p, f), evaluateFrame(q, f)];
        expect(x.audio).toEqual(y.audio);
        expect(x.visual.map((L) => [L.clipId, L.srcSeconds, L.localFrame, L.hold])).toEqual(y.visual.map((L) => [L.clipId, L.srcSeconds, L.localFrame, L.hold]));
      }
    }
  });
  it('Freeze-Frame, wenn vor dem Schnitt kein Material liegt', () => {
    const { p, c: [, b] } = row(60, 60);
    b.srcIn = 0;
    cut(p, b, 'zoom', 20);
    expect(evaluateFrame(p, 52).visual[1]).toMatchObject({ hold: true, srcSeconds: 0, transition: { kind: 'zoom' } });
  });
  it('Blenden und Keyframes der Clips bleiben auf ihrer Seite', () => {
    const { p, c: [a, b] } = row(60, 60);
    cut(p, b, 'wipeRight', 20);
    a.transform.opacity = 0.5;
    b.keyframes.opacity = [{ t: 0, v: 0.2, ease: 'linear' }, { t: 10, v: 1, ease: 'linear' }];
    expect(evaluateFrame(p, 55).visual.map((L) => L.transform.opacity)).toEqual([0.5, 0.2]);
    expect(evaluateFrame(p, 65).visual.map((L) => +L.transform.opacity.toFixed(6))).toEqual([0.5, 0.6]);
  });
  it('überlappen sich zwei Übergänge um einen kurzen Clip, gehören alle drei Ebenen zusammen', () => {
    const { p, c: [a, b, c] } = row(60, 8, 60);
    cut(p, b, 'wipeLeft', 16);
    cut(p, c, 'blurDissolve', 16);
    const s = evaluateFrame(p, 64);
    expect(ids(s)).toEqual([a.id, b.id, c.id]);
    expect(s.visual.map((L) => [L.run, L.transition?.kind])).toEqual([[0, undefined], [0, 'wipeLeft'], [0, 'blurDissolve']]);
    cut(p, b, 'dissolve', 16);
    const m = evaluateFrame(p, 64).visual;
    expect(m.map((L) => [L.run, L.transition?.kind])).toEqual([[0, undefined], [0, undefined], [0, 'blurDissolve']]);
    expect(m[1].transform.opacity).toBeCloseTo(dissolveProgress(60, 16, 64), 9);
  });
  it('jede Spur zählt für sich, auch in einer isolierten Gruppe', () => {
    const { p, c: [, b] } = row(60, 60);
    cut(p, b, 'zoom', 20);
    const g = makeTrack('graphic', 'G');
    p.tracks.unshift(g);
    const t1 = insertClip(p, { ...createTextClip(g.id, FPS), duration: 60 }, 0);
    const t2 = insertClip(p, { ...createTextClip(g.id, FPS), duration: 60 }, 60);
    cut(p, t2, 'wipeLeft', 20);
    p.groups = { x: { id: 'x', name: 'x', isolated: true } };
    g.groupId = 'x';
    const s = evaluateFrame(p, 60);
    expect(s.visual.map((L) => [L.run, L.group, L.transition?.kind])).toEqual([[0, undefined, undefined], [0, undefined, 'zoom'], [1, 'x', undefined], [1, 'x', 'wipeLeft']]);
    expect(ids(s).slice(2)).toEqual([t1.id, t2.id]);
  });
  it('makeEvaluator liefert dasselbe', () => {
    const { p, c } = row(40, 9, 40, 30);
    GPU_TRANSITIONS.slice(0, 3).forEach((k, i) => cut(p, c[i + 1], k, 14));
    const at = makeEvaluator(p);
    for (let f = 0; f < 119; f++) expect(at(f)).toEqual(evaluateFrame(p, f));
  });
});

describe('Rückfall auf die Überblendung', () => {
  const same = (x: FrameState, y: FrameState) => expect({ ...x, visual: x.visual.map((L) => ({ ...L, gpu: undefined })) }).toEqual(y);
  it('verschiedene Mischmodi: Ebene für Ebene wie dissolve', () => {
    for (const kind of GPU_TRANSITIONS) {
      const { p, c } = row(60, 60);
      c[1].blend = 'screen';
      const q = structuredClone(p);
      cut(p, c[1], kind, 20);
      cut(q, q.clips[c[1].id], 'dissolve', 20);
      for (let f = 45; f < 75; f++) same(evaluateFrame(p, f), evaluateFrame(q, f));
      c[0].blend = 'screen'; // gleicher Mischmodus auf beiden Seiten geht
      expect(evaluateFrame(p, 60).visual[1].transition?.kind).toBe(kind);
    }
  });
  it('Einstellungsebenen haben kein eigenes Bild', () => {
    const p = createProject({ fps: FPS });
    const g = p.tracks.find((t) => t.kind === 'graphic')!;
    insertClip(p, { ...createAdjustmentClip(g.id, FPS), duration: 60 }, 0);
    const b = insertClip(p, { ...createAdjustmentClip(g.id, FPS), duration: 60 }, 60);
    const q = structuredClone(p);
    cut(p, b, 'wipeLeft', 20);
    cut(q, q.clips[b.id], 'dissolve', 20);
    for (let f = 45; f < 75; f++) same(evaluateFrame(p, f), evaluateFrame(q, f));
  });
});

describe('Gültigkeit', () => {
  it('beide Clips tragen denselben Übergang; ohne Nachbarn geht er nicht', () => {
    for (const kind of GPU_TRANSITIONS) {
      const { p, c: [a, b] } = row(60, 60);
      expect(setTransition(p, a.id, 'in', { kind, duration: 10 })).toBe(false);
      expect(setTransition(p, a.id, 'out', { kind, duration: 500 })).toBe(true);
      expect([a.transitionOut, b.transitionIn]).toEqual([{ kind, duration: 120 }, { kind, duration: 120 }]);
      expect(setTransition(p, b.id, 'in', { kind: 'dissolve', duration: 10 })).toBe(true);
      expect(a.transitionOut).toEqual({ kind: 'dissolve', duration: 10 });
      setTransition(p, b.id, 'in', { kind, duration: 10 });
      setTransition(p, a.id, 'out', null);
      expect([a.transitionOut, b.transitionIn]).toEqual([undefined, undefined]);
    }
  });
  it('pruneTransitions entfernt sie, sobald die Clips getrennt sind, und kürzt sie sonst', () => {
    for (const kind of GPU_TRANSITIONS) {
      const change = (f: (p: Project, a: Clip, b: Clip) => void) => {
        const { p, c: [a, b] } = row(60, 60);
        cut(p, b, kind, 100);
        f(p, a, b);
        pruneTransitions(p);
        return [p.clips[a.id]?.transitionOut?.duration, p.clips[b.id]?.transitionIn?.duration];
      };
      const none = [undefined, undefined];
      expect(change(() => {})).toEqual([100, 100]);
      expect(change((p, a) => void trimClip(p, a.id, { end: 50 }))).toEqual(none); // Lücke
      expect(change((_, __, b) => void (b.start += 10))).toEqual(none);
      expect(change((p, a) => void delete p.clips[a.id])).toEqual(none);
      expect(change((p, _, b) => void trimClip(p, b.id, { end: 80 }))).toEqual([40, 40]); // B nur noch 20 lang
      expect(change((_, a) => void (a.transitionOut!.kind = 'dissolve'))).toEqual(none); // uneinig
      expect(change((_, a) => void (a.transitionOut!.duration = 99))).toEqual(none);
      expect(change((_, a) => void delete a.transitionOut)).toEqual(none);
      expect(change((_, a, b) => void (a.transitionOut!.duration = b.transitionIn!.duration = 0))).toEqual(none);
      expect(change((p, _, b) => void splitClip(p, b.id, 65))).toEqual([10, 10]); // nur noch 5 Frames bis zum neuen Schnitt
    }
  });
  it('ohne Nachbarn bleibt nur «Über Schwarz» als Blende am Rand', () => {
    for (const kind of CUT_TRANSITIONS) {
      const { p, c: [a] } = row(60);
      a.transitionIn = { kind, duration: 80 };
      a.transitionOut = { kind, duration: 80 };
      pruneTransitions(p);
      const left = kind === 'dipToBlack' ? { kind, duration: 60 } : undefined;
      expect([a.transitionIn, a.transitionOut]).toEqual([left, left]);
    }
  });
  it('im Ton wird jeder zur Überblendung', () => {
    const { p, c } = row(60, 60);
    const at = p.tracks.find((t) => t.kind === 'audio')!.id;
    const [x, y] = [0, 60].map((s) => insertClip(p, { ...createMediaClip(p.assets.t, 'audio', at, FPS), duration: 60 }, s));
    expect(setTransition(p, y.id, 'in', { kind: 'zoom', duration: 10 })).toBe(true);
    expect([x.transitionOut?.kind, y.transitionIn?.kind]).toEqual(['dissolve', 'dissolve']);
    c.forEach((v) => (v.gain = 1));
    cut(p, c[1], 'wipeLeft', 10);
    detachEmbeddedAudio(p);
    const own = Object.values(p.clips).filter((v) => v.kind === 'audio' && v.link);
    expect(own.map((v) => (v.transitionIn ?? v.transitionOut)?.kind)).toEqual(['dissolve', 'dissolve']);
    expect(c[1].transitionIn?.kind).toBe('wipeLeft');
  });
  it('Speichern und Laden; unbekannte Arten fallen weg, bisherige Dateien ändern sich nicht', () => {
    for (const kind of GPU_TRANSITIONS) {
      const { p, c: [a, b] } = row(60, 60);
      cut(p, b, kind, 20);
      const text = serializeProject(p);
      const back = parseProject(text);
      expect([back.clips[a.id].transitionOut, back.clips[b.id].transitionIn]).toEqual([{ kind, duration: 20 }, { kind, duration: 20 }]);
      const other = parseProject(text.replaceAll(`"${kind}"`, '"irisOut"'));
      expect([other.clips[a.id].transitionOut, other.clips[b.id].transitionIn]).toEqual([undefined, undefined]);
    }
  });
});

describe('Weg und Bild-Schlüssel', () => {
  it('der ganze Clip läuft über WebGL, die anderen nicht', () => {
    for (const kind of GPU_TRANSITIONS) {
      const { p, c } = row(40, 60, 60, 40);
      cut(p, c[2], kind, 20);
      const gl = (f: number) => stateNeedsGl(evaluateFrame(p, f));
      expect([gl(20), gl(40), gl(95), gl(100), gl(159), gl(160)]).toEqual([false, true, true, true, true, false]);
    }
    const { p, c } = row(60, 60);
    for (const kind of ['dissolve', 'dipToBlack'] as const) {
      cut(p, c[1], kind, 20);
      for (const f of [10, 55, 60, 90]) expect(stateNeedsGl(evaluateFrame(p, f))).toBe(false);
    }
  });
  it('auch eine unsichtbare kommende Seite schiebt die alte weg', () => {
    const { p, c } = row(60, 60);
    c[1].transform.opacity = 0;
    cut(p, c[1], 'wipeLeft', 20);
    expect(stateNeedsGl(evaluateFrame(p, 60))).toBe(true);
  });
  it('Art und Fortschritt machen den Schlüssel eindeutig', () => {
    // Standbilder: ausser dem Übergang ändert sich von Bild zu Bild nichts
    const keys = new Map<string, string>();
    const stills = (kind: CutTransition, d: number) => {
      const p = createProject({ fps: FPS });
      const g = p.tracks.find((t) => t.kind === 'graphic')!;
      insertClip(p, { ...createTextClip(g.id, FPS), duration: 60 }, 0);
      cut(p, insertClip(p, { ...createTextClip(g.id, FPS), duration: 60 }, 60), kind, d);
      return p;
    };
    for (const kind of ['dissolve', ...GPU_TRANSITIONS] as const) {
      const p = stills(kind, 20);
      for (let f = 50; f < 70; f++) {
        const k = frameKey(evaluateFrame(p, f), 1920, 1080);
        expect(keys.has(k), `${kind} ${f} = ${keys.get(k)}`).toBe(false);
        keys.set(k, `${kind} ${f}`);
      }
      // ausserhalb ändert sich nichts mehr
      expect(frameKey(evaluateFrame(p, 10), 1920, 1080)).toBe(frameKey(evaluateFrame(p, 49), 1920, 1080));
    }
    expect(keys.size).toBe(100);
    // gleicher Fortschritt = gleiches Bild, auch in einem anderen Projekt und mit anderer Dauer: Mitte von 3 und von 9 Bildern
    expect(frameKey(evaluateFrame(stills('zoom', 3), 60), 1920, 1080)).toBe(frameKey(evaluateFrame(stills('zoom', 9), 60), 1920, 1080));
  });
  it('Zustände ohne GPU-Übergang enthalten nichts Neues', () => {
    const { p, c } = row(60, 60);
    cut(p, c[1], 'dissolve', 20);
    for (const f of [10, 55, 60, 90]) expect(JSON.stringify(evaluateFrame(p, f))).not.toMatch(/"transition"|"run"|"gpu"/);
  });
});
