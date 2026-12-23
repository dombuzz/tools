/**
 * Video-Scopes, rein auf Bildpunkten (kein DOM): Luma-Waveform, RGB-Parade, Vektorskop.
 *
 *   ImageData  ──►  Häufigkeiten (lumaWaveform · rgbParade · vectorscope)  ──►  RGBA-Leuchtspur (traceColumns · traceVector)
 *
 * Gemessen wird das fertige 8-Bit-Programmbild, wie es der Export schreibt: 0 = Schwarz (0 %), 255 = Weiss (100 %).
 * Luma und Chroma nach Rec. 709. Was die Kamera über 100 % aufgezeichnet hat, ist hier bereits abgeschnitten.
 */

/** Bildpunkte wie in ImageData (RGBA, zeilenweise) */
export interface Pixels {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

/** Häufigkeit je Bildspalte und Pegel: `counts[spalte * 256 + pegel]` */
export interface ColumnCounts {
  columns: number;
  counts: Uint16Array;
}

/** Häufigkeit je Farbort, Zeile 0 = oben (Cr am grössten): `counts[zeile * size + spalte]` */
export interface VectorCounts {
  size: number;
  counts: Uint32Array;
}

export const LEVELS = 256;
/** Längere Seite des Abzugs, auf dem gerechnet wird */
export const SCOPE_MAX = 320;
/** Kantenlänge des Vektorskop-Rasters */
export const VECTOR_SIZE = 160;
/** Bildrand des Vektorskops (Cb/Cr); die äussersten Farben des Farbraums liegen bei 0,596 */
export const VECTOR_RANGE = 0.6;
/** Hautton-Linie: Winkel ab der Cb-Achse, gegen den Uhrzeigersinn (Grad) */
export const SKIN_ANGLE = 123;

const KR = 0.2126;
const KG = 0.7152;
const KB = 0.0722;

/** Grösse des Abzugs: höchstens `max` auf der längeren Seite, nie vergrössert, Seitenverhältnis bleibt */
export function scopeSize(width: number, height: number, max = SCOPE_MAX): { width: number; height: number } {
  const k = Math.min(1, max / Math.max(1, width, height));
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** Luma eines Bildpunkts, 0–255 (ungerundet) */
export const lumaOf = (r: number, g: number, b: number) => KR * r + KG * g + KB * b;

/** Farbdifferenzen eines Bildpunkts, je −0,5 bis 0,5; Grau liegt bei 0/0 */
export function chromaOf(r: number, g: number, b: number): { cb: number; cr: number } {
  const y = lumaOf(r, g, b);
  return { cb: (b - y) / (2 * (1 - KB) * 255), cr: (r - y) / (2 * (1 - KR) * 255) };
}

/* ---------------------------------------------------------- Häufigkeiten */

export function lumaWaveform({ data, width, height }: Pixels): ColumnCounts {
  const counts = new Uint16Array(width * LEVELS);
  for (let y = 0, i = 0; y < height; y++) {
    // lumaOf gerundet, in Ganzzahlen (Gewichte × 65536): rund viermal schneller
    for (let x = 0, col = 0; x < width; x++, i += 4, col += LEVELS) counts[col + ((13933 * data[i] + 46871 * data[i + 1] + 4732 * data[i + 2] + 32768) >> 16)]++;
  }
  return { columns: width, counts };
}

export function rgbParade({ data, width, height }: Pixels): { r: ColumnCounts; g: ColumnCounts; b: ColumnCounts } {
  const r = new Uint16Array(width * LEVELS);
  const g = new Uint16Array(width * LEVELS);
  const b = new Uint16Array(width * LEVELS);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0, col = 0; x < width; x++, i += 4, col += LEVELS) {
      r[col + data[i]]++;
      g[col + data[i + 1]]++;
      b[col + data[i + 2]]++;
    }
  }
  const of = (counts: Uint16Array): ColumnCounts => ({ columns: width, counts });
  return { r: of(r), g: of(g), b: of(b) };
}

/** Feld im Vektorskop-Raster (Spalte, Zeile) zu einem Farbort */
export function vectorCell(cb: number, cr: number, size = VECTOR_SIZE): { x: number; y: number } {
  const at = (v: number) => Math.min(size - 1, Math.max(0, Math.floor((v / VECTOR_RANGE / 2 + 0.5) * size)));
  return { x: at(cb), y: size - 1 - at(cr) };
}

export function vectorscope({ data, width, height }: Pixels, size = VECTOR_SIZE): VectorCounts {
  const counts = new Uint32Array(size * size);
  const kb = size / (2 * VECTOR_RANGE) / (2 * (1 - KB) * 255);
  const kr = size / (2 * VECTOR_RANGE) / (2 * (1 - KR) * 255);
  const mid = size / 2;
  // Kleine Zugabe, damit Grau trotz Rundungsfehlern immer im selben Feld landet
  const eps = 1e-6;
  for (let i = 0, n = width * height * 4; i < n; i += 4) {
    const r = data[i];
    const b = data[i + 2];
    const luma = lumaOf(r, data[i + 1], b);
    const x = Math.floor(mid + (b - luma) * kb + eps);
    const y = size - 1 - Math.floor(mid + (r - luma) * kr + eps);
    counts[y * size + x]++;
  }
  return { size, counts };
}

/** Häufigkeit je Pegel über das ganze Bild */
export function histogram({ columns, counts }: ColumnCounts): Uint32Array {
  const out = new Uint32Array(LEVELS);
  for (let x = 0, i = 0; x < columns; x++) for (let l = 0; l < LEVELS; l++, i++) out[l] += counts[i];
  return out;
}

/** Anteil (0–1) der Bildpunkte am unteren und oberen Anschlag; dort ist keine Zeichnung mehr */
export function clipped(hist: ArrayLike<number>): { black: number; white: number } {
  let sum = 0;
  for (let l = 0; l < LEVELS; l++) sum += hist[l];
  if (!sum) return { black: 0, white: 0 };
  return { black: (hist[0] + hist[1]) / sum, white: (hist[LEVELS - 2] + hist[LEVELS - 1]) / sum };
}

/* ------------------------------------------------------------ Leuchtspur */

/** Deckkraft (0–255) je Häufigkeit: schon ein einzelner Bildpunkt ist zu sehen, ab etwa 15 ist die Spur voll hell */
const GLOW = Uint8Array.from({ length: 64 }, (_, n) => Math.round(255 * (1 - Math.exp(-n * 0.3))));
const glow = (n: number) => GLOW[n > 63 ? 63 : n];
/** RGBA-Puffer als 32-Bit-Bildpunkte (ABGR; alle Browser laufen auf Little-Endian-Rechnern) */
const words = (out: Uint8ClampedArray) => new Uint32Array(out.buffer, out.byteOffset, out.length >> 2);

/** Zeilen der Leuchtspur einer Waveform: je zwei Pegel, damit auch ein einzelner Pegel auf kleiner Fläche sichtbar bleibt */
export const TRACE_ROWS = LEVELS / 2;

/** Waveform als RGBA-Bild (`columns` × TRACE_ROWS, 100 % oben); `out` wird überschrieben */
export function traceColumns({ columns, counts }: ColumnCounts, [r, g, b]: readonly [number, number, number], out: Uint8ClampedArray): void {
  const px = words(out);
  const rgb = r | (g << 8) | (b << 16);
  for (let row = 0, o = (TRACE_ROWS - 1) * columns; row < TRACE_ROWS; row++, o -= columns) {
    for (let x = 0, l = row * 2; x < columns; x++, l += LEVELS) px[o + x] = rgb | (glow(counts[l] + counts[l + 1]) << 24);
  }
}

/** Vektorskop als RGBA-Bild (`size` × `size`), jeder Farbort in seiner Farbe; `out` wird überschrieben */
export function traceVector({ size, counts }: VectorCounts, out: Uint8ClampedArray): void {
  const step = (2 * VECTOR_RANGE) / size;
  for (let y = 0, i = 0; y < size; y++) {
    const cr = VECTOR_RANGE - (y + 0.5) * step;
    for (let x = 0; x < size; x++, i++) {
      const o = i * 4;
      const n = counts[i];
      out[o + 3] = glow(n);
      if (!n) continue;
      // helle Fassung der Farbe (Luma 70 %), damit auch Blau auf dem dunklen Grund zu sehen ist
      const cb = (x + 0.5) * step - VECTOR_RANGE;
      const red = 0.7 + 2 * (1 - KR) * cr;
      const blue = 0.7 + 2 * (1 - KB) * cb;
      out[o] = red * 255;
      out[o + 1] = ((0.7 - KR * red - KB * blue) / KG) * 255;
      out[o + 2] = blue * 255;
    }
  }
}

/** Zielfelder des Vektorskops: Grund- und Mischfarben mit 75 % Pegel (wie im Farbbalken) */
export const VECTOR_TARGETS: { label: string; cb: number; cr: number }[] = (
  [
    ['R', 1, 0, 0],
    ['Mg', 1, 0, 1],
    ['B', 0, 0, 1],
    ['Cy', 0, 1, 1],
    ['G', 0, 1, 0],
    ['Yl', 1, 1, 0],
  ] as const
).map(([label, r, g, b]) => ({ label, ...chromaOf(r * 191.25, g * 191.25, b * 191.25) }));
