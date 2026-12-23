import { describe, expect, it } from 'vitest';
import {
  LEVELS, SKIN_ANGLE, TRACE_ROWS, VECTOR_RANGE, VECTOR_SIZE, VECTOR_TARGETS, chromaOf, clipped, histogram, lumaOf, lumaWaveform, rgbParade, scopeSize,
  traceColumns, traceVector, vectorCell, vectorscope, type ColumnCounts, type Pixels,
} from '../scopes';

type RGB = readonly [number, number, number];
const BLACK: RGB = [0, 0, 0];
const WHITE: RGB = [255, 255, 255];
const RED: RGB = [255, 0, 0];
const GREEN: RGB = [0, 255, 0];
const BLUE: RGB = [0, 0, 255];

/** Testbild; `at` liefert die Farbe je Bildpunkt */
function image(width: number, height: number, at: (x: number, y: number) => RGB): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...at(x, y), 255], (y * width + x) * 4);
  return { data, width, height };
}
const flat = (c: RGB) => image(16, 9, () => c);
const PIXELS = 16 * 9;
/** Pegel, die im ganzen Bild vorkommen, mit ihrer Häufigkeit */
const used = (c: ColumnCounts) => Object.fromEntries([...histogram(c)].map((n, l) => [l, n] as const).filter(([, n]) => n));

describe('Abzug', () => {
  it('höchstens 320 px auf der längeren Seite, nie vergrössert', () => {
    expect(scopeSize(1920, 1080)).toEqual({ width: 320, height: 180 });
    expect(scopeSize(1080, 1920)).toEqual({ width: 180, height: 320 });
    expect(scopeSize(480, 270)).toEqual({ width: 320, height: 180 });
    expect(scopeSize(200, 100)).toEqual({ width: 200, height: 100 });
    expect(scopeSize(4000, 1)).toEqual({ width: 320, height: 1 });
  });
});

describe('Luma-Waveform', () => {
  it.each([
    ['Schwarz', BLACK, 0],
    ['Weiss', WHITE, 255],
    ['Rot', RED, 54],
    ['Grün', GREEN, 182],
    ['Blau', BLUE, 18],
    ['Mittelgrau', [128, 128, 128] as RGB, 128],
  ])('%s liegt auf einem einzigen Pegel (Rec. 709)', (_, c, level) => {
    expect(used(lumaWaveform(flat(c)))).toEqual({ [level]: PIXELS });
  });

  it('jede Spalte zählt für sich: links schwarz, rechts weiss', () => {
    const w = lumaWaveform(image(4, 3, (x) => (x < 2 ? BLACK : WHITE)));
    expect(w.columns).toBe(4);
    for (const x of [0, 1]) expect([w.counts[x * LEVELS], w.counts[x * LEVELS + 255]]).toEqual([3, 0]);
    for (const x of [2, 3]) expect([w.counts[x * LEVELS], w.counts[x * LEVELS + 255]]).toEqual([0, 3]);
  });

  it('ein Verlauf von oben nach unten füllt jede Spalte gleichmässig', () => {
    const w = lumaWaveform(image(2, 256, (_, y) => [y, y, y]));
    expect([...w.counts].every((n) => n === 1)).toBe(true);
  });

  it('die schnelle Ganzzahl-Rechnung entspricht dem gerundeten Luma', () => {
    const v = [0, 1, 17, 64, 100, 128, 200, 254, 255];
    for (const r of v) for (const g of v) for (const b of v) {
      const [level] = Object.keys(used(lumaWaveform(image(1, 1, () => [r, g, b]))));
      expect(Math.abs(Number(level) - lumaOf(r, g, b))).toBeLessThan(0.51);
    }
  });

  it('Rot, Grün und Blau ergeben zusammen Weiss', () => {
    expect(lumaOf(...RED) + lumaOf(...GREEN) + lumaOf(...BLUE)).toBeCloseTo(lumaOf(...WHITE), 9);
  });
});

describe('RGB-Parade', () => {
  it.each([
    ['Schwarz', BLACK],
    ['Weiss', WHITE],
    ['Rot', RED],
    ['Grün', GREEN],
    ['Blau', BLUE],
    ['Orange', [240, 130, 20] as RGB],
  ])('%s: jeder Kanal auf seinem Pegel', (_, c) => {
    const p = rgbParade(flat(c));
    expect([used(p.r), used(p.g), used(p.b)]).toEqual(c.map((v) => ({ [v]: PIXELS })));
  });

  it('Kanäle und Spalten bleiben getrennt', () => {
    const p = rgbParade(image(3, 2, (x) => [RED, GREEN, BLUE][x]));
    const full = (c: ColumnCounts) => [0, 1, 2].map((x) => c.counts[x * LEVELS + 255]);
    expect(full(p.r)).toEqual([2, 0, 0]);
    expect(full(p.g)).toEqual([0, 2, 0]);
    expect(full(p.b)).toEqual([0, 0, 2]);
  });
});

describe('Histogramm', () => {
  it('zählt jeden Bildpunkt genau einmal', () => {
    const px = image(17, 11, (x, y) => [(x * 37) % 256, (y * 91) % 256, (x * y * 13) % 256]);
    const p = rgbParade(px);
    for (const c of [lumaWaveform(px), p.r, p.g, p.b]) expect(histogram(c).reduce((a, b) => a + b, 0)).toBe(17 * 11);
  });

  it('Anteil am Anschlag', () => {
    const half = histogram(lumaWaveform(image(4, 4, (x, y) => (y ? [128, 128, 128] : x < 2 ? WHITE : BLACK))));
    expect(clipped(half)).toEqual({ black: 2 / 16, white: 2 / 16 });
    expect(clipped(histogram(lumaWaveform(flat(WHITE))))).toEqual({ black: 0, white: 1 });
    expect(clipped(new Uint32Array(LEVELS))).toEqual({ black: 0, white: 0 });
  });
});

describe('Vektorskop', () => {
  /** einziges belegtes Feld */
  const spot = (px: Pixels) => {
    const { size, counts } = vectorscope(px);
    const at = [...counts].flatMap((n, i) => (n ? [i] : []));
    expect(at).toHaveLength(1);
    expect(counts[at[0]]).toBe(px.width * px.height);
    return { x: at[0] % size, y: Math.floor(at[0] / size) };
  };

  it('Schwarz, Weiss und alle Graustufen liegen in der Mitte', () => {
    const mid = { x: VECTOR_SIZE / 2, y: VECTOR_SIZE / 2 - 1 };
    for (let v = 0; v < 256; v++) expect(spot(image(2, 2, () => [v, v, v]))).toEqual(mid);
  });

  it('Farbdifferenzen nach Rec. 709', () => {
    expect(chromaOf(...RED).cr).toBeCloseTo(0.5, 9);
    expect(chromaOf(...RED).cb).toBeCloseTo(-0.1146, 4);
    expect(chromaOf(...BLUE).cb).toBeCloseTo(0.5, 9);
    expect(chromaOf(...BLUE).cr).toBeCloseTo(-0.0458, 4);
    expect(chromaOf(...GREEN).cb).toBeCloseTo(-0.3854, 4);
    expect(chromaOf(...GREEN).cr).toBeCloseTo(-0.4542, 4);
  });

  it.each([
    ['Rot', RED],
    ['Grün', GREEN],
    ['Blau', BLUE],
  ])('%s liegt im Feld seines Farborts', (_, c) => {
    const { cb, cr } = chromaOf(...c);
    expect(spot(flat(c))).toEqual(vectorCell(cb, cr));
  });

  it('Rot oben, Blau rechts, Grün unten links; Komplementärfarben liegen gegenüber', () => {
    const m = VECTOR_SIZE / 2;
    expect(spot(flat(RED)).y).toBeLessThan(m / 2);
    expect(spot(flat(BLUE)).x).toBeGreaterThan(1.5 * m);
    expect(spot(flat(GREEN)).x).toBeLessThan(m);
    expect(spot(flat(GREEN)).y).toBeGreaterThan(m);
    const red = chromaOf(...RED);
    const cyan = chromaOf(0, 255, 255);
    expect(cyan.cb).toBeCloseTo(-red.cb, 9);
    expect(cyan.cr).toBeCloseTo(-red.cr, 9);
  });

  it('alle Farben passen ins Raster', () => {
    const v = [0, 85, 170, 255];
    const all = v.flatMap((r) => v.flatMap((g) => v.map((b) => [r, g, b] as RGB)));
    const s = vectorscope(image(all.length, 1, (x) => all[x]));
    expect(s.counts.reduce((a, b) => a + b, 0)).toBe(all.length);
    for (const c of all) expect(Math.hypot(chromaOf(...c).cb, chromaOf(...c).cr)).toBeLessThan(VECTOR_RANGE);
  });

  it('Farbbalken mit 75 % treffen die Zielfelder, Hauttöne die Hautton-Linie', () => {
    const [r] = VECTOR_TARGETS;
    expect(r.label).toBe('R');
    expect(r.cr).toBeCloseTo(0.375, 9);
    expect(VECTOR_TARGETS).toHaveLength(6);
    for (const c of [[224, 172, 141], [141, 95, 72], [92, 60, 46]] as RGB[]) {
      const { cb, cr } = chromaOf(...c);
      expect(Math.abs((Math.atan2(cr, cb) * 180) / Math.PI - SKIN_ANGLE)).toBeLessThan(8);
    }
  });
});

describe('Leuchtspur', () => {
  it('Weiss oben, Schwarz unten, Leeres durchsichtig', () => {
    const out = new Uint8ClampedArray(2 * TRACE_ROWS * 4);
    traceColumns(lumaWaveform(image(2, 40, (x) => (x ? WHITE : BLACK))), [10, 20, 30], out);
    const a = (x: number, row: number) => out[(row * 2 + x) * 4 + 3];
    expect(a(0, TRACE_ROWS - 1)).toBe(255);
    expect(a(1, 0)).toBe(255);
    expect([a(0, 0), a(1, TRACE_ROWS - 1), a(0, 60)]).toEqual([0, 0, 0]);
    expect([...out.slice(0, 3)]).toEqual([10, 20, 30]);
  });

  it('häufigere Pegel leuchten heller, ein einzelner Bildpunkt ist schon zu sehen', () => {
    const one = (n: number) => {
      const out = new Uint8ClampedArray(TRACE_ROWS * 4);
      traceColumns(lumaWaveform(image(1, 64, (_, y) => (y < n ? WHITE : BLACK))), [255, 255, 255], out);
      return out[3];
    };
    expect(one(1)).toBeGreaterThan(50);
    expect(one(4)).toBeGreaterThan(one(1));
    expect(one(40)).toBe(255);
  });

  it('Vektorskop färbt jeden Farbort in seiner Farbe', () => {
    const s = vectorscope(image(3, 20, (x) => [RED, GREEN, BLUE][x]));
    const out = new Uint8ClampedArray(s.size * s.size * 4);
    traceVector(s, out);
    [RED, GREEN, BLUE].forEach((c, k) => {
      const { cb, cr } = chromaOf(...c);
      const { x, y } = vectorCell(cb, cr);
      const px = [...out.slice((y * s.size + x) * 4, (y * s.size + x) * 4 + 4)];
      expect(px[k]).toBe(Math.max(...px.slice(0, 3)));
      expect(px[3]).toBeGreaterThan(240);
    });
  });
});
