/**
 * Verschachtelte Sequenzen, rein rechnerisch: Welche steckt in welcher, was ist erlaubt, wie lang ist eine?
 *
 * Keine Sequenz darf sich selbst enthalten, auch nicht auf Umwegen (A → B → A), und mehr als `MAX_SEQUENCE_DEPTH` stecken nie ineinander.
 * Alles, was solche Clips setzt, fragt vorher `nestProblem`; `cleanNested` räumt beim Laden auf.
 */
import { newId } from './ids';
import { DEFAULT_TRANSFORM } from './defaults';
import { activeSequence, clipsIn, sequencesOf } from './tabs';
import type { Clip, Project, Sequence, SequenceClip } from './types';

/** So viele Sequenzen dürfen unter einer äussersten ineinander stecken */
export const MAX_SEQUENCE_DEPTH = 4;

/** Sequenz → Sequenzen, die sie direkt enthält */
type Graph = Map<string, Set<string>>;
function graphOf(p: Project): Graph {
  const out: Graph = new Map();
  for (const s of sequencesOf(p)) out.set(s.id, new Set(Object.values(clipsIn(p, s.id) ?? {}).flatMap((c) => (c.kind === 'sequence' ? [c.sequenceId] : []))));
  return out;
}
/** Alles, was in `id` steckt, auch mittelbar */
function below(g: Graph, id: string): Set<string> {
  const out = new Set<string>();
  const todo = [...(g.get(id) ?? [])];
  for (let x = todo.pop(); x !== undefined; x = todo.pop()) if (!out.has(x)) {
    out.add(x);
    todo.push(...(g.get(x) ?? []));
  }
  return out;
}
/** Längste Kette ab `id` (0 = keine). Ein Ring zählt nicht mit, damit es immer ein Ende gibt. */
function reach(g: Graph, id: string, known = new Map<string, number>()): number {
  const have = known.get(id);
  if (have !== undefined) return have;
  known.set(id, 0);
  const n = Math.max(0, ...[...(g.get(id) ?? [])].map((x) => 1 + reach(g, x, known)));
  known.set(id, n);
  return n;
}
function reversed(g: Graph): Graph {
  const out: Graph = new Map([...g.keys()].map((k) => [k, new Set<string>()]));
  for (const [from, list] of g) for (const to of list) out.get(to)?.add(from);
  return out;
}

export type NestProblem = 'missing' | 'self' | 'ring' | 'deep';
function problem(g: Graph, inner: string, outer: string): NestProblem | null {
  if (!g.has(inner) || !g.has(outer)) return 'missing';
  if (inner === outer) return 'self';
  if (below(g, inner).has(outer)) return 'ring';
  if (g.get(outer)!.has(inner)) return null; // steckt schon darin
  return reach(reversed(g), outer) + 1 + reach(g, inner) > MAX_SEQUENCE_DEPTH ? 'deep' : null;
}
/** Was dagegen spricht, `inner` in `outer` (Standard: die offene Sequenz) zu legen; null = nichts */
export const nestProblem = (p: Project, inner: string, outer = activeSequence(p).id): NestProblem | null => problem(graphOf(p), inner, outer);
/** Lassen sich alle diese Clips in die offene Sequenz legen, was verschachtelte Sequenzen betrifft? */
export function nestProblemOf(p: Project, clips: readonly Clip[]): NestProblem | null {
  const ids = new Set(clips.flatMap((c) => (c.kind === 'sequence' ? [c.sequenceId] : [])));
  if (!ids.size) return null;
  const g = graphOf(p);
  const outer = activeSequence(p).id;
  for (const id of ids) {
    const why = problem(g, id, outer);
    if (why) return why;
  }
  return null;
}
export const nestReason = (why: NestProblem): string =>
  ({
    missing: 'Diese Sequenz gibt es im Projekt nicht mehr',
    self: 'Eine Sequenz kann nicht in sich selbst liegen',
    ring: 'Geht nicht: Diese Sequenz enthält die offene bereits',
    deep: `Zu tief verschachtelt: höchstens ${MAX_SEQUENCE_DEPTH} Sequenzen ineinander`,
  })[why];

/** Sequenzen, die `id` direkt zeigen, mit der Zahl solcher Clips (Bild und Ton zählen als einer) */
export function nestedUses(p: Project, id: string): { sequence: Sequence; clips: number }[] {
  return sequencesOf(p).flatMap((sequence) => {
    const mine = Object.values(clipsIn(p, sequence.id) ?? {}).filter((c) => c.kind === 'sequence' && c.sequenceId === id);
    const clips = new Set(mine.map((c) => c.link ?? c.id)).size;
    return clips ? [{ sequence, clips }] : [];
  });
}
/** Alle Sequenzen, die in der offenen stecken, auch mittelbar */
export const nestedSequences = (p: Project): string[] => [...below(graphOf(p), activeSequence(p).id)];

/** Länge einer Sequenz, umgerechnet auf die Bildrate `fps`; 0 = leer, null = es gibt sie nicht */
export function sequenceFrames(p: Project, id: string, fps = p.fps): number | null {
  const clips = clipsIn(p, id);
  if (!clips) return null;
  const own = id === activeSequence(p).id ? p.fps : p.sequences!.find((s) => s.id === id)!.content!.fps;
  let end = 0;
  for (const c of Object.values(clips)) end = Math.max(end, c.start + c.duration);
  return end ? Math.max(1, Math.round((end / own) * fps)) : 0;
}

/** Bild- und Ton-Clip für eine Sequenz bauen (verknüpft), ohne sie zu setzen; `null` = diesen Teil weglassen */
export function buildNested(p: Project, sequenceId: string, at: number, videoTrack: string | null, audioTrack: string | null): SequenceClip[] {
  const duration = sequenceFrames(p, sequenceId);
  const s = sequencesOf(p).find((x) => x.id === sequenceId);
  if (!s || !duration) return [];
  const link = videoTrack && audioTrack ? { link: newId('link') } : {};
  const make = (trackId: string, sound: boolean): SequenceClip => ({
    id: newId('clip'), kind: 'sequence', sequenceId, ...(sound ? { sound: true as const } : {}), ...link, trackId, name: s.name,
    start: Math.max(0, Math.round(at)), duration, srcIn: 0, speed: 1, reverse: false, fadeIn: 0, fadeOut: 0, gain: sound ? 1 : 0, transform: { ...DEFAULT_TRANSFORM }, keyframes: {},
  });
  return [...(videoTrack ? [make(videoTrack, false)] : []), ...(audioTrack ? [make(audioTrack, true)] : [])];
}

/**
 * Geladenes Projekt: Clips entfernen, die auf keine Sequenz zeigen, einen Ring schliessen oder zu tief liegen. Geprüft wird in der
 * Reihenfolge der Sequenzen; es fällt also immer dieselbe Stelle weg. Rückgabe: Anzahl entfernter Clips
 */
export function cleanNested(p: Project): number {
  const g: Graph = new Map(sequencesOf(p).map((s) => [s.id, new Set<string>()]));
  let n = 0;
  for (const s of sequencesOf(p)) {
    const clips = clipsIn(p, s.id) ?? {};
    for (const [key, c] of Object.entries(clips)) {
      if (c.kind !== 'sequence') continue;
      if (problem(g, c.sequenceId, s.id)) {
        delete clips[key];
        n++;
      } else g.get(s.id)!.add(c.sequenceId);
    }
  }
  return n;
}
