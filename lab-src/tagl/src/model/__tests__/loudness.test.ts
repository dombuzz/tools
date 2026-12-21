import { describe, expect, it } from 'vitest';
import { gainToTarget, measureLoudness } from '../loudness';

const sine = (amp: number, hz: number, sec: number, rate = 48000) => {
  const x = new Float32Array(Math.round(sec * rate));
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * hz * i) / rate);
  return x;
};

describe('Lautheit (BS.1770)', () => {
  it('Sinus 997 Hz mit −20 dBFS auf beiden Kanälen ≈ −20,0 LUFS (EBU Tech 3341)', () => {
    const s = sine(0.1, 997, 10);
    const r = measureLoudness([s, s]);
    expect(r.integrated).toBeGreaterThan(-20.1);
    expect(r.integrated).toBeLessThan(-19.9);
    expect(r.samplePeak).toBeCloseTo(-20, 1);
    expect(r.lra).toBeLessThan(0.2);
  });
  it('doppelte Amplitude = +6,02 LU', () => {
    const a = measureLoudness([sine(0.05, 997, 8)]).integrated;
    const b = measureLoudness([sine(0.1, 997, 8)]).integrated;
    expect(b - a).toBeCloseTo(6.02, 1);
  });
  it('Stille ist −∞ und liefert kein Ziel', () => {
    const r = measureLoudness([new Float32Array(48000 * 3)]);
    expect(r.integrated).toBe(-Infinity);
    expect(gainToTarget(r.integrated)).toBeNull();
  });
  it('relatives Gate ignoriert leise Passagen', () => {
    const loud = sine(0.1, 997, 6), quiet = sine(0.002, 997, 6);
    const x = new Float32Array(loud.length + quiet.length);
    x.set(loud); x.set(quiet, loud.length);
    const r = measureLoudness([x]);
    const ref = measureLoudness([loud]).integrated;
    expect(Math.abs(r.integrated - ref)).toBeLessThan(0.3);
  });
  it('Zielverstärkung', () => {
    expect(gainToTarget(-26.5)).toBeCloseTo(3.5, 5);
  });
  it('andere Abtastrate wird abgelehnt', () => {
    expect(() => measureLoudness([new Float32Array(10)], 44100)).toThrow();
  });
});
