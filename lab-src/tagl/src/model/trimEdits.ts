/**
 * Erweiterte Schnittarten (rein, auf `Project`): Roll, Slip, Slide und Drei-Punkt-Schnitt.
 * Alle Funktionen klemmen auf das Zulässige (Nachbarclips, Quellmaterial, Mindestlänge 1 Frame) und geben den
 * tatsächlich angewendeten Wert zurück (0 / null = nichts geändert, Projekt unverändert).
 */
import type { Clip, MediaClip, Project } from './types';
import { assetDurationFrames, clipEnd, clipsOnTrack, addClipFromRange, trimClip, type RangeMode, type RangePlacement } from './ops';
import { clipReverse, clipSpeed, sourceHandles } from './clipTime';

const isMedia = (c: Clip): c is MediaClip => c.kind === 'video' || c.kind === 'audio';
const locked = (p: Project, c: Clip) => !!p.tracks.find((t) => t.id === c.trackId)?.locked;

/** Spielraum im Quellmaterial links/rechts in Timeline-Frames (rückwärts vertauscht); Infinity ohne Quellbezug. */
export function handleRoom(p: Project, c: Clip): { left: number; right: number } {
  if (!isMedia(c)) return { left: Infinity, right: Infinity };
  const { low, high } = sourceHandles(c, assetDurationFrames(p.assets[c.assetId], p.fps));
  return clipReverse(c) ? { left: high, right: low } : { left: low, right: high };
}

/** Vorgänger/Nachfolger auf derselben Spur, nur wenn lückenlos anschliessend. */
export function adjacent(p: Project, c: Clip): { prev?: Clip; next?: Clip } {
  const list = clipsOnTrack(p, c.trackId).filter((o) => o.id !== c.id);
  return {
    prev: list.find((o) => clipEnd(o) === c.start),
    next: list.find((o) => o.start === clipEnd(c)),
  };
}

/* ------------------------------------------------------------------ Roll */

/**
 * Rolling Edit: verschiebt den Schnittpunkt zwischen `leftId` und `rightId` um `delta` Frames. Das Ende des
 * linken Clips und der Anfang des rechten wandern gemeinsam, die Gesamtlänge ändert sich nicht.
 * Gibt die angewendete Verschiebung zurück (0 = nichts).
 */
export function rollEdit(p: Project, leftId: string, rightId: string, delta: number): number {
  const l = p.clips[leftId];
  const r = p.clips[rightId];
  if (!l || !r || l.trackId !== r.trackId || clipEnd(l) !== r.start) return 0;
  if (locked(p, l)) return 0;
  const hl = handleRoom(p, l);
  const hr = handleRoom(p, r);
  // nach rechts: links wächst (Quellreserve rechts von l), rechts schrumpft (min. 1 Frame)
  const maxRight = Math.min(hl.right, r.duration - 1);
  const maxLeft = Math.min(hr.left, l.duration - 1);
  const d = Math.max(-maxLeft, Math.min(maxRight, Math.round(delta)));
  if (d === 0 || !Number.isFinite(d)) return 0;
  const edit = r.start;
  if (d > 0) {
    trimClip(p, rightId, { start: edit + d });
    trimClip(p, leftId, { end: edit + d });
  } else {
    trimClip(p, leftId, { end: edit + d });
    trimClip(p, rightId, { start: edit + d });
  }
  // Übergänge an diesem Schnitt bleiben nur gültig, wenn beide Hälften noch passen – das räumt commit() auf.
  return d;
}

/* ------------------------------------------------------------------ Slip */

/**
 * Slip: verschiebt den Quellausschnitt eines Clips um `delta` Timeline-Frames, Position und Länge bleiben.
 * delta > 0 zeigt späteres Material (Inhalt «rutscht» nach vorn). Nur Video/Audio.
 */
export function slipClip(p: Project, id: string, delta: number): number {
  const c = p.clips[id];
  if (!c || !isMedia(c) || locked(p, c)) return 0;
  const { low, high } = sourceHandles(c, assetDurationFrames(p.assets[c.assetId], p.fps));
  const d = Math.max(-low, Math.min(high, Math.round(delta)));
  if (d === 0 || !Number.isFinite(d)) return 0;
  c.srcIn += d * clipSpeed(c);
  return d;
}

/* ----------------------------------------------------------------- Slide */

/**
 * Slide: verschiebt den Clip um `delta` Frames; das Ende des Vorgängers und der Anfang des Nachfolgers geben
 * nach. Der Inhalt des Clips bleibt unverändert. Ohne anschliessenden Nachbarn wirkt die Seite wie ein
 * normales Verschieben in freien Raum (Lücke entsteht). Gibt die angewendete Verschiebung zurück.
 */
export function slideClip(p: Project, id: string, delta: number): number {
  const c = p.clips[id];
  if (!c || locked(p, c)) return 0;
  const { prev, next } = adjacent(p, c);
  const others = clipsOnTrack(p, c.trackId).filter((o) => o.id !== c.id);
  const before = others.filter((o) => clipEnd(o) <= c.start);
  const after = others.filter((o) => o.start >= clipEnd(c));
  const freeLeft = c.start - Math.max(0, ...before.map(clipEnd));
  // links: Vorgänger schrumpft (min. 1), Nachfolger wächst (Quellreserve links)
  const maxLeft = Math.min(
    prev ? prev.duration - 1 : freeLeft,
    next ? handleRoom(p, next).left : Infinity,
  );
  // rechts: Nachfolger schrumpft (min. 1), Vorgänger wächst (Quellreserve rechts)
  const freeRight = next ? Infinity : after.length ? Math.min(...after.map((o) => o.start)) - clipEnd(c) : Infinity;
  const maxRight = Math.min(
    next ? next.duration - 1 : freeRight,
    prev ? handleRoom(p, prev).right : Infinity,
  );
  const d = Math.max(-maxLeft, Math.min(maxRight, Math.round(delta)));
  if (d === 0 || !Number.isFinite(d)) return 0;
  if (d > 0) {
    if (next) trimClip(p, next.id, { start: next.start + d });
    c.start += d;
    if (prev) trimClip(p, prev.id, { end: clipEnd(prev) + d });
  } else {
    if (prev) trimClip(p, prev.id, { end: clipEnd(prev) + d });
    c.start += d;
    if (next) trimClip(p, next.id, { start: next.start + d });
  }
  return d;
}

/* ------------------------------------------------------- Drei-Punkt-Schnitt */

export interface ThreePointArgs {
  assetId: string;
  trackId: string;
  /** Quell-In/Out (Out exklusiv) und Timeline-In/Out (Out exklusiv); genau drei oder mehr müssen gesetzt sein */
  sourceIn?: number | null;
  sourceOut?: number | null;
  timelineIn?: number | null;
  timelineOut?: number | null;
  mode?: RangeMode;
  placement?: RangePlacement;
}

export interface ResolvedPoints {
  sourceIn: number;
  sourceOut: number;
  timelineIn: number;
  timelineOut: number;
}

const has = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);

/**
 * Berechnet den vierten Punkt aus drei gesetzten. Sind alle vier gesetzt, bestimmt der Quellbereich die Länge
 * (Timeline-Out wird ignoriert; kein Anpassen der Geschwindigkeit). Weniger als drei Punkte: null.
 * Quell-In vor 0 wird auf 0 geklemmt und verkürzt die Länge (bei Out-Vorgabe von hinten gerechnet).
 */
export function resolveThreePoint(a: Pick<ThreePointArgs, 'sourceIn' | 'sourceOut' | 'timelineIn' | 'timelineOut'>): ResolvedPoints | null {
  const si = has(a.sourceIn) ? Math.round(a.sourceIn) : null;
  const so = has(a.sourceOut) ? Math.round(a.sourceOut) : null;
  const ti = has(a.timelineIn) ? Math.round(a.timelineIn) : null;
  const to = has(a.timelineOut) ? Math.round(a.timelineOut) : null;
  const count = [si, so, ti, to].filter((v) => v !== null).length;
  if (count < 3) return null;
  if (si !== null && so !== null) {
    const len = Math.max(1, so - si);
    if (ti !== null) return { sourceIn: si, sourceOut: si + len, timelineIn: ti, timelineOut: ti + len };
    return { sourceIn: si, sourceOut: si + len, timelineIn: Math.max(0, to! - len), timelineOut: Math.max(0, to! - len) + len };
  }
  // Quelle hat nur einen Punkt, Timeline beide: Länge aus der Timeline
  const len = Math.max(1, to! - ti!);
  if (si !== null) return { sourceIn: si, sourceOut: si + len, timelineIn: ti!, timelineOut: ti! + len };
  const sin = so! - len;
  if (sin < 0) {
    const l2 = Math.max(1, so!);
    return { sourceIn: 0, sourceOut: so!, timelineIn: ti!, timelineOut: ti! + l2 };
  }
  return { sourceIn: sin, sourceOut: so!, timelineIn: ti!, timelineOut: ti! + len };
}

/** Drei-Punkt-Schnitt aus dem Quellmonitor: setzt den Clip so, wie `resolveThreePoint` die Punkte ergibt. */
export function threePointEdit(p: Project, a: ThreePointArgs): Clip | null {
  const r = resolveThreePoint(a);
  if (!r) return null;
  return addClipFromRange(p, {
    assetId: a.assetId,
    trackId: a.trackId,
    sourceInFrame: r.sourceIn,
    sourceOutFrame: r.sourceOut,
    timelineStartFrame: r.timelineIn,
    mode: a.mode,
    placement: a.placement ?? 'overwrite',
  });
}
