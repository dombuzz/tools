/** Pegel in dB und ihre Lage auf der Pegellinie eines Ton-Clips (rein). */

/** Obergrenze des Clip-Pegels: +15 dB (wie in Premiere) */
export const GAIN_MAX = 10 ** (15 / 20);
/** Oberes Ende der Pegellinie in der Timeline: +6 dB */
const LINE_MAX = 10 ** (6 / 20);

export const dbOf = (g: number): number => (g <= 1e-5 ? -Infinity : 20 * Math.log10(g));
export const gainOf = (db: number): number => (db <= -96 ? 0 : 10 ** (db / 20));
export const clampGain = (g: number): number => (Number.isFinite(g) ? Math.max(0, Math.min(GAIN_MAX, g)) : 1);

/** «+3.0 dB», «−∞» */
export function fmtDb(g: number, unit = true): string {
  const d = dbOf(g);
  const u = unit ? ' dB' : '';
  if (d === -Infinity) return `−∞${u}`;
  const r = Math.round(d * 10) / 10;
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(1)}${u}`;
}

/** Pegel → Höhe auf der Linie (0 = unten, 1 = oben). 0 dB liegt bei rund 71 %, leise Werte werden nicht zusammengedrückt. */
export const gainToHeight = (g: number): number => Math.sqrt(Math.max(0, Math.min(LINE_MAX, g)) / LINE_MAX);
export const heightToGain = (h: number): number => LINE_MAX * Math.max(0, Math.min(1, h)) ** 2;
