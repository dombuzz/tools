/** Tempo ohne Tonhöhe: das reine Verfahren, an künstlichen Signalen gemessen */
import { describe, expect, it } from 'vitest';
import { stretchChunk, stretchGrid, stretchRange, stretchSteps } from '../timeStretch';

const RATE = 48_000;
const tone = (f: number, seconds: number, rate = RATE, amp = 0.5) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / rate));
/** Ausschnitt mit Stille davor und dahinter, wie ihn der Leser liefert */
const cut = (d: Float32Array, a: number, b: number) => {
  const out = new Float32Array(b - a), from = Math.max(0, a), to = Math.min(d.length, b);
  if (to > from) out.set(d.subarray(from, to), from - a);
  return out;
};
const chunk = (src: Float32Array[], speed: number, n: number, rate = RATE) => {
  const g = stretchGrid(rate, speed), [a, b] = stretchRange(g, n);
  return stretchChunk(g, n, src.map((d) => cut(d, a, b)));
};
/** alles am Stück */
function stretch(src: Float32Array[], speed: number, rate = RATE): Float32Array[] {
  const { K, H, G } = stretchGrid(rate, speed), len = Math.round(src[0].length / speed);
  const out = src.map(() => new Float32Array(len));
  for (let n = 0; n * K * H < len; n++) chunk(src, speed, n, rate).forEach((d, c) => out[c].set(d.subarray(G, G + Math.min(K * H, len - n * K * H)), n * K * H));
  return out;
}
/** Schwingungen je Sekunde, an den Nulldurchgängen zwischen `a` und `b` (s) gezählt */
function pitch(d: Float32Array, a: number, b: number, rate = RATE): number {
  const at: number[] = [];
  for (let i = Math.round(a * rate); i < b * rate; i++) if (d[i] < 0 && d[i + 1] >= 0) at.push(i + d[i] / (d[i] - d[i + 1]));
  return ((at.length - 1) * rate) / (at[at.length - 1] - at[0]);
}
/** kleinster und grösster Effektivwert über ganze Schwingungen */
function level(d: Float32Array, f: number, from = 0.05): [number, number] {
  const n = Math.round((RATE / f) * Math.ceil(0.01 * f));
  let lo = Infinity, hi = 0;
  for (let i = Math.round(from * RATE); i + n < d.length - from * RATE; i += n >> 1) {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += d[i + k] ** 2;
    lo = Math.min(lo, Math.sqrt(sum / n));
    hi = Math.max(hi, Math.sqrt(sum / n));
  }
  return [lo, hi];
}

const SPEEDS = [0.1, 0.25, 0.5, 0.8, 0.95, 1.05, 1.25, 1.5, 2, 4, 10];

describe('Tonhöhe und Pegel', () => {
  it('bleiben bei jedem Tempo von 0,1 bis 10, bei tiefen und hohen Tönen, ohne Löcher und Buckel an den Nähten', () => {
    for (const [n, speed] of SPEEDS.entries()) for (const f of n % 2 ? [73, 987] : [220, 2345]) {
      const y = stretch([tone(f, 4.5 * speed)], speed)[0]; // mit einer Naht zwischen zwei Abschnitten
      expect(Math.abs(pitch(y, 0.1, y.length / RATE - 0.1) / f - 1), `${f} Hz bei ${speed}`).toBeLessThan(0.004);
      const [lo, hi] = level(y, f);
      expect(20 * Math.log10(lo / Math.SQRT1_2 / 0.5), `${f} Hz bei ${speed}, leiseste Stelle`).toBeGreaterThan(-0.5);
      expect(20 * Math.log10(hi / Math.SQRT1_2 / 0.5), `${f} Hz bei ${speed}, lauteste Stelle`).toBeLessThan(0.5);
    }
  }, 20_000);
  it('gelten auch bei anderen Abtastraten', () => {
    for (const rate of [8000, 22_050, 44_100, 96_000]) {
      const y = stretch([tone(440, 6, rate)], 1.3, rate)[0];
      expect(Math.abs(pitch(y, 0.1, 4.4, rate) / 440 - 1), `${rate}`).toBeLessThan(0.003);
    }
  });
  it('bei Tempo 1 kommt die Quelle unverändert heraus', () => {
    const x = tone(313, 6);
    expect(stretch([x], 1)[0]).toEqual(x);
  });
});

describe('Zeit', () => {
  /** Schläge alle 331,7 ms, verschieden hoch */
  const at = Array.from({ length: 36 }, (_, k) => 0.1 + k * 0.3317);
  const drums = new Float32Array(12.5 * RATE);
  at.forEach((t, k) => {
    for (let i = 0, o = Math.round(t * RATE); i < 0.08 * RATE; i++) drums[o + i] = 0.6 * Math.exp(-i / (0.012 * RATE)) * Math.sin((2 * Math.PI * (180 + 40 * (k % 5)) * i) / RATE + 1);
  });
  /** Zeitpunkte (s), an denen es plötzlich viel lauter wird */
  function hits(d: Float32Array): number[] {
    const w = 96, e = Array.from({ length: Math.floor(d.length / w) }, (_, q) => Math.sqrt(d.subarray(q * w, (q + 1) * w).reduce((s, v) => s + v * v, 0) / w));
    const out: number[] = [];
    for (let q = 6; q < e.length; q++) if (e[q] > 0.05 && e[q] > 3 * Math.max(...e.slice(q - 6, q - 2)) + 0.01 && !(q - out[out.length - 1] <= 4)) out.push(q);
    return out.map((q) => (q * w) / RATE);
  }
  it('von 0,5 bis 1,5 kommt jeder Schlag genau einmal, nahe bei der Uhr und ohne dass sich die Abweichungen summieren', () => {
    for (const speed of [0.5, 0.75, 0.9, 1.1, 1.25, 1.5]) {
      const found = hits(stretch([drums], speed)[0]);
      expect(found, `Tempo ${speed}`).toHaveLength(at.length);
      found.forEach((t, k) => expect(Math.abs(t * speed - at[k]), `Schlag ${k} bei ${speed}`).toBeLessThan(0.026));
    }
  });
  it('bei doppeltem Tempo geht fast keiner verloren', () => {
    expect(hits(stretch([drums], 2)[0]).length).toBeGreaterThanOrEqual(at.length - 1);
  });
});

describe('Abschnitte', () => {
  const x = [tone(147, 14), tone(311, 14).map((v, i) => v * (0.5 + 0.5 * Math.sin(i / 9000)))];
  it('schliessen auf das Sample aneinander: Jeder kennt den Rand seines Nachbarn', () => {
    for (const speed of [0.5, 1.25, 3]) {
      const { K, H, G } = stretchGrid(RATE, speed), a = chunk(x, speed, 0), b = chunk(x, speed, 1);
      for (const c of [0, 1]) expect(a[c].subarray(K * H)).toEqual(b[c].subarray(0, 2 * G));
    }
  });
  it('hängen nur von ihrem Stück der Quelle ab', () => {
    const { K, H, G } = stretchGrid(RATE, 1.25), [a, b] = stretchRange(stretchGrid(RATE, 1.25), 1);
    const other = x.map((d) => d.map((v, i) => (i >= a && i < b ? v : 0.3 * Math.sin(i))));
    expect(chunk(other, 1.25, 1)).toEqual(chunk(x, 1.25, 1));
    expect(chunk(x, 1.25, 1)[0]).toHaveLength(K * H + 2 * G);
  });
  it('lassen sich in kleinen Schritten rechnen, mit demselben Ergebnis', () => {
    const g = stretchGrid(RATE, 0.8), [a, b] = stretchRange(g, 0), src = x.map((d) => cut(d, a, b)), steps = stretchSteps(g, 0, src);
    let n = 0, r = steps.next();
    for (; !r.done; r = steps.next()) n++;
    expect(n).toBeGreaterThan(g.K);
    expect(r.value).toEqual(stretchChunk(g, 0, src));
  });
  it('umfassen bei hohem Tempo nicht beliebig viel Quelle', () => {
    for (const speed of SPEEDS) { const [a, b] = stretchRange(stretchGrid(RATE, speed), 3); expect((b - a) / RATE).toBeLessThan(13); }
  });
});

describe('Ränder und Sonderfälle', () => {
  it('der Anfang der Quelle bleibt der Anfang, hinter ihrem Ende ist Stille', () => {
    const x = tone(440, 3);
    for (const speed of [0.5, 1.5, 4]) {
      const y = stretch([x], speed)[0];
      expect(y.subarray(0, 1000)).toEqual(x.subarray(0, 1000));
      const [, more] = [0, chunk([x], speed, 0)[0]], { G } = stretchGrid(RATE, speed);
      for (let i = G + Math.round((3 / speed + 0.06) * RATE); i < more.length; i++) expect(more[i]).toBe(0);
    }
  });
  it('Stille bleibt Stille, auch neben Ton', () => {
    expect(stretch([new Float32Array(4 * RATE)], 1.4)[0].every((v) => v === 0)).toBe(true);
    const half = tone(200, 4).map((v, i) => (i < 2 * RATE ? v : 0));
    const y = stretch([half], 0.7)[0];
    expect(y.every(Number.isFinite)).toBe(true);
    expect(y.subarray(Math.round((2 / 0.7 + 0.1) * RATE)).every((v) => v === 0)).toBe(true);
  });
  it('alle Kanäle nehmen denselben Weg: Die Stereobasis bleibt, auch bei gegenphasigem Ton', () => {
    const x = tone(261, 6).map((v, i) => v + 0.2 * Math.sin(i / 31)), [l, r] = stretch([x, x.map((v) => -0.5 * v)], 1.3);
    for (let i = 0; i < l.length; i += 7) expect(r[i]).toBeCloseTo(-0.5 * l[i], 6);
    const [lo] = level(stretch([tone(261, 6), tone(261, 6).map((v) => -v)], 1.3)[0], 261);
    expect(lo).toBeGreaterThan(0.33);
  });
});
