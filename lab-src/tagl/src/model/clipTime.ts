/**
 * Zeitabbildung eines Clips: Timeline-Frame → Quellframe, mit Geschwindigkeit und Rückwärtslauf.
 *
 * Konvention: `srcIn` ist das untere Ende des Quellbereichs (Frames, ggf. gebrochen). Der Clip deckt
 * `[srcIn, srcIn + duration·speed]` des Mediums ab – vorwärts von unten nach oben, rückwärts umgekehrt.
 * `sourceFrame(c, local)` ist der Quellframe, dessen Bild im Timeline-Frame `local` erscheint. Die Funktion ist
 * linear und gilt deshalb auch für `local` ausserhalb [0, duration) (Überblend-Partner laufen am Rand weiter).
 *   vorwärts:  srcIn + local·speed
 *   rückwärts: srcIn + (duration − 1 − local)·speed      (bei speed 1 exakt gespiegelt)
 */
/** 10 % bis 1000 % */
export const SPEED_MIN = 0.1;
export const SPEED_MAX = 10;

interface Timed {
  srcIn: number;
  duration: number;
  speed?: number;
  reverse?: boolean;
}

/** Tempo auf den gültigen Bereich bringen; fehlend/ungültig → 1 */
export function normalizeSpeed(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 1;
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(n * 1e5) / 1e5));
}

export const clipSpeed = (c: { speed?: number }): number => normalizeSpeed(c.speed);
export const clipReverse = (c: { reverse?: boolean }): boolean => c.reverse === true;

export function sourceFrame(c: Timed, local: number): number {
  const s = clipSpeed(c);
  return clipReverse(c) ? c.srcIn + (c.duration - 1 - local) * s : c.srcIn + local * s;
}

/** Anzahl Quellframes, die der Clip überstreicht */
export const sourceSpan = (c: Timed): number => c.duration * clipSpeed(c);

/** Obere Grenze des Quellbereichs (Frames) */
export const sourceOut = (c: Timed): number => c.srcIn + sourceSpan(c);

/**
 * Position im Quellmedium, an der der Ton von Timeline-Frame `local` beginnt und von der aus er
 * (vorwärts bzw. rückwärts) läuft. Rückwärts beginnt der Ton am oberen Ende des Frame-Intervalls.
 */
export function audioStartFrame(c: Timed, local: number): number {
  const f = sourceFrame(c, local);
  return clipReverse(c) ? f + clipSpeed(c) : f;
}

const EPS = 1e-9;
/** Frames Spielraum nach unten (Quelle ab srcIn) und nach oben (bis zur Medienlänge `af`), in Timeline-Frames */
export function sourceHandles(c: Timed, af: number | null): { low: number; high: number } {
  const s = clipSpeed(c);
  const low = Math.max(0, Math.floor(c.srcIn / s + EPS));
  const high = af === null ? Infinity : Math.max(0, Math.floor((af - sourceOut(c)) / s + EPS));
  return { low, high };
}
