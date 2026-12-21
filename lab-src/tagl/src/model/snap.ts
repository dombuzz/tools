import type { Project } from './types';
import { clipEnd } from './ops';

/** Magnetische Punkte: 0, Playhead, alle Clip-Kanten ausser den bewegten Clips. */
export function snapPoints(p: Project, excludeIds: ReadonlySet<string>, playhead: number): number[] {
  const pts = new Set<number>([0, playhead]);
  for (const c of Object.values(p.clips)) {
    if (excludeIds.has(c.id)) continue;
    pts.add(c.start);
    pts.add(clipEnd(c));
  }
  return [...pts];
}

export function snapValue(value: number, points: readonly number[], threshold: number): { value: number; snapTo: number | null } {
  let best: number | null = null;
  let bestD = threshold + 1e-9;
  for (const pt of points) {
    const d = Math.abs(pt - value);
    if (d <= bestD) {
      bestD = d;
      best = pt;
    }
  }
  return best === null ? { value, snapTo: null } : { value: best, snapTo: best };
}

/** Rastet Anfang ODER Ende eines Clips ein (der nähere gewinnt). */
export function snapRange(
  start: number,
  duration: number,
  points: readonly number[],
  threshold: number,
): { start: number; snapTo: number | null } {
  const a = snapValue(start, points, threshold);
  const b = snapValue(start + duration, points, threshold);
  const da = a.snapTo === null ? Infinity : Math.abs(a.value - start);
  const db = b.snapTo === null ? Infinity : Math.abs(b.value - (start + duration));
  if (da === Infinity && db === Infinity) return { start, snapTo: null };
  return da <= db ? { start: a.value, snapTo: a.snapTo } : { start: b.value - duration, snapTo: b.snapTo };
}
