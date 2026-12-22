import { describe, expect, it } from 'vitest';
import type { Clip } from '../../../model/types';
import { LINES, lineBox, linePoints } from '../lines';

const clip = (kf?: Clip['keyframes']['opacity'], opacity = 1): Clip => {
  return { id: 'c', trackId: 'v', kind: 'video', assetId: 'a', name: 'c', start: 0, duration: 100, srcIn: 0, fadeIn: 0, fadeOut: 0, gain: 1, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity }, keyframes: kf ? { opacity: kf } : {} };
};

describe('Wertelinien', () => {
  it('ohne Keyframes waagrecht auf dem Clip-Wert', () => {
    expect(linePoints(clip(undefined, 0.4), 'opacity')).toEqual([[0, 0.4], [100, 0.4]]);
  });
  it('Halten ergibt eine Stufe, linear eine Gerade, Kurven werden abgetastet', () => {
    const p = linePoints(clip([{ t: 10, v: 0, ease: 'hold', interpolation: 'hold' }, { t: 20, v: 1, ease: 'linear' }, { t: 40, v: 0, ease: 'linear', interpolation: 'bezier', bezier: [0.42, 0, 0.58, 1] }, { t: 60, v: 1, ease: 'linear' }]), 'opacity');
    expect(p.slice(0, 5)).toEqual([[0, 0], [10, 0], [20, 0], [20, 1], [40, 0]]);
    expect(p.length).toBe(5 + 11 + 2);
    const mid = p.find(([t]) => t === 50)!;
    expect(mid[1]).toBeCloseTo(0.5, 5);
    expect(p.at(-1)).toEqual([100, 1]);
  });
  it('gemeinsames Verschieben: Pegel um gleich viele dB, Deckkraft um denselben Abstand, beide geklemmt', () => {
    expect(LINES.gain.shift(0.5, 1, 0.5)).toBeCloseTo(0.25, 6);
    expect(LINES.opacity.shift(0.5, 1, 0.7)).toBeCloseTo(0.2, 6);
    expect(LINES.opacity.shift(0.1, 1, 0.2)).toBe(0);
  });
  it('Höhe und Wert sind umkehrbar, die Deckkraftlinie bleibt im Clip', () => {
    for (const v of [0, 0.25, 1]) for (const k of ['gain', 'opacity'] as const) expect(LINES[k].fromH(LINES[k].toH(v))).toBeCloseTo(v, 6);
    for (const h of [30, 56, 92]) {
      const b = lineBox('opacity', h);
      expect(b.top + b.h).toBeLessThan(h);
      expect(b.h).toBeGreaterThanOrEqual(8);
    }
  });
});
