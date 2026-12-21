import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { applyEase, clampBezier, cubicBezier, evalKeyframes, EASE_PRESETS, normalizeKeyframes, presetIdOf, splitKeyframes } from '../keyframes';
import { addClipFromRange, setClipReverse, setClipSpeed } from '../ops';
import { evaluateFrame } from '../../engine/evaluate';
import { parseProject, serializeProject } from '../serialize';
import type { Keyframe, KeyframeMap, MediaClip } from '../types';

const kf = (t: number, v: number, extra: Partial<Keyframe> = {}): Keyframe => ({ t, v, ease: 'linear', ...extra });

describe('cubicBezier', () => {
  it('Randwerte und Linear-Identität', () => {
    expect(cubicBezier(0.3, 0.3, 0.7, 0.7, 0)).toBe(0);
    expect(cubicBezier(0.3, 0.3, 0.7, 0.7, 1)).toBe(1);
    for (let i = 0; i <= 20; i++) expect(cubicBezier(0.25, 0.25, 0.75, 0.75, i / 20)).toBeCloseTo(i / 20, 9);
    expect(cubicBezier(0.42, 0, 0.58, 1, -3)).toBe(0);
    expect(cubicBezier(0.42, 0, 0.58, 1, 7)).toBe(1);
  });
  it('Ease In langsam am Anfang, Ease Out schnell am Anfang, In-Out symmetrisch', () => {
    expect(cubicBezier(0.42, 0, 1, 1, 0.25)).toBeLessThan(0.25);
    expect(cubicBezier(0, 0, 0.58, 1, 0.25)).toBeGreaterThan(0.25);
    expect(cubicBezier(0.42, 0, 0.58, 1, 0.5)).toBeCloseTo(0.5, 6);
    const a = cubicBezier(0.42, 0, 0.58, 1, 0.2);
    const b = cubicBezier(0.42, 0, 0.58, 1, 0.8);
    expect(a + b).toBeCloseTo(1, 6);
  });
  it('bekannte CSS-Werte (ease: 0.25, 0.1, 0.25, 1)', () => {
    expect(cubicBezier(0.25, 0.1, 0.25, 1, 0.5)).toBeCloseTo(0.8024, 3);
  });
  it('monoton für gültige Kurven ohne Überschwingen', () => {
    let prev = 0;
    for (let i = 1; i <= 100; i++) {
      const y = cubicBezier(0.65, 0, 0.35, 1, i / 100);
      expect(y).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = y;
    }
  });
  it('Überschwingen: y2 > 1 geht über 1 hinaus und endet bei 1', () => {
    let max = 0;
    for (let i = 0; i <= 100; i++) max = Math.max(max, cubicBezier(0.34, 1.56, 0.64, 1, i / 100));
    expect(max).toBeGreaterThan(1.05);
    expect(cubicBezier(0.34, 1.56, 0.64, 1, 1)).toBe(1);
  });
  it('Randfälle: x1=0,x2=1 und extrem steile Tangenten bleiben endlich und innerhalb [0,1] in x', () => {
    for (const c of [[0, 0, 1, 1], [0, 1, 1, 0], [0, 2, 1, -1], [1, 0, 0, 1], [0, 0, 0, 1], [1, 0, 1, 1], [0, 1, 0, 0]] as const) {
      for (let i = 0; i <= 50; i++) {
        const y = cubicBezier(c[0], c[1], c[2], c[3], i / 50);
        expect(Number.isFinite(y)).toBe(true);
        expect(y).toBeGreaterThanOrEqual(-1.01);
        expect(y).toBeLessThanOrEqual(2.01);
      }
    }
    // x1 = 0 & x2 = 1 mit y = x ist exakt linear
    expect(cubicBezier(0, 0, 1, 1, 0.37)).toBe(0.37);
  });
  it('deterministisch', () => {
    expect(cubicBezier(0.1, 0.9, 0.2, 1.3, 0.314)).toBe(cubicBezier(0.1, 0.9, 0.2, 1.3, 0.314));
  });
  it('Klemmung: x ausserhalb [0,1] wird begrenzt, y auf [-1, 2], ungültig → Standard', () => {
    expect(clampBezier([-1, 5, 3, -9])).toEqual([0, 2, 1, -1]);
    expect(clampBezier([NaN, 0, 0, 0])).toEqual([0.42, 0, 0.58, 1]);
    expect(clampBezier(undefined)).toEqual([0.42, 0, 0.58, 1]);
    expect(cubicBezier(-5, 0, 9, 1, 0.5)).toBeCloseTo(cubicBezier(0, 0, 1, 1, 0.5), 9);
  });
});

describe('applyEase und Keyframe-Auswertung', () => {
  it('bleibt kompatibel zu den alten String-Easings', () => {
    expect(applyEase('linear', 0.3)).toBe(0.3);
    expect(applyEase('easeInOut', 0.5)).toBe(0.5);
    expect(applyEase('easeInOut', 0.25)).toBeCloseTo(0.15625, 9);
    expect(applyEase('hold', 0.99)).toBe(0);
    expect(applyEase('hold', 1)).toBe(1);
    expect(applyEase('linear', -1)).toBe(0);
    expect(applyEase('linear', 9)).toBe(1);
  });
  it('Spezifikation mit interpolation/bezier', () => {
    expect(applyEase({ interpolation: 'bezier', bezier: [0.42, 0, 1, 1] }, 0.25)).toBeLessThan(0.25);
    expect(applyEase({ interpolation: 'hold' }, 0.9)).toBe(0);
    expect(applyEase({ interpolation: 'linear', ease: 'hold' }, 0.5)).toBe(0.5); // interpolation hat Vorrang
    expect(applyEase({ interpolation: 'bezier' }, 0.5)).toBeCloseTo(0.5, 6); // Standardkurve
  });
  it('Keyframes ohne interpolation verhalten sich wie vorher', () => {
    const a = [kf(0, 0), kf(100, 10)];
    expect(evalKeyframes(a, 50, 0)).toBe(5);
    expect(evalKeyframes([kf(0, 0, { ease: 'hold' }), kf(100, 10)], 50, 0)).toBe(0);
    expect(evalKeyframes([kf(0, 0, { ease: 'easeInOut' }), kf(100, 10)], 25, 0)).toBeCloseTo(1.5625, 9);
  });
  it('Bézier-Keyframes: Wert zwischen den Keyframes, Randpunkte exakt', () => {
    const a = [kf(10, 0, { interpolation: 'bezier', bezier: [0.42, 0, 1, 1] }), kf(110, 100)];
    expect(evalKeyframes(a, 10, 0)).toBe(0);
    expect(evalKeyframes(a, 110, 0)).toBe(100);
    expect(evalKeyframes(a, 35, 0)).toBeLessThan(25);
    expect(evalKeyframes(a, 60, 0)).toBeGreaterThan(0);
    const h = [kf(0, 5, { interpolation: 'hold' }), kf(10, 9)];
    expect(evalKeyframes(h, 9.99, 0)).toBe(5);
    expect(evalKeyframes(h, 10, 0)).toBe(9);
  });
  it('Presets: Erkennung und Vollständigkeit', () => {
    expect(EASE_PRESETS.map((p) => p.id)).toEqual(['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold', 'overshoot']);
    for (const p of EASE_PRESETS) expect(presetIdOf({ interpolation: p.interpolation, bezier: p.bezier })).toBe(p.id);
    expect(presetIdOf({ interpolation: 'bezier', bezier: [0.1, 0.2, 0.3, 0.4] })).toBeNull();
    expect(presetIdOf({ ease: 'linear' })).toBe('linear');
  });
});

describe('Serialisierung und Abwärtskompatibilität', () => {
  it('alte Keyframes (nur ease) bleiben unverändert', () => {
    const m: KeyframeMap = { x: [kf(0, 0, { ease: 'easeInOut' }), kf(10, 5)] };
    const copy = JSON.stringify(m);
    normalizeKeyframes(m);
    expect(JSON.stringify(m)).toBe(copy);
  });
  it('normalisiert ungültige Felder', () => {
    const m: KeyframeMap = { x: [kf(10, 1, { interpolation: 'bezier', bezier: [9, 9, 9, 9] as never }), kf(0, 0, { interpolation: 'spline' as never, bezier: [0, 0, 1, 1] }), { t: NaN, v: 1, ease: 'linear' }] };
    normalizeKeyframes(m);
    expect(m.x!.map((k) => k.t)).toEqual([0, 10]);
    expect(m.x![0].interpolation).toBeUndefined();
    expect(m.x![0].bezier).toBeUndefined();
    expect(m.x![1].bezier).toEqual([1, 2, 1, 2]);
  });
  it('Projekt-Roundtrip behält Bézier-Kurven', () => {
    const p = createProject();
    p.assets.v = { id: 'v', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: 10, width: 10, height: 10 };
    const c = addClipFromRange(p, { assetId: 'v', sourceInFrame: 0, sourceOutFrame: 100, trackId: p.tracks.find((t) => t.kind === 'video')!.id, timelineStartFrame: 0 })!;
    c.keyframes = { x: [kf(0, 0, { interpolation: 'bezier', bezier: [0.1, 0.2, 0.3, 1.4] }), kf(50, 100)] };
    const back = parseProject(serializeProject(p));
    expect(back.clips[c.id].keyframes.x![0]).toMatchObject({ interpolation: 'bezier', bezier: [0.1, 0.2, 0.3, 1.4] });
  });
});

describe('Split mit Bézier-Keyframes', () => {
  it('Hold bleibt in der rechten Hälfte erhalten; Wert an der Schnittstelle stimmt', () => {
    const [l, r] = splitKeyframes({ x: [kf(0, 0, { interpolation: 'hold', ease: 'hold' }), kf(100, 10)] }, 40);
    expect(evalKeyframes(l.x, 40, 0)).toBe(0);
    expect(evalKeyframes(r.x, 30, 0)).toBe(0); // noch Hold
    expect(evalKeyframes(r.x, 60, 0)).toBe(10);
  });
  it('Bézier: Schnittwert exakt, Enden bleiben', () => {
    const src: KeyframeMap = { x: [kf(0, 0, { interpolation: 'bezier', bezier: [0.42, 0, 1, 1] }), kf(100, 100)] };
    const v = evalKeyframes(src.x, 40, 0);
    const [l, r] = splitKeyframes(src, 40);
    expect(l.x![l.x!.length - 1].v).toBeCloseTo(v, 9);
    expect(r.x![0].v).toBeCloseTo(v, 9);
    expect(r.x![0].interpolation).toBe('bezier');
    expect(evalKeyframes(r.x, 60, 0)).toBe(100);
  });
});

describe('Zusammenspiel mit speed/reverse (Keyframes im lokalen Timeline-Raum)', () => {
  function clipWith() {
    const p = createProject();
    p.assets.v = { id: 'v', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: 20, width: 10, height: 10 };
    const c = addClipFromRange(p, { assetId: 'v', sourceInFrame: 0, sourceOutFrame: 200, trackId: p.tracks.find((t) => t.kind === 'video')!.id, timelineStartFrame: 0 }) as MediaClip;
    c.keyframes = { x: [kf(0, 0, { interpolation: 'bezier', bezier: [0.42, 0, 1, 1] }), kf(100, 100)], opacity: [kf(0, 1), kf(100, 0.5, {})] };
    return { p, c };
  }
  const xAt = (p: ReturnType<typeof clipWith>['p'], f: number) => evaluateFrame(p, f).visual[0].transform.x;
  it('Transform hängt nur vom Timeline-Frame ab, nicht von speed/reverse', () => {
    const { p, c } = clipWith();
    const base = [0, 25, 50, 99].map((f) => xAt(p, f));
    expect(base[1]).toBeGreaterThan(0);
    expect(base[1]).toBeLessThan(25); // Ease In
    setClipReverse(p, c.id, true);
    expect([0, 25, 50, 99].map((f) => xAt(p, f))).toEqual(base);
    c.reverse = false;
    c.speed = 2;
    c.duration = 100; // Quellbereich bleibt 200 Frames
    expect([0, 25, 50, 99].map((f) => xAt(p, f))).toEqual(base);
  });
  it('setClipSpeed lässt Keyframe-Zeiten und Kurven unangetastet', () => {
    const { p, c } = clipWith();
    const before = JSON.stringify(c.keyframes);
    setClipSpeed(p, c.id, 2);
    expect(JSON.stringify(c.keyframes)).toBe(before);
  });
});
