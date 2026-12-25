/**
 * Sequenz-Schnitte nach dem Vorbild von Premiere Pro (rein, auf `Project`; für Immer-Entwürfe gedacht).
 *
 *  Überschreiben  – Clip landet am Ziel, darunterliegendes Material wird beschnitten/ersetzt, nichts verschiebt sich.
 *  Einfügen       – an der Schnittstelle wird auf allen Spuren mit Sync-Sperre geteilt und nach hinten gerückt.
 *  Heben          – Bereich auf den Zielspuren leeren, Lücke bleibt.
 *  Extrahieren    – Bereich auf den Zielspuren entfernen und die Lücke auf allen Spuren mit Sync-Sperre schliessen.
 *  Ripple         – Trimmen/Löschen, nachfolgendes Material rückt auf allen Spuren mit Sync-Sperre mit.
 *
 * Geschlossen wird eine Lücke nur, wenn keine mitrückende Spur im Weg ist: beginnt dort im Bereich ein Clip oder würde
 * einer anstossen, bleibt alles stehen und die Funktion nennt die Spur (`blocked`). So geht der Sync nie still verloren.
 */
import { rippleGainKeys } from './automation';
import { shiftMarkers } from './markers';
import { newId } from './ids';
import { assetHasAudio, audioTrackBelow, linkedPartners, relinkAfterSplit } from './links';
import { fitsTrack, holdsPitch, isSound, isTimed, sourceIdOf, type TimedClip } from './clipKinds';
import { nestProblemOf } from './nesting';
import { addClipFromRange, assetDurationFrames, clipEnd, clipsOnTrack, createClipFromRange, setHoldPitch, sourceFrames, splitClip, trimClip, trimLimits, type RangeArgs } from './ops';
import { SPEED_MAX, SPEED_MIN, clipReverse, clipSpeed, normalizeSpeed, sourceSpan } from './clipTime';
import { adjacent, handleRoom } from './trimEdits';
import { isVisualTrack, offsetTrack, rippleTracks } from './tracks';
import type { AnimProp, Clip, Project } from './types';

const NONE: ReadonlySet<string> = new Set();
const lockedTrack = (p: Project, trackId: string) => !!p.tracks.find((t) => t.id === trackId)?.locked;
const editable = (p: Project, id: string): Clip | undefined => {
  const c = p.clips[id];
  return c && !lockedTrack(p, c.trackId) ? c : undefined;
};
const unlockedOf = (p: Project, ids: Iterable<string>) => new Set([...ids].filter((id) => p.tracks.some((t) => t.id === id && !t.locked)));

/* -------------------------------------------------------------- Teilen */

/** Clips bei `frame` teilen; Verknüpfungen trennen sich in linke und rechte Hälfte. Rückgabe: [Original, rechte Hälfte]. */
export function splitAt(p: Project, ids: Iterable<string>, frame: number): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (const id of ids) {
    const r = splitClip(p, id, frame);
    if (r) pairs.push([id, r]);
  }
  relinkAfterSplit(p, frame, pairs);
  return pairs;
}

const spanning = (p: Project, tracks: ReadonlySet<string>, frame: number, keep: ReadonlySet<string> = NONE) =>
  Object.values(p.clips).filter((c) => tracks.has(c.trackId) && !keep.has(c.id) && c.start < frame && clipEnd(c) > frame).map((c) => c.id);

/** Schnitt am Frame auf den genannten Spuren (Strg+K / Strg+Umschalt+K). */
export const addEdit = (p: Project, trackIds: Iterable<string>, frame: number) => splitAt(p, spanning(p, unlockedOf(p, trackIds), frame), frame);

/* ---------------------------------------------- Bereiche leeren, öffnen, schliessen */

/** Bereich [a, b) auf den Spuren leeren: überstehende Clips werden beschnitten, enthaltene entfernt. */
export function clearRange(p: Project, trackIds: Iterable<string>, a: number, b: number, keep: ReadonlySet<string> = NONE): void {
  if (b <= a) return;
  const on = unlockedOf(p, trackIds);
  splitAt(p, spanning(p, on, a, keep), a);
  splitAt(p, spanning(p, on, b, keep), b);
  for (const c of Object.values(p.clips)) if (on.has(c.trackId) && !keep.has(c.id) && c.start >= a && clipEnd(c) <= b) delete p.clips[c.id];
}

/** Was neben den Clips mitrückt: Marken und die Pegelautomation der mitrückenden Spuren. `delta` < 0: [from + delta, from) fällt weg. */
function shiftRest(p: Project, from: number, delta: number, tracks: ReadonlySet<string>, markersFrom = from) {
  shiftMarkers(p, markersFrom, delta);
  for (const t of p.tracks) if (tracks.has(t.id) && t.gainKeyframes) t.gainKeyframes = rippleGainKeys(t.gainKeyframes, from, delta);
}

/** Bei `at` Platz für `len` Frames schaffen: teilen und alles Folgende auf den mitrückenden Spuren nach hinten schieben. */
export function openGap(p: Project, at: number, len: number, opts: { own?: Iterable<string>; onlyOwn?: boolean; keep?: ReadonlySet<string> } = {}): void {
  if (len <= 0) return;
  const keep = opts.keep ?? NONE;
  const on = opts.onlyOwn ? unlockedOf(p, opts.own ?? []) : rippleTracks(p, opts.own);
  splitAt(p, spanning(p, on, at, keep), at);
  for (const c of Object.values(p.clips)) if (on.has(c.trackId) && !keep.has(c.id) && c.start >= at) c.start += len;
  if (!opts.onlyOwn) shiftRest(p, at, len, on);
}

/**
 * Clips, die bei einem Ripple mitrücken: alles, was auf den Spuren ab `atOf(Spur)` beginnt – und überstehende Clips, deren
 * verknüpfte Partner alle mitrücken (J-/L-Schnitt). So bleiben Bild und Ton beieinander. `stay` rückt nie mit;
 * auf den Spuren `cut` wird der Bereich herausgeschnitten, dort gibt es keine überstehenden Clips.
 */
function followers(p: Project, tracks: ReadonlySet<string>, atOf: (trackId: string) => number, stay: ReadonlySet<string> = NONE, cut: ReadonlySet<string> = NONE): Set<string> {
  const out = new Set<string>();
  const over: Clip[] = [];
  const links = new Map<string, Clip[]>();
  for (const c of Object.values(p.clips)) {
    if (c.link) (links.get(c.link) ?? links.set(c.link, []).get(c.link)!).push(c);
    if (!tracks.has(c.trackId) || stay.has(c.id)) continue;
    const at = atOf(c.trackId);
    if (c.start >= at) out.add(c.id);
    else if (c.link && clipEnd(c) > at && !cut.has(c.trackId)) over.push(c);
  }
  const base = new Set(out);
  for (const c of over) {
    const partners = links.get(c.link!)!.filter((o) => o.id !== c.id);
    if (partners.length && partners.every((o) => base.has(o.id))) out.add(c.id);
  }
  return out;
}

/**
 * Lässt sich auf jeder Spur der Bereich [atOf − len, atOf) schliessen? `ids` = Clips, die nachrücken; `blocked` = erste Spur, die es verhindert: dort beginnt im
 * Bereich ein Clip, ein nachrückender würde anstossen, oder ein überstehender Clip verlöre den Sync zu seinem Partner.
 * Durchlaufende Clips (Musik, Hintergrund) stören nicht.
 */
function planClose(p: Project, atOf: (trackId: string) => number, len: number, tracks: ReadonlySet<string>, opts: { cut?: ReadonlySet<string>; keep?: ReadonlySet<string> } = {}): { blocked: string | null; ids: Set<string> } {
  const cut = opts.cut ?? NONE;
  const keep = opts.keep ?? NONE;
  const ids = followers(p, tracks, atOf, keep, cut);
  const moves = (o: Clip) => ids.has(o.id) || (cut.has(o.trackId) && o.start < atOf(o.trackId) && clipEnd(o) > atOf(o.trackId));
  const edge = new Map<string, { first: number; end: number }>();
  let blocked: string | null = null;
  for (const c of Object.values(p.clips)) {
    if (!tracks.has(c.trackId) || cut.has(c.trackId) || keep.has(c.id)) continue;
    const e = edge.get(c.trackId) ?? edge.set(c.trackId, { first: Infinity, end: 0 }).get(c.trackId)!;
    if (ids.has(c.id)) {
      e.first = Math.min(e.first, c.start);
      continue;
    }
    e.end = Math.max(e.end, clipEnd(c));
    const at = atOf(c.trackId);
    if (c.start >= at - len || (c.link && clipEnd(c) > at && linkedPartners(p, c.id).some(moves))) blocked ??= c.trackId;
  }
  for (const [id, e] of edge) if (e.first - len < e.end) blocked ??= id;
  return { blocked, ids };
}

/** `tracks`: Spuren, die mitrücken; null = nur die Clips (Umordnen innerhalb der Spur, der Rest der Sequenz bleibt stehen) */
function shiftLeft(p: Project, a: number, b: number, ids: Iterable<string>, tracks: ReadonlySet<string> | null) {
  for (const id of ids) p.clips[id].start -= b - a;
  if (tracks) shiftRest(p, b, a - b, tracks);
}

export interface RippleResult {
  ok: boolean;
  /** Spur, die das Nachrücken verhindert hat */
  blocked?: string;
}

/** Heben: Bereich auf den Zielspuren leeren, die Lücke bleibt. */
export function liftRange(p: Project, a: number, b: number, targets: Iterable<string>): boolean {
  const on = unlockedOf(p, targets);
  const hit = Object.values(p.clips).some((c) => on.has(c.trackId) && c.start < b && clipEnd(c) > a);
  if (!hit) return false;
  clearRange(p, on, a, b);
  return true;
}

/** Extrahieren: Bereich auf den Zielspuren entfernen und Lücke schliessen. Bei `blocked` bleibt das Projekt unverändert. */
export function extractRange(p: Project, a: number, b: number, targets: Iterable<string>): RippleResult {
  if (b <= a) return { ok: false };
  const own = unlockedOf(p, targets);
  if (!own.size) return { ok: false };
  const all = rippleTracks(p, own);
  const { blocked } = planClose(p, () => b, b - a, all, { cut: own });
  if (blocked) return { ok: false, blocked };
  clearRange(p, own, a, b);
  shiftLeft(p, a, b, followers(p, all, () => b), all);
  return { ok: true };
}

/** Lücke auf einer Spur um `frame` herum: [a, b) oder null (kein Clip dahinter bzw. Clip an der Stelle). */
export function gapAt(p: Project, trackId: string, frame: number): { start: number; end: number } | null {
  let start = 0;
  let end = Infinity;
  for (const c of clipsOnTrack(p, trackId)) {
    if (c.start <= frame && frame < clipEnd(c)) return null;
    if (clipEnd(c) <= frame) start = Math.max(start, clipEnd(c));
    else end = Math.min(end, c.start);
  }
  return Number.isFinite(end) && end > start ? { start, end } : null;
}

/** Lücke auf einer Spur schliessen (Ripple über alle Spuren mit Sync-Sperre). */
export function closeTrackGap(p: Project, trackId: string, frame: number): RippleResult {
  const g = gapAt(p, trackId, frame);
  if (!g || lockedTrack(p, trackId)) return { ok: false };
  const tracks = rippleTracks(p, [trackId]);
  const { blocked, ids } = planClose(p, () => g.end, g.end - g.start, tracks);
  if (blocked) return { ok: false, blocked };
  shiftLeft(p, g.start, g.end, ids, tracks);
  return { ok: true };
}

/** Alle Stellen schliessen, an denen auf keiner mitrückenden Spur etwas liegt. Gibt die Anzahl geschlossener Lücken zurück. */
export function closeAllGaps(p: Project): number {
  const on = rippleTracks(p);
  const clips = Object.values(p.clips).filter((c) => on.has(c.trackId)).map((c) => [c.start, clipEnd(c)] as const).sort((x, y) => x[0] - y[0]);
  const gaps: Array<[number, number]> = [];
  let cursor = 0;
  for (const [s, e] of clips) {
    if (s > cursor) gaps.push([cursor, s]);
    cursor = Math.max(cursor, e);
  }
  for (const [a, b] of gaps.reverse()) shiftLeft(p, a, b, followers(p, on, () => b), on);
  return gaps.length;
}

/* ------------------------------------------------------- Ripple-Löschen */

interface Span {
  a: number;
  b: number;
  tracks: Set<string>;
}

/**
 * Clips löschen und die Lücken schliessen (Umschalt+Entf). Verknüpfte Clips zählen als Einheit: geschlossen wird ihr
 * gemeinsamer Bereich (bei J-/L-Schnitten bleibt der Rest stehen). Verhindert eine Spur das Nachrücken, wird nur gelöscht.
 */
export function rippleDeleteClips(p: Project, ids: readonly string[]): { removed: number; blocked: string | null } {
  const del = ids.map((id) => editable(p, id)).filter((c): c is Clip => !!c);
  if (!del.length) return { removed: 0, blocked: null };
  const units = new Map<string, Clip[]>();
  for (const c of del) (units.get(c.link ?? c.id) ?? units.set(c.link ?? c.id, []).get(c.link ?? c.id)!).push(c);
  const spans: Span[] = [];
  for (const u of units.values()) {
    const a = Math.max(...u.map((c) => c.start));
    const b = Math.min(...u.map(clipEnd));
    if (b > a) spans.push({ a, b, tracks: new Set(u.map((c) => c.trackId)) });
    else for (const c of u) spans.push({ a: c.start, b: clipEnd(c), tracks: new Set([c.trackId]) });
  }
  for (const c of del) delete p.clips[c.id];
  // überlappende Bereiche zusammenfassen, von rechts nach links schliessen
  spans.sort((x, y) => x.a - y.a);
  const merged: { a: number; b: number; parts: Span[] }[] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.a < last.b) {
      last.b = Math.max(last.b, s.b);
      last.parts.push(s);
    } else merged.push({ a: s.a, b: s.b, parts: [s] });
  }
  let blocked: string | null = null;
  const tryClose = (a: number, b: number, own: Iterable<string>) => {
    const tracks = rippleTracks(p, own);
    const { blocked: by, ids: later } = planClose(p, () => b, b - a, tracks);
    if (!by) shiftLeft(p, a, b, later, tracks);
    return by;
  };
  for (const m of merged.reverse()) {
    const by = tryClose(m.a, m.b, m.parts.flatMap((s) => [...s.tracks]));
    if (!by) continue;
    if (m.parts.length === 1) {
      blocked ??= by;
      continue;
    }
    // gemeinsam geht es nicht: längsten Teil einzeln versuchen
    const part = [...m.parts].sort((x, y) => y.b - y.a - (x.b - x.a))[0];
    const by2 = tryClose(part.a, part.b, part.tracks);
    if (by2) blocked ??= by2;
  }
  return { removed: del.length, blocked };
}

/* ----------------------------------------------------- Setzen von Clips */

export interface Placement {
  mode: 'overwrite' | 'insert';
  /** Einfügen nur auf den Zielspuren (Umordnen mit Strg+Alt) statt auf allen Spuren mit Sync-Sperre */
  onlyDest?: boolean;
}

/** Passen die Clips auf ihre Spuren, sind diese offen und überlappen sich die Clips nicht gegenseitig? */
export function canPlaceAll(p: Project, clips: readonly (Pick<Clip, 'kind' | 'trackId' | 'start' | 'duration'> & { sound?: boolean })[]): boolean {
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const t = p.tracks.find((x) => x.id === c.trackId);
    if (!t || t.locked || c.start < 0 || !fitsTrack(t.kind, c)) return false;
    for (let k = i + 1; k < clips.length; k++) {
      const o = clips[k];
      if (o.trackId === c.trackId && o.start < c.start + c.duration && c.start < o.start + o.duration) return false;
    }
  }
  return true;
}

/** Neue bzw. herausgenommene Clips an ihre (schon gesetzten) Positionen legen. false = unzulässig, Projekt unverändert. */
export function placeNew(p: Project, clips: Clip[], how: Placement): boolean {
  if (!clips.length || !canPlaceAll(p, clips) || nestProblemOf(p, clips)) return false;
  if (how.mode === 'insert') {
    const at = Math.min(...clips.map((c) => c.start));
    const end = Math.max(...clips.map(clipEnd));
    openGap(p, at, end - at, { own: clips.map((c) => c.trackId), onlyOwn: how.onlyDest });
  } else for (const c of clips) clearRange(p, [c.trackId], c.start, clipEnd(c));
  for (const c of clips) p.clips[c.id] = c;
  return true;
}

export interface SeqMove {
  id: string;
  start: number;
  trackId: string;
}

/**
 * Clips verschieben. `closeOrigin`: Ursprungslücke schliessen (Strg beim Anfassen), sofern keine Spur im Weg ist.
 */
export function moveClipsTo(p: Project, moves: readonly SeqMove[], how: Placement & { closeOrigin?: boolean }): boolean {
  const list = moves.map((m) => ({ m, c: editable(p, m.id) })).filter((x): x is { m: SeqMove; c: Clip } => !!x.c);
  if (list.length !== moves.length || !list.length) return false;
  if (!canPlaceAll(p, list.map(({ m, c }) => ({ kind: c.kind, sound: isSound(c), trackId: m.trackId, start: m.start, duration: c.duration })))) return false;
  if (list.every(({ m, c }) => m.start === c.start && m.trackId === c.trackId)) return false;
  const origins = list.map(({ c }) => ({ a: c.start, b: clipEnd(c), tracks: new Set([c.trackId]) }));
  for (const { c } of list) delete p.clips[c.id];
  let shift = 0;
  if (how.closeOrigin) {
    const at = Math.min(...moves.map((m) => m.start));
    const a = Math.min(...origins.map((o) => o.a));
    const b = Math.max(...origins.map((o) => o.b));
    const all = how.onlyDest ? unlockedOf(p, origins.flatMap((o) => [...o.tracks])) : rippleTracks(p, origins.flatMap((o) => [...o.tracks]));
    const plan = planClose(p, () => b, b - a, all);
    if (!plan.blocked) {
      shiftLeft(p, a, b, plan.ids, how.onlyDest ? null : all);
      if (at >= b) shift = a - b;
      else if (at > a) shift = a - at;
    }
  }
  for (const { m, c } of list) {
    c.start = m.start + shift;
    c.trackId = m.trackId;
  }
  return placeNew(p, list.map((x) => x.c), how);
}

/** Tiefe Kopie mit neuer Kennung */
export function cloneClip(c: Clip): Clip {
  const n: Clip = JSON.parse(JSON.stringify(c));
  n.id = newId('clip');
  return n;
}

/** Kopien an neue Positionen legen (Alt-Ziehen, Einfügen aus der Zwischenablage). Gibt die neuen IDs zurück ([] = unzulässig). */
export function placeCopies(p: Project, items: readonly { clip: Clip; start: number; trackId: string }[], how: Placement): string[] {
  const copies = items.map(({ clip, start, trackId }) => Object.assign(cloneClip(clip), { start, trackId }));
  // Verknüpfung/Gruppe nur innerhalb der Kopien weiterführen, mit neuer Kennung (das Original kann inzwischen fehlen)
  for (const key of ['link', 'group'] as const) {
    const map = new Map<string, string>();
    for (const n of copies) if (n[key]) n[key] = map.get(n[key]!) ?? (map.set(n[key]!, newId(key)), map.get(n[key]!));
  }
  return placeNew(p, copies, how) ? copies.map((c) => c.id) : [];
}

/* ------------------------------------------------ Schnitt aus der Quelle */

export interface SourceEdit {
  assetId: string;
  /** Quellbereich, Out exklusiv; null = Anfang/Ende */
  sourceIn: number | null;
  sourceOut: number | null;
  at: number;
  /** Zielspuren; null = diesen Teil nicht übernehmen */
  videoTrack: string | null;
  audioTrack: string | null;
}

/** Bild- und Ton-Clip eines Quellbereichs bauen (verknüpft), ohne sie zu setzen. */
export function buildFromSource(p: Project, e: SourceEdit): Clip[] {
  const asset = p.assets[e.assetId];
  if (!asset) return [];
  const out: Clip[] = [];
  const make = (trackId: string, mode: 'video' | 'audio' | 'both') => {
    const c = createClipFromRange(p, { assetId: e.assetId, sourceInFrame: e.sourceIn, sourceOutFrame: e.sourceOut, trackId, timelineStartFrame: e.at, mode });
    if (c) {
      c.start = Math.max(0, Math.round(e.at));
      out.push(c);
    }
  };
  if (asset.kind === 'audio') {
    if (e.audioTrack) make(e.audioTrack, 'audio');
  } else if (asset.kind === 'image') {
    if (e.videoTrack) make(e.videoTrack, 'both');
  } else {
    if (e.videoTrack) make(e.videoTrack, 'video');
    if (e.audioTrack && asset.audio !== false) make(e.audioTrack, 'audio');
  }
  if (out.length === 2) {
    const link = newId('link');
    for (const c of out) c.link = link;
  }
  return out;
}

export function editFromSource(p: Project, e: SourceEdit, how: Placement): Clip[] {
  const clips = buildFromSource(p, e);
  return clips.length && placeNew(p, clips, how) ? clips : [];
}

/**
 * Video samt Ton als verknüpftes Paar setzen. `free` weicht auf freie Stellen aus (Knopf «+» im Media-Bin), sonst wie
 * `editFromSource` mit der ersten offenen Tonspur unter der Bildspur. Gibt den Bild-Clip (bzw. den einzigen Clip) zurück.
 */
export function addVideoWithAudio(p: Project, a: RangeArgs): Clip | null {
  const asset = p.assets[a.assetId];
  const track = p.tracks.find((t) => t.id === a.trackId);
  if (!asset || !track || track.locked) return null;
  const pair = (a.mode ?? 'both') === 'both' && isVisualTrack(track.kind) && assetHasAudio(asset);
  if (!pair) return addClipFromRange(p, asset.kind === 'video' && isVisualTrack(track.kind) ? { ...a, mode: 'video' } : a);
  const placement = a.placement ?? 'free';
  if (placement !== 'free') {
    const audioTrack = audioTrackBelow(p, a.trackId, a.timelineStartFrame, 1, false);
    return editFromSource(p, { assetId: a.assetId, sourceIn: a.sourceInFrame, sourceOut: a.sourceOutFrame, at: a.timelineStartFrame, videoTrack: a.trackId, audioTrack }, { mode: placement })[0] ?? null;
  }
  const video = addClipFromRange(p, { ...a, mode: 'video', placement: 'free' });
  if (!video) return null;
  const audio = addClipFromRange(p, { ...a, trackId: audioTrackBelow(p, a.trackId, video.start, video.duration, true), mode: 'audio', placement: 'free', timelineStartFrame: video.start });
  if (audio) video.link = audio.link = newId('link');
  return video;
}

/**
 * Inhalt eines Clips ersetzen (Alt+Ziehen aus Medien/Quelle): Position, Länge, Bewegung, Farbe und Pegel bleiben. Verknüpfter
 * Ton wird mit ersetzt, wenn die neue Quelle Ton hat. Reicht das neue Material nicht, wird der Clip kürzer.
 */
export function replaceClip(p: Project, id: string, assetId: string, srcIn: number, links = true): boolean {
  const asset = p.assets[assetId];
  const first = p.clips[id];
  if (!asset || !first) return false;
  const name = asset.name.replace(/\.[^.]+$/, '');
  const af = assetDurationFrames(asset, p.fps);
  const swap = (c: Clip | undefined): boolean => {
    if (!c || !('assetId' in c)) return false;
    const sound = c.kind === 'audio';
    if (sound ? !(asset.kind === 'audio' || assetHasAudio(asset)) : asset.kind === 'audio') return false;
    // Lage gegenüber dem angefassten Clip halten (J-/L-Schnitt)
    const at = asset.kind === 'image' ? 0 : Math.max(0, srcIn + (c.start - first.start) * clipSpeed(c));
    if (af !== null && asset.kind !== 'image') {
      if (at >= af - 1) return false;
      c.duration = Math.max(1, Math.min(c.duration, Math.floor((af - at) / clipSpeed(c) + 1e-6)));
    }
    Object.assign(c, { assetId, srcIn: at, name, kind: sound ? 'audio' : asset.kind === 'image' ? 'image' : 'video' });
    c.fadeIn = Math.min(c.fadeIn, c.duration);
    c.fadeOut = Math.min(c.fadeOut, c.duration);
    return true;
  };
  const partners = links ? linkedPartners(p, id) : [];
  if (!swap(editable(p, id))) return false;
  for (const o of partners) if (!swap(editable(p, o.id))) delete p.clips[o.id]?.link;
  return true;
}

/* ----------------------------------------------- Kanten: Trimmen, Ripple, Rollen */

export interface EdgeRef {
  id: string;
  side: 'l' | 'r';
}
const edgeFrame = (c: Clip, side: 'l' | 'r') => (side === 'l' ? c.start : clipEnd(c));

/** Kante samt gleich liegender Kanten verknüpfter Clips (Bild und Ton werden gemeinsam geschnitten). */
export function linkedEdges(p: Project, e: EdgeRef, links = true): EdgeRef[] {
  const c = p.clips[e.id];
  if (!c) return [];
  const f = edgeFrame(c, e.side);
  const out: EdgeRef[] = [e];
  if (links) for (const o of linkedPartners(p, e.id)) if (edgeFrame(o, e.side) === f && !lockedTrack(p, o.trackId)) out.push({ id: o.id, side: e.side });
  return out;
}

/**
 * Kanten fürs Ripple: liegt die Kante des verknüpften Partners woanders (J-/L-Schnitt), wird sie mitgeschnitten. Der
 * Versatz bleibt so erhalten und das Paar synchron. Gilt nur für einfache Paare aus einem Bild- und einem Ton-Clip.
 */
export function rippleUnit(p: Project, edges: readonly EdgeRef[]): EdgeRef[] {
  const out = [...edges];
  for (const e of edges) {
    const partners = linkedPartners(p, e.id);
    const c = p.clips[e.id];
    if (partners.length !== 1 || !c) continue;
    const o = partners[0];
    if (o.trackId === c.trackId || lockedTrack(p, o.trackId) || o.start >= clipEnd(c) || clipEnd(o) <= c.start) continue;
    if (!out.some((x) => x.id === o.id || p.clips[x.id]?.trackId === o.trackId)) out.push({ id: o.id, side: e.side });
  }
  return out;
}

const clampInt = (v: number, lo: number, hi: number) => {
  const r = Math.max(lo, Math.min(hi, Math.round(v)));
  return Number.isFinite(r) ? (r === 0 ? 0 : r) : 0;
};
const edgesOf = (p: Project, edges: readonly EdgeRef[]) => edges.map((e) => ({ e, c: editable(p, e.id) })).filter((x): x is { e: EdgeRef; c: Clip } => !!x.c);

/** Normales Trimmen (rot): Kante(n) um `delta` verschieben, Nachbarn begrenzen, entstehende Lücken bleiben. */
export function trimEdges(p: Project, edges: readonly EdgeRef[], delta: number): number {
  const list = edgesOf(p, edges);
  if (!list.length) return 0;
  let lo = -Infinity;
  let hi = Infinity;
  for (const { e, c } of list) {
    const lim = trimLimits(p, c);
    if (e.side === 'l') {
      lo = Math.max(lo, lim.minStart - c.start);
      hi = Math.min(hi, c.duration - 1);
    } else {
      lo = Math.max(lo, 1 - c.duration);
      hi = Math.min(hi, lim.maxEnd - clipEnd(c));
    }
  }
  const d = clampInt(delta, lo, hi);
  if (d) for (const { e, c } of list) trimClip(p, c.id, e.side === 'l' ? { start: c.start + d } : { end: clipEnd(c) + d });
  return d;
}

/**
 * Ripple-Trimmen (gelb): der Clip wird an der Kante länger/kürzer, alles Folgende rückt auf den Spuren mit Sync-Sperre mit.
 * `delta` = Bewegung der Kante (rechts positiv). An der linken Kante bleibt der Clip-Anfang stehen.
 */
export function rippleEdges(p: Project, edges: readonly EdgeRef[], delta: number): number {
  const list = edgesOf(p, edges);
  if (!list.length) return 0;
  const side = list[0].e.side;
  if (list.some((x) => x.e.side !== side)) return 0;
  let lo = -Infinity;
  let hi = Infinity;
  for (const { c } of list) {
    const room = handleRoom(p, c);
    if (side === 'l') {
      lo = Math.max(lo, -room.left);
      hi = Math.min(hi, c.duration - 1);
    } else {
      lo = Math.max(lo, 1 - c.duration);
      hi = Math.min(hi, room.right);
    }
  }
  const own = new Map(list.map(({ c }) => [c.trackId, c]));
  // Bezugspunkt für Spuren ohne eigenen Schnitt: bei versetzten Kanten der, der mit den geschnittenen Spuren zusammenpasst
  const ref = (side === 'r' ? Math.min : Math.max)(...list.map(({ c }) => edgeFrame(c, side)));
  const tracks = rippleTracks(p, own.keys());
  const own2 = list.map((x) => x.c.id);
  const later = followers(p, tracks, (t) => (own.has(t) ? clipEnd(own.get(t)!) : side === 'r' ? ref : ref + 1), new Set(own2));
  // Wie weit dürfen die Folgeclips nach links? (Spuren ohne eigenen Schnitt können anstossen)
  let maxLeft = Infinity;
  for (const tid of tracks) {
    if (own.has(tid)) continue;
    let first = Infinity;
    let end = 0;
    for (const c of Object.values(p.clips)) {
      if (c.trackId !== tid) continue;
      if (later.has(c.id)) first = Math.min(first, c.start);
      else end = Math.max(end, clipEnd(c));
    }
    maxLeft = Math.min(maxLeft, first - end);
  }
  // Verschiebung der Folgeclips: rechts = delta, links = −delta
  if (side === 'r') lo = Math.max(lo, -maxLeft);
  else hi = Math.min(hi, maxLeft);
  const d = clampInt(delta, lo, hi);
  if (!d) return 0;
  const shift = side === 'r' ? d : -d;
  const move = () => {
    for (const id of later) p.clips[id].start += shift;
    if (side === 'l') for (const id of own2) p.clips[id].start += shift;
  };
  const trim = () => {
    for (const id of own2) {
      const c = p.clips[id];
      trimClip(p, id, side === 'l' ? { start: c.start + d } : { end: clipEnd(c) + d });
    }
  };
  if (shift > 0) {
    move();
    trim();
  } else {
    trim();
    move();
  }
  // Marken: im weggeschnittenen Stück fallen sie auf die Schnittstelle, dahinter rücken sie mit
  shiftRest(p, side === 'l' && d > 0 ? ref + d : ref, shift, tracks, side === 'r' ? ref : d > 0 ? ref + d : ref + 1);
  return d;
}

/** Rollen (rot, beide Seiten): Schnittpunkt zwischen zwei anliegenden Clips verschieben; Kanten ohne Nachbar werden getrimmt. */
export function rollEdges(p: Project, edges: readonly EdgeRef[], delta: number): number {
  const list = edgesOf(p, edges);
  if (!list.length) return 0;
  const pairs: { l: Clip; r: Clip }[] = [];
  const singles: EdgeRef[] = [];
  let lo = -Infinity;
  let hi = Infinity;
  for (const { e, c } of list) {
    const nb = adjacent(p, c)[e.side === 'l' ? 'prev' : 'next'];
    if (!nb) {
      singles.push(e);
      const lim = trimLimits(p, c);
      lo = Math.max(lo, e.side === 'l' ? lim.minStart - c.start : 1 - c.duration);
      hi = Math.min(hi, e.side === 'l' ? c.duration - 1 : lim.maxEnd - clipEnd(c));
      continue;
    }
    const [l, r] = e.side === 'l' ? [nb, c] : [c, nb];
    pairs.push({ l, r });
    lo = Math.max(lo, -Math.min(handleRoom(p, r).left, l.duration - 1));
    hi = Math.min(hi, Math.min(handleRoom(p, l).right, r.duration - 1));
  }
  if (!pairs.length) return 0;
  const d = clampInt(delta, lo, hi);
  if (!d) return 0;
  for (const { l, r } of pairs) {
    const cut = r.start;
    if (d > 0) {
      trimClip(p, r.id, { start: cut + d });
      trimClip(p, l.id, { end: cut + d });
    } else {
      trimClip(p, l.id, { end: cut + d });
      trimClip(p, r.id, { start: cut + d });
    }
  }
  if (singles.length) trimEdges(p, singles, d);
  return d;
}

/** Tempo dehnen: Kante ziehen ändert die Dauer bei gleichem Quellbereich, also das Tempo. Titel/Bilder werden normal getrimmt. */
export function stretchEdges(p: Project, edges: readonly EdgeRef[], delta: number): number {
  const list = edgesOf(p, edges);
  if (!list.length) return 0;
  let lo = -Infinity;
  let hi = Infinity;
  for (const { e, c } of list) {
    const others = clipsOnTrack(p, c.trackId).filter((o) => o.id !== c.id);
    const minStart = Math.max(0, ...others.filter((o) => clipEnd(o) <= c.start).map(clipEnd));
    const maxEnd = Math.min(Infinity, ...others.filter((o) => o.start >= clipEnd(c)).map((o) => o.start));
    let dMin = 1;
    let dMax = Infinity;
    if (isTimed(c)) {
      const span = sourceSpan(c);
      dMin = Math.max(1, Math.ceil(span / SPEED_MAX - 1e-6));
      dMax = Math.max(1, Math.floor(span / SPEED_MIN + 1e-6));
    }
    if (e.side === 'l') {
      lo = Math.max(lo, minStart - c.start, c.duration - dMax);
      hi = Math.min(hi, c.duration - dMin);
    } else {
      lo = Math.max(lo, dMin - c.duration);
      hi = Math.min(hi, maxEnd - clipEnd(c), dMax - c.duration);
    }
  }
  const d = clampInt(delta, lo, hi);
  if (!d) return 0;
  for (const { e, c } of list) {
    if (!isTimed(c)) {
      trimClip(p, c.id, e.side === 'l' ? { start: c.start + d } : { end: clipEnd(c) + d });
      continue;
    }
    const span = sourceSpan(c);
    const dur = e.side === 'l' ? c.duration - d : c.duration + d;
    if (e.side === 'l') c.start += d;
    setSpeedFor(p, c, span, dur);
  }
  return d;
}

/** Tempo so setzen, dass `span` Quellframes in `dur` Timeline-Frames laufen (gerundet, ohne über das Medienende zu lesen). */
function setSpeedFor(p: Project, c: TimedClip, span: number, dur: number, speed = span / dur) {
  c.duration = dur;
  c.speed = normalizeSpeed(speed);
  const af = sourceFrames(p, c);
  if (af !== null && c.srcIn + dur * c.speed > af + 1e-6) c.srcIn = Math.max(0, af - dur * c.speed);
  c.fadeIn = Math.min(c.fadeIn, dur);
  c.fadeOut = Math.min(c.fadeOut, dur);
}

/**
 * Geschwindigkeit/Dauer (Strg+R): Tempo der Clips setzen. Mit `ripple` rückt nachfolgendes Material mit (länger oder
 * kürzer); ohne `ripple` begrenzt der nächste Clip die Länge, der Quellausschnitt wird dann kürzer.
 */
export function setSpeed(p: Project, ids: readonly string[], speed: number, opts: { ripple?: boolean; reverse?: boolean; holdPitch?: boolean } = {}): { changed: number; clamped: boolean; blocked: string | null } {
  const next = normalizeSpeed(speed);
  const list = ids.map((id) => editable(p, id)).filter((c): c is TimedClip => !!c && isTimed(c));
  const res = { changed: 0, clamped: false, blocked: null as string | null };
  // Verknüpfte Clips gleichen Tempos als Einheit, von rechts nach links (Ripple verschiebt nur Späteres)
  const units = new Map<string, TimedClip[]>();
  for (const c of list) {
    const key = c.link ? `${c.link}|${clipSpeed(c)}` : c.id;
    (units.get(key) ?? units.set(key, []).get(key)!).push(c);
  }
  for (const u of [...units.values()].sort((x, y) => y[0].start - x[0].start)) {
    const touched = new Set<string>();
    for (const c of u) if (opts.reverse !== undefined && clipReverse(c) !== opts.reverse) {
      c.reverse = opts.reverse;
      touched.add(c.id);
    }
    if (opts.holdPitch !== undefined) for (const c of u) if (setHoldPitch(p, c.id, opts.holdPitch)) touched.add(c.id);
    const factor = clipSpeed(u[0]) / next;
    if (u.some((c) => clipSpeed(c) !== next)) {
      if (!(opts.ripple && speedWithRipple(p, u, factor, res))) speedInPlace(p, u, next, res);
      for (const c of u) touched.add(c.id);
    }
    res.changed += touched.size;
  }
  return res;
}

/** Einheit um ihren Anfang strecken/stauchen, Folgendes rückt mit. false = eine Spur ist im Weg (nichts geändert). */
function speedWithRipple(p: Project, u: TimedClip[], factor: number, res: { blocked: string | null }): boolean {
  const t0 = Math.min(...u.map((c) => c.start));
  const scaled = (f: number) => t0 + Math.round((f - t0) * factor);
  const plan = u.map((c) => ({ c, span: sourceSpan(c), start: scaled(c.start), end: Math.max(scaled(c.start) + 1, scaled(clipEnd(c))) }));
  const ends = new Map<string, { was: number; now: number }>();
  for (const x of plan.sort((l, r) => l.c.start - r.c.start)) {
    // sehr kurze Teile können auf denselben Frame fallen: hintereinander legen
    x.start = Math.max(x.start, ends.get(x.c.trackId)?.now ?? 0);
    x.end = Math.max(x.end, x.start + 1);
    const e = ends.get(x.c.trackId) ?? ends.set(x.c.trackId, { was: 0, now: 0 }).get(x.c.trackId)!;
    e.was = Math.max(e.was, clipEnd(x.c));
    e.now = Math.max(e.now, x.end);
  }
  const end = Math.max(...[...ends.values()].map((e) => e.was));
  const diff = Math.max(...[...ends.values()].map((e) => e.now - e.was));
  const own = new Set(u.map((c) => c.id));
  // Liegt fremdes Material zwischen den Teilen der Einheit, lässt sie sich nicht als Ganzes strecken
  if (plan.some((x) => plan.some((y) => y.c.trackId === x.c.trackId && y.c.start > x.c.start && clipsOnTrack(p, x.c.trackId).some((o) => !own.has(o.id) && o.start >= clipEnd(x.c) && clipEnd(o) <= y.c.start)))) return false;
  // J-/L-Schnitt schneller: rückt ein Anfang in den Vorgänger, wird vorn gekürzt statt überlappt (Bild und Ton bleiben synchron)
  const heads = plan.map((x) => {
    const before = Math.max(0, ...clipsOnTrack(p, x.c.trackId).filter((o) => !own.has(o.id) && clipEnd(o) <= x.c.start).map(clipEnd));
    return Math.max(0, before - x.start);
  });
  if (plan.some((x, i) => heads[i] >= x.end - x.start)) return false;
  const tracks = rippleTracks(p, ends.keys());
  const { blocked, ids: later } = planClose(p, (t) => ends.get(t)?.was ?? end, Math.max(0, -diff), tracks, { keep: own });
  if (diff < 0 && blocked) {
    res.blocked ??= blocked;
    return false;
  }
  for (const id of later) p.clips[id].start += diff;
  shiftRest(p, end, diff, tracks);
  plan.forEach((x, i) => {
    x.c.start = x.start;
    setSpeedFor(p, x.c, x.span, x.end - x.start);
    if (heads[i]) trimClip(p, x.c.id, { start: x.start + heads[i] });
  });
  return true;
}

/** Anfänge bleiben stehen; der nächste Clip begrenzt die Länge – für Bild und Ton gleich, damit das Paar gleich lang bleibt. */
function speedInPlace(p: Project, u: TimedClip[], next: number, res: { clamped: boolean }) {
  let room = Infinity;
  for (const c of u) for (const o of clipsOnTrack(p, c.trackId)) if (o.id !== c.id && o.start >= clipEnd(c)) room = Math.min(room, o.start - c.start);
  for (const c of u) {
    const span = sourceSpan(c);
    const want = Math.max(1, Math.round(span / next));
    const dur = Math.min(want, Math.max(c.duration, room));
    if (dur < want) {
      res.clamped = true;
      if (clipReverse(c)) c.srcIn += span - dur * next; // rückwärts liegt der Clip-Anfang am oberen Quellende
      setSpeedFor(p, c, dur * next, dur, next);
    } else setSpeedFor(p, c, span, dur);
  }
}

/* ------------------------------------------------- Slip / Slide im Verbund */

/** Slip mehrerer (verknüpfter) Clips um denselben Wert; der engste begrenzt. */
export function slipClips(p: Project, ids: readonly string[], delta: number): number {
  const list = ids.map((id) => editable(p, id)).filter((c): c is TimedClip => !!c && isTimed(c));
  if (!list.length) return 0;
  let lo = -Infinity;
  let hi = Infinity;
  for (const c of list) {
    const r = handleRoom(p, c);
    // handleRoom ist richtungsbereinigt; für den Quellausschnitt zählt unten/oben
    const [low, high] = clipReverse(c) ? [r.right, r.left] : [r.left, r.right];
    lo = Math.max(lo, -low);
    hi = Math.min(hi, high);
  }
  const d = clampInt(delta, lo, hi);
  if (d) for (const c of list) c.srcIn = Math.max(0, c.srcIn + d * clipSpeed(c));
  return d;
}

/** Slide mehrerer (verknüpfter) Clips: Nachbarn auf jeder Spur geben gemeinsam nach. */
export function slideClips(p: Project, ids: readonly string[], delta: number): number {
  const list = ids.map((id) => editable(p, id)).filter((c): c is Clip => !!c);
  if (!list.length) return 0;
  let lo = -Infinity;
  let hi = Infinity;
  const plan = list.map((c) => {
    const { prev, next } = adjacent(p, c);
    const others = clipsOnTrack(p, c.trackId).filter((o) => o.id !== c.id);
    const freeLeft = c.start - Math.max(0, ...others.filter((o) => clipEnd(o) <= c.start).map(clipEnd));
    const freeRight = Math.min(Infinity, ...others.filter((o) => o.start >= clipEnd(c)).map((o) => o.start)) - clipEnd(c);
    lo = Math.max(lo, -Math.min(prev ? prev.duration - 1 : freeLeft, next ? handleRoom(p, next).left : Infinity));
    hi = Math.min(hi, Math.min(next ? next.duration - 1 : freeRight, prev ? handleRoom(p, prev).right : Infinity));
    return { c, prev, next };
  });
  const d = clampInt(delta, lo, hi);
  if (!d) return 0;
  for (const { c, prev, next } of plan) {
    if (d > 0) {
      if (next) trimClip(p, next.id, { start: next.start + d });
      c.start += d;
      if (prev) trimClip(p, prev.id, { end: clipEnd(prev) + d });
    } else {
      if (prev) trimClip(p, prev.id, { end: clipEnd(prev) + d });
      c.start += d;
      if (next) trimClip(p, next.id, { start: next.start + d });
    }
  }
  return d;
}

/* -------------------------------------------------- Schnittpunkte und Playhead */

/** Schnittpunkte (Clip-Anfänge und -Enden) auf den Spuren, sortiert. */
export function editPointsOn(p: Project, trackIds: Iterable<string>): number[] {
  const on = new Set(trackIds);
  const s = new Set<number>();
  for (const c of Object.values(p.clips)) if (on.has(c.trackId)) {
    s.add(c.start);
    s.add(clipEnd(c));
  }
  return [...s].sort((a, b) => a - b);
}

/** Bereich zwischen Playhead und vorigem/nächstem Schnitt auf den Zielspuren (Q / W); null = kein Schnitt in der Richtung. */
export function rangeToEdit(p: Project, frame: number, dir: 'prev' | 'next', targets: Iterable<string>): { a: number; b: number } | null {
  const pts = editPointsOn(p, targets);
  if (dir === 'prev') {
    const a = [...pts].reverse().find((x) => x < frame);
    return a === undefined ? null : { a, b: frame };
  }
  const b = pts.find((x) => x > frame);
  return b === undefined ? null : { a: frame, b };
}

/** Nächstgelegener Schnittpunkt zum Playhead auf den Zielspuren als Kante (linker Clip bevorzugt für «r»). */
export function nearestEdge(p: Project, frame: number, targets: Iterable<string>): EdgeRef | null {
  const on = new Set(targets);
  let best: { ref: EdgeRef; d: number; visual: boolean } | null = null;
  for (const c of Object.values(p.clips)) {
    if (!on.has(c.trackId)) continue;
    const visual = isVisualTrack(p.tracks.find((t) => t.id === c.trackId)!.kind);
    for (const side of ['r', 'l'] as const) {
      const d = Math.abs(edgeFrame(c, side) - frame);
      if (!best || d < best.d || (d === best.d && visual && !best.visual)) best = { ref: { id: c.id, side }, d, visual };
    }
  }
  return best?.ref ?? null;
}

/** Vorigen/nächsten Schnitt der Zielspuren zum Playhead rollen (Umschalt+Q / Umschalt+W). Gibt die Verschiebung zurück. */
export function extendEditToFrame(p: Project, frame: number, dir: 'prev' | 'next', targets: Iterable<string>, links = true): number {
  const r = rangeToEdit(p, frame, dir, targets);
  if (!r) return 0;
  const cut = dir === 'prev' ? r.a : r.b;
  const on = new Set(targets);
  const edges: EdgeRef[] = [];
  for (const c of Object.values(p.clips)) {
    if (!on.has(c.trackId)) continue;
    // je Schnitt genügt eine Seite: der rechte Clip, sonst das freie Ende
    if (c.start === cut) edges.push({ id: c.id, side: 'l' });
    else if (clipEnd(c) === cut && !adjacent(p, c).next) edges.push({ id: c.id, side: 'r' });
  }
  if (!edges.length) return 0;
  const all = links ? dedupeEdges(edges.flatMap((e) => linkedEdges(p, e))) : edges;
  const rolled = rollEdges(p, all, frame - cut);
  return rolled || trimEdges(p, all, frame - cut);
}
export function dedupeEdges(edges: readonly EdgeRef[]): EdgeRef[] {
  const seen = new Set<string>();
  return edges.filter((e) => !seen.has(e.id + e.side) && !!seen.add(e.id + e.side));
}

/* ---------------------------------------------------------- Verschieben per Taste */

/**
 * Auswahl um Frames bzw. Spuren verschieben (Alt+Pfeile, waagrecht auch Strg+Pfeile), überschreibend. Senkrecht bewegen sich nur Clips einer Gattung:
 * liegt ein Bildclip in der Auswahl, die Bildclips, sonst Ton bzw. Untertitel.
 */
export function nudgeClips(p: Project, ids: readonly string[], frames: number, tracks = 0): boolean {
  const list = ids.map((id) => editable(p, id)).filter((c): c is Clip => !!c);
  if (!list.length) return false;
  const df = Math.max(frames, -Math.min(...list.map((c) => c.start)));
  const kindOf = (c: Clip) => p.tracks.find((t) => t.id === c.trackId)!.kind;
  const visual = list.some((c) => isVisualTrack(kindOf(c)));
  const moves: SeqMove[] = [];
  for (const c of list) {
    let trackId = c.trackId;
    if (tracks && isVisualTrack(kindOf(c)) === visual) {
      const t = offsetTrack(p, c.trackId, kindOf(c) === 'audio' ? -tracks : tracks);
      if (!t) return false;
      trackId = t;
    }
    moves.push({ id: c.id, start: c.start + df, trackId });
  }
  return moveClipsTo(p, moves, { mode: 'overwrite' });
}

/* ----------------------------------------------------- Durchgehende Schnitte */

/** Zwei anliegende Clips, die lückenlos dasselbe Material zeigen (z. B. nach versehentlichem Schnitt)? */
export function isThroughEdit(l: Clip, r: Clip): boolean {
  if (l.trackId !== r.trackId || clipEnd(l) !== r.start || l.kind !== r.kind || !isTimed(l) || !isTimed(r)) return false;
  if (sourceIdOf(l) !== sourceIdOf(r) || clipSpeed(l) !== clipSpeed(r) || clipReverse(l) !== clipReverse(r)) return false;
  if (l.transitionOut || r.transitionIn || l.fadeOut || r.fadeIn || !!l.disabled !== !!r.disabled || holdsPitch(l) !== holdsPitch(r)) return false;
  const s = clipSpeed(l);
  return Math.abs(clipReverse(l) ? r.srcIn + r.duration * s - l.srcIn : l.srcIn + l.duration * s - r.srcIn) < 0.51;
}

/** Durchgehende Schnitte an den genannten Clips (oder überall) wieder verbinden. Gibt die Anzahl zurück. */
export function joinThroughEdits(p: Project, ids?: readonly string[]): number {
  const want = ids ? new Set(ids) : null;
  let n = 0;
  for (const t of p.tracks) {
    if (t.locked) continue;
    const list = clipsOnTrack(p, t.id);
    for (let i = 0; i < list.length - 1; i++) {
      const l = p.clips[list[i].id] ?? list[i];
      const r = list[i + 1];
      if (want && !(want.has(l.id) && want.has(r.id))) continue;
      if (!isThroughEdit(l, r) || !sameLook(l, r)) continue;
      if (clipReverse(l)) l.srcIn = r.srcIn;
      l.duration += r.duration;
      l.fadeOut = r.fadeOut;
      if (r.transitionOut) l.transitionOut = { ...r.transitionOut };
      delete p.clips[r.id];
      list[i + 1] = l;
      n++;
    }
  }
  return n;
}
/** Gleiche Einstellungen (ohne Keyframes)? Nur dann lassen sich zwei Hälften verlustfrei verbinden. */
function sameLook(l: Clip, r: Clip): boolean {
  if (Object.keys(l.keyframes).length || Object.keys(r.keyframes).length) return false;
  const look = (c: Clip) => JSON.stringify([c.transform, c.gain, c.blend ?? null, c.fx ?? null]);
  return look(l) === look(r);
}

/* ----------------------------------------------------------- Attribute einfügen */

export interface AttributeSet {
  motion?: boolean;
  opacity?: boolean;
  volume?: boolean;
  color?: boolean;
  fades?: boolean;
  /** Eigener Stil eines Untertitels (nur zwischen Untertiteln) */
  caption?: boolean;
}

/** Eigenschaften von `src` auf die Clips übertragen (nur, was zum Clip passt). Gibt die Anzahl geänderter Clips zurück. */
export function pasteAttributes(p: Project, src: Clip, ids: readonly string[], what: AttributeSet): number {
  let n = 0;
  const copy = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  for (const id of ids) {
    const c = editable(p, id);
    if (!c) continue;
    const look = !isSound(c) && !isSound(src); // Bild-Eigenschaften nur von Bild zu Bild
    const props: AnimProp[] = [...(look && what.motion ? (['x', 'y', 'scale', 'rotation'] as const) : []), ...(look && what.opacity ? (['opacity'] as const) : [])];
    for (const k of props) {
      c.transform[k] = src.transform[k];
      if (src.keyframes[k]) c.keyframes[k] = copy(src.keyframes[k]);
      else delete c.keyframes[k];
    }
    if (what.opacity && look) {
      if (src.blend) c.blend = src.blend;
      else delete c.blend;
    }
    if (what.color && look) {
      if (src.fx) c.fx = copy(src.fx);
      else delete c.fx;
    }
    if (what.volume && isSound(c) && isSound(src)) {
      c.gain = src.gain;
      if (src.keyframes.gain) c.keyframes.gain = copy(src.keyframes.gain);
      else delete c.keyframes.gain;
    }
    if (what.caption && c.kind === 'caption' && src.kind === 'caption') {
      if (src.caption.style) c.caption.style = copy(src.caption.style);
      else delete c.caption.style;
    }
    if (what.fades) {
      c.fadeIn = Math.min(src.fadeIn, c.duration);
      c.fadeOut = Math.min(src.fadeOut, c.duration);
    }
    n++;
  }
  return n;
}

