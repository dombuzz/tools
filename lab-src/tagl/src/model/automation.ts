/**
 * Pegelautomation einer Spur (rein): Keyframes in Frames der Sequenz, unabhängig von den Clips. Werte und Verlauf rechnet
 * model/keyframes.ts, denselben Pegel liest `trackGainAt` (audioMix.ts) für Vorschau, Export und Lautheitsmessung.
 */
import { clampTrackGain, trackGainAt } from './audioMix';
import { evalKeyframes, normalizeKeyframes } from './keyframes';
import { gainToHeight } from './level';
import type { Keyframe, Track } from './types';

type Auto = Pick<Track, 'gain' | 'gainKeyframes'>;
const byTime = (a: Keyframe, b: Keyframe) => a.t - b.t;
const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** Geladene Keyframes bereinigen: ganze Frames ab 0, Pegel im Bereich, ein Punkt je Frame. undefined = keine Automation */
export function cleanGainKeyframes(list: unknown): Keyframe[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const map = { gain: list.filter((k) => k && Number.isFinite(k.t) && Number.isFinite(k.v)).map((k) => ({ ...k, t: Math.max(0, Math.round(k.t)), v: clampTrackGain(k.v) })) as Keyframe[] };
  normalizeKeyframes(map);
  const out = map.gain?.filter((k, i, a) => k.t !== a[i + 1]?.t);
  return out?.length ? out : undefined;
}

/* ---------------------------------------------------------- Bearbeiten (Immer-Entwürfe) */

/** Keyframe setzen oder seinen Wert ändern */
export function setGainKey(t: Auto, frame: number, v: number) {
  const f = Math.max(0, Math.round(frame));
  const list = (t.gainKeyframes ??= []);
  const k = list.find((x) => x.t === f);
  if (k) k.v = clampTrackGain(v);
  else {
    // Mitten in einem gekrümmten Abschnitt: der neue Punkt führt dessen Verlauf weiter
    const prev = list.findLast((x) => x.t < f);
    const curve = prev && list.some((x) => x.t > f) ? { interpolation: prev.interpolation, bezier: prev.bezier, ease: prev.ease } : { ease: 'linear' as const };
    list.push(tidy({ t: f, v: clampTrackGain(v), ...curve }));
    list.sort(byTime);
  }
}
/** Undefinierte Felder weglassen (die Projektdatei bleibt sauber) */
const tidy = (k: Keyframe): Keyframe => Object.fromEntries(Object.entries(k).filter(([, x]) => x !== undefined)) as unknown as Keyframe;

/** Keyframe löschen; beim letzten endet die Automation und sein Wert wird der feste Spur-Pegel */
export function removeGainKey(t: Auto, frame: number) {
  const k = t.gainKeyframes?.find((x) => x.t === frame);
  if (!k) return;
  t.gainKeyframes = t.gainKeyframes!.filter((x) => x.t !== frame);
  if (!t.gainKeyframes.length) {
    delete t.gainKeyframes;
    t.gain = k.v;
  }
}

/** Automation beenden; `keep` = Pegel, der als fester Spur-Pegel bleibt */
export function clearGainKeys(t: Auto, keep: number) {
  delete t.gainKeyframes;
  t.gain = clampTrackGain(keep);
}

/* --------------------------------------------------------------- Ripple */

/**
 * Automation bei Einfügen und Nachrücken mitnehmen, wie die Marken. `delta` > 0: bei `from` wird Platz geschaffen;
 * `delta` < 0: das Stück [from + delta, from) fällt weg. Vor und nach der Schnittstelle bleibt der Pegel jedes Frames, wie
 * er war; wo die Linie dort gerade steigt oder fällt, hält ein zusätzlicher Keyframe den Wert (bei gekrümmten Abschnitten
 * eine Näherung, die Krümmung verteilt sich auf das kürzere Stück).
 */
export function rippleGainKeys(list: readonly Keyframe[], from: number, delta: number): Keyframe[] {
  if (!list.length || !delta) return [...list];
  const cut = Math.max(0, delta < 0 ? from + delta : from);
  const to = Math.max(0, from + delta);
  const old = (f: number) => evalKeyframes(list, f, 0);
  const curveAt = (f: number) => {
    const k = list.findLast((x) => x.t <= f) ?? list[0];
    return { ease: k.ease, interpolation: k.interpolation, bezier: k.bezier };
  };
  const out: Keyframe[] = [...list.filter((k) => k.t < cut), ...list.filter((k) => k.t >= from).map((k) => ({ ...k, t: k.t + delta }))];
  const now = (f: number) => (out.length ? evalKeyframes(out, f, 0) : NaN);
  if (cut > 0 && !same(now(cut - 1), old(cut - 1))) out.push(tidy({ t: cut - 1, v: old(cut - 1), ease: 'linear' }));
  out.sort(byTime);
  if (!same(now(to), old(from))) out.push(tidy({ t: to, v: old(from), ...curveAt(from) }));
  return out.sort(byTime);
}

/* --------------------------------------------------------- Mitschreiben */

export interface RidePoint {
  t: number;
  v: number;
}
/** So lange dauert der Weg zurück zum bisherigen Verlauf, wenn der Regler losgelassen wird (s) */
const RETURN_S = 0.5;

/** Verlauf ausdünnen: Punkte weglassen, solange die Linie höchstens `tol` (Anteil der Linienhöhe) davon abweicht */
export function thinRide(points: readonly RidePoint[], tol = 0.02): RidePoint[] {
  if (points.length < 3) return [...points];
  const keep = new Set([0, points.length - 1]);
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [p, q] = [points[a], points[b]];
    let worst = tol;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const v = p.v + ((q.v - p.v) * (points[i].t - p.t)) / (q.t - p.t);
      const off = Math.abs(gainToHeight(v) - gainToHeight(points[i].v));
      if (off > worst) [worst, at] = [off, i];
    }
    if (at < 0) continue;
    keep.add(at);
    stack.push([a, at], [at, b]);
  }
  return points.filter((_, i) => keep.has(i));
}

/**
 * Während der Wiedergabe am Regler mitgeschriebener Verlauf: ersetzt die Automation im überfahrenen Bereich. Davor bleibt
 * alles, wie es war. Danach kehrt die Linie in einer halben Sekunde zum bisherigen Verlauf zurück, sofern dort noch
 * Keyframes liegen; sonst gilt der letzte Wert weiter.
 */
export function writeRide(t: Auto, ride: readonly RidePoint[], fps: number): Keyframe[] {
  const old = t.gainKeyframes ?? [];
  // je Frame zählt der letzte Wert
  const last = new Map(ride.map((r) => [Math.max(0, Math.round(r.t)), clampTrackGain(r.v)]));
  const pts = thinRide([...last].map(([f, v]) => ({ t: f, v })).sort((a, b) => a.t - b.t));
  if (!pts.length) return [...old];
  const a = pts[0].t;
  const b = pts[pts.length - 1].t;
  const before = old.filter((k) => k.t < a);
  const after = old.filter((k) => k.t > b);
  const out: Keyframe[] = [...before, ...pts.map((p) => ({ t: p.t, v: p.v, ease: 'linear' as const })), ...after];
  if (a > 0 && old.length && !same(evalKeyframes([...before, { t: a, v: pts[0].v, ease: 'linear' }], a - 1, 0), trackGainAt(t, a - 1))) out.push({ t: a - 1, v: trackGainAt(t, a - 1), ease: 'linear' });
  const back = b + Math.max(1, Math.round(RETURN_S * fps));
  if (after.length && after[0].t > back) {
    const k = old.findLast((x) => x.t <= back);
    out.push(tidy({ t: back, v: trackGainAt(t, back), ease: k?.ease ?? 'linear', interpolation: k?.interpolation, bezier: k?.bezier }));
  }
  return out.sort(byTime);
}
