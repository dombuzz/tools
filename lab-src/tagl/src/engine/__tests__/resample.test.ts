import { describe, expect, it } from 'vitest';
import { StreamResampler } from '../resample';

const sine = (n: number, f: number, sr: number) => Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * f * i) / sr));
/** Signal in ungleich grossen Stücken durchschicken und alles einsammeln */
function run(src: Float32Array, step: number, sizes: number[], block: number, skip = 0): Float32Array {
  const rs = new StreamResampler(step, 1);
  rs.skip(skip);
  const out: number[] = [];
  let at = 0;
  let k = 0;
  const buf = [new Float32Array(block)];
  while (at < src.length) {
    const n = sizes[k++ % sizes.length];
    rs.push([src.subarray(at, at + n)]);
    at += n;
    while (rs.available >= block) out.push(...buf[0].subarray(0, rs.pull(buf, block)));
  }
  for (let n = rs.pull(buf, block, true); n; n = rs.pull(buf, block, true)) out.push(...buf[0].subarray(0, n));
  return Float32Array.from(out);
}

describe('StreamResampler', () => {
  it('Tempo 1 bei gleicher Rate gibt die Samples unverändert weiter, unabhängig von der Stückelung', () => {
    const s = sine(5000, 440, 48000);
    const o = run(s, 1, [1024, 7, 333], 256);
    expect(o.length).toBe(5000);
    expect(o.every((v, i) => v === s[i])).toBe(true);
  });
  it('Umrechnung 44,1 → 48 kHz: richtige Länge, kein Sprung an Stückgrenzen', () => {
    const s = sine(44100, 1000, 44100);
    const o = run(s, 44100 / 48000, [1024, 500, 77], 480);
    expect(Math.abs(o.length - 48000)).toBeLessThan(4);
    const ref = sine(o.length, 1000, 48000);
    let err = 0;
    for (let i = 10; i < o.length - 10; i++) err = Math.max(err, Math.abs(o[i] - ref[i]));
    expect(err).toBeLessThan(0.002);
  });
  it('doppeltes Tempo halbiert die Länge; Einstieg lässt sich verschieben', () => {
    const s = sine(10000, 300, 48000);
    const o = run(s, 2, [1000], 128, 100);
    expect(Math.abs(o.length - 4950)).toBeLessThan(3);
    expect(o[0]).toBeCloseTo(s[100], 5);
    expect(o[50]).toBeCloseTo(s[200], 5);
  });
  it('fehlende Kanäle übernehmen den vorhandenen (Mono → Stereo)', () => {
    const rs = new StreamResampler(1, 2);
    rs.push([Float32Array.of(0.1, 0.2, 0.3, 0.4, 0.5)]);
    const out = [new Float32Array(5), new Float32Array(5)];
    expect(rs.pull(out, 5, true)).toBe(5);
    expect([...out[1]]).toEqual([...out[0]]);
  });
});
