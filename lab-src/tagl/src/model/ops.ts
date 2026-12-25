/**
 * Reine Timeline-Operationen auf dem Projektmodell.
 * Alle mutierenden Funktionen sind für Immer-Drafts gedacht (`commit(label, draft => ops.xyz(draft, …))`),
 * funktionieren aber genauso auf normalen Objekten (siehe Tests).
 */
import type {
  Transition,
  Asset,
  Clip,
  LowerThirdClip,
  LowerThirdStyle,
  LowerThirdTemplateId,
  MediaClip,
  Project,
  TextClip,
  TrackEq,
  TrackKind,
  CaptionClip,
  AdjustmentClip,
  AuxBus,
  BusFx,
  BusId,
  TrackCompressor,
} from './types';
import { busOf, clampEqDb, clampPan, clampTrackGain, normalizeBuses, normalizeEq, normalizeSends } from './audioMix';
import { patchBusFx } from './busFx';
import { patchCompressor } from './compressor';
import {
  DEFAULT_TRANSFORM,
  GENERATOR_DEFAULT_SECONDS,
  IMAGE_DEFAULT_SECONDS,
  makeLowerThird,
  makeTextContent,
  makeTrack,
} from './defaults';
import { newId } from './ids';
import { clipReverse, clipSpeed, normalizeSpeed, sourceHandles, sourceOut } from './clipTime';
import { fitsTrack, isSound, isTimed } from './clipKinds';
import { settleTrack } from './groups';
import { applyStyle } from './lowerThird';
import { nestProblemOf, nestReason, sequenceFrames } from './nesting';
import { inEachSequence, removeSequence, sequencesOf } from './tabs';
import { shiftKeyframes, splitKeyframes } from './keyframes';
import { audioKind, isOverlap, isPaired, maxTransitionFrames, neighbors, pruneTransitions } from './transitions';

export const clipEnd = (c: { start: number; duration: number }) => c.start + c.duration;

export { canPlace } from './clipKinds';

export function projectDuration(p: Project): number {
  let m = 0;
  for (const c of Object.values(p.clips)) m = Math.max(m, clipEnd(c));
  return m;
}

export function clipsOnTrack(p: Project, trackId: string): Clip[] {
  return Object.values(p.clips)
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => a.start - b.start);
}

export const assetDurationFrames = (a: Asset | undefined, fps: number): number | null =>
  a && a.duration !== undefined ? Math.max(1, Math.round(a.duration * fps)) : null;
/** Länge der Quelle eines Clips (Medium oder Sequenz) in Frames; null = unbekannt oder ohne eigene Länge */
export const sourceFrames = (p: Project, c: Clip): number | null =>
  c.kind === 'sequence' ? sequenceFrames(p, c.sequenceId) : 'assetId' in c ? assetDurationFrames(p.assets[c.assetId], p.fps) : null;

/* ------------------------------------------------------------------ Fabriken */

const stripExt = (n: string) => n.replace(/\.[^.]+$/, '');

function base(name: string, trackId: string, duration: number) {
  return {
    id: newId('clip'),
    trackId,
    name,
    start: 0,
    duration,
    srcIn: 0,
    fadeIn: 0,
    fadeOut: 0,
    gain: 1,
    transform: { ...DEFAULT_TRANSFORM },
    keyframes: {},
  };
}

export function createMediaClip(asset: Asset, kind: 'video' | 'audio' | 'image', trackId: string, fps: number): MediaClip {
  const duration =
    kind === 'image' ? Math.round(IMAGE_DEFAULT_SECONDS * fps) : Math.max(1, Math.round((asset.duration ?? 1) * fps));
  const clip: MediaClip = { ...base(stripExt(asset.name), trackId, duration), kind, assetId: asset.id };
  if (kind !== 'image') {
    clip.speed = 1;
    clip.reverse = false;
  }
  return clip;
}

export function createTextClip(trackId: string, fps: number): TextClip {
  return { ...base('Text', trackId, Math.round(GENERATOR_DEFAULT_SECONDS * fps)), kind: 'text', text: makeTextContent() };
}

export function createAdjustmentClip(trackId: string, fps: number): AdjustmentClip {
  return { ...base('Einstellungsebene', trackId, Math.round(GENERATOR_DEFAULT_SECONDS * fps)), kind: 'adjustment' };
}

export function createCaptionClip(trackId: string, fps: number, text = 'Untertitel', duration = Math.round(2 * fps)): CaptionClip {
  return { ...base('Untertitel', trackId, Math.max(1, duration)), kind: 'caption', caption: { text } };
}

/**
 * Importierte Cues auf eine Untertitel-Spur legen (neue Spur, wenn `trackId` fehlt). Bestehende Clips im
 * Zeitbereich werden ersetzt (Import = Ersatz der überlappenden Cues). Rückgabe: Spur-ID und Anzahl.
 */
export function importCaptionCues(p: Project, cues: import('./captions').CaptionCue[], trackId?: string): { trackId: string; count: number } {
  let id = trackId && p.tracks.find((t) => t.id === trackId && t.kind === 'caption')?.id;
  if (!id) id = addTrack(p, 'caption');
  const tid = id;
  const lo = Math.min(...cues.map((c) => c.startFrame));
  const hi = Math.max(...cues.map((c) => c.endFrame));
  for (const c of Object.values(p.clips)) if (c.trackId === tid && c.start < hi && clipEnd(c) > lo) delete p.clips[c.id];
  for (const cue of cues) {
    const clip = createCaptionClip(tid, p.fps, cue.text, cue.endFrame - cue.startFrame);
    clip.start = cue.startFrame;
    if (cue.speaker) clip.caption.speaker = cue.speaker;
    p.clips[clip.id] = clip;
  }
  return { trackId: tid, count: cues.length };
}

/** Alle Untertitel-Clips (einer Spur oder aller Untertitel-Spuren) als Cues. */
export function captionCuesOf(p: Project, trackId?: string): import('./captions').CaptionCue[] {
  const ids = new Set(p.tracks.filter((t) => t.kind === 'caption' && (!trackId || t.id === trackId)).map((t) => t.id));
  return Object.values(p.clips)
    .filter((c): c is CaptionClip => c.kind === 'caption' && ids.has(c.trackId))
    .map((c) => ({ id: c.id, startFrame: c.start, endFrame: clipEnd(c), text: c.caption.text, ...(c.caption.speaker ? { speaker: c.caption.speaker } : {}) }))
    .sort((a, b) => a.startFrame - b.startFrame);
}

export function createLowerThirdClip(template: LowerThirdTemplateId, trackId: string, fps: number, style?: LowerThirdStyle): LowerThirdClip {
  return {
    ...base('Einblender', trackId, Math.round(GENERATOR_DEFAULT_SECONDS * fps)),
    kind: 'lowerThird',
    lowerThird: style ? applyStyle(makeLowerThird(style.template ?? template), style) : makeLowerThird(template),
  };
}

/* ------------------------------------------------------------ Platzierung */

export function isFree(
  p: Project,
  trackId: string,
  start: number,
  duration: number,
  exclude: ReadonlySet<string> = new Set(),
): boolean {
  const end = start + duration;
  for (const c of Object.values(p.clips)) {
    if (c.trackId !== trackId || exclude.has(c.id)) continue;
    if (c.start < end && clipEnd(c) > start) return false;
  }
  return true;
}

/** Nächstgelegene freie Startposition auf der Spur (kollisionsfrei, >= 0). */
export function findFreeStart(
  p: Project,
  trackId: string,
  duration: number,
  desired: number,
  exclude: ReadonlySet<string> = new Set(),
): number {
  const others = clipsOnTrack(p, trackId).filter((c) => !exclude.has(c.id));
  let bestStart = 0;
  let bestDist = Infinity;
  const consider = (gs: number, ge: number) => {
    if (ge - gs < duration) return;
    const s = Math.min(Math.max(desired, gs), ge - duration);
    const d = Math.abs(s - desired);
    if (d < bestDist) {
      bestDist = d;
      bestStart = s;
    }
  };
  let gapStart = 0;
  for (const o of others) {
    consider(gapStart, o.start);
    gapStart = Math.max(gapStart, clipEnd(o));
  }
  consider(gapStart, Infinity);
  return bestStart;
}

/** Fügt einen Clip auf einer Spur ein (nächste freie Position). Wirft bei unzulässiger Spur. */
export function insertClip(p: Project, clip: Clip, desiredStart: number): Clip {
  const track = p.tracks.find((t) => t.id === clip.trackId);
  if (!track) throw new Error('Spur nicht gefunden');
  if (track.locked) throw new Error('Spur ist gesperrt');
  if (!fitsTrack(track.kind, clip)) throw new Error('Dieser Clip-Typ passt nicht auf diese Spur');
  const nested = nestProblemOf(p, [clip]);
  if (nested) throw new Error(nestReason(nested));
  clip.start = findFreeStart(p, track.id, clip.duration, Math.max(0, Math.round(desiredStart)));
  p.clips[clip.id] = clip;
  return clip;
}

export interface Move {
  id: string;
  start: number;
  trackId: string;
}

export function validateMoves(p: Project, moves: Move[]): boolean {
  const ids = new Set(moves.map((m) => m.id));
  for (const m of moves) {
    const c = p.clips[m.id];
    const to = p.tracks.find((t) => t.id === m.trackId);
    const from = c && p.tracks.find((t) => t.id === c.trackId);
    if (!c || !to || to.locked || from?.locked || m.start < 0 || !fitsTrack(to.kind, c)) return false;
    if (!isFree(p, m.trackId, m.start, c.duration, ids)) return false;
  }
  for (let i = 0; i < moves.length; i++) {
    for (let j = i + 1; j < moves.length; j++) {
      const a = moves[i];
      const b = moves[j];
      if (a.trackId !== b.trackId) continue;
      const ca = p.clips[a.id];
      const cb = p.clips[b.id];
      if (a.start < b.start + cb.duration && b.start < a.start + ca.duration) return false;
    }
  }
  return true;
}

/** Verschiebt Clips atomar; false = nichts geändert (Kollision, gesperrt, falscher Spurtyp). */
export function moveClips(p: Project, moves: Move[]): boolean {
  if (!validateMoves(p, moves)) return false;
  for (const m of moves) {
    const c = p.clips[m.id];
    c.start = m.start;
    c.trackId = m.trackId;
  }
  return true;
}

/* ------------------------------------------------------------------ Trim */

export function trimLimits(p: Project, clip: Clip): { minStart: number; maxEnd: number } {
  let minStart = 0;
  let maxEnd = Infinity;
  for (const o of Object.values(p.clips)) {
    if (o.id === clip.id || o.trackId !== clip.trackId) continue;
    if (clipEnd(o) <= clip.start) minStart = Math.max(minStart, clipEnd(o));
    else if (o.start >= clipEnd(clip)) maxEnd = Math.min(maxEnd, o.start);
  }
  if (isTimed(clip)) {
    // Spielraum im Quellmaterial, in Timeline-Frames: vorwärts liegt `low` links und `high` rechts, rückwärts umgekehrt
    const { low, high } = sourceHandles(clip, sourceFrames(p, clip));
    const [left, right] = clipReverse(clip) ? [high, low] : [low, high];
    minStart = Math.max(minStart, clip.start - left);
    maxEnd = Math.min(maxEnd, clipEnd(clip) + right);
  }
  return { minStart, maxEnd };
}

/** Begrenzt gewünschten neuen Start ODER neues Ende auf das Zulässige. */
export function clampTrim(p: Project, clip: Clip, want: { start?: number; end?: number }): { start: number; end: number } {
  const lim = trimLimits(p, clip);
  const end0 = clipEnd(clip);
  if (want.start !== undefined) {
    const s = Math.max(lim.minStart, Math.min(Math.round(want.start), end0 - 1));
    return { start: s, end: end0 };
  }
  if (want.end !== undefined) {
    const e = Math.max(clip.start + 1, Math.min(Math.round(want.end), lim.maxEnd));
    return { start: clip.start, end: e };
  }
  return { start: clip.start, end: end0 };
}

export function trimClip(p: Project, id: string, want: { start?: number; end?: number }): boolean {
  const c = p.clips[id];
  if (!c || p.tracks.find((t) => t.id === c.trackId)?.locked) return false;
  const { start, end } = clampTrim(p, c, want);
  const delta = start - c.start;
  if (delta === 0 && end === clipEnd(c)) return false;
  if (isTimed(c)) {
    // vorwärts schneidet die linke Kante am Quellanfang, rückwärts die rechte (dort liegt der Quellanfang)
    if (clipReverse(c)) c.srcIn += (clipEnd(c) - end) * clipSpeed(c);
    else c.srcIn += delta * clipSpeed(c);
  }
  shiftKeyframes(c.keyframes, -delta);
  c.start = start;
  c.duration = end - start;
  c.fadeIn = Math.min(c.fadeIn, c.duration);
  c.fadeOut = Math.min(c.fadeOut, c.duration);
  return true;
}

/* ----------------------------------------------------------- Split / Löschen */

/** Schneidet einen Clip bei Timeline-Frame `at`. Gibt die ID der rechten Hälfte zurück. */
export function splitClip(p: Project, id: string, at: number): string | null {
  const c = p.clips[id];
  if (!c || p.tracks.find((t) => t.id === c.trackId)?.locked) return null;
  if (at <= c.start || at >= clipEnd(c)) return null;
  const offset = at - c.start;
  const [kl, kr] = splitKeyframes(c.keyframes, offset);
  const right: Clip = JSON.parse(JSON.stringify(c));
  right.id = newId('clip');
  right.start = at;
  right.duration = clipEnd(c) - at;
  if (isTimed(c)) {
    const s = clipSpeed(c);
    if (clipReverse(c)) c.srcIn += (c.duration - offset) * s; // linke Hälfte zeigt den oberen Quellteil
    else right.srcIn = c.srcIn + offset * s;
  }
  right.keyframes = kr;
  right.fadeIn = 0;
  delete right.transitionIn; // an der neuen Schnittstelle gibt es keinen Übergang
  delete c.transitionOut;
  c.duration = offset;
  c.keyframes = kl;
  c.fadeOut = 0;
  if (right.kind === 'lowerThird' && c.kind === 'lowerThird') {
    right.lowerThird.animIn = 0;
    c.lowerThird.animOut = 0;
  }
  if (right.kind === 'caption' && c.kind === 'caption') {
    // Text nach Zeitanteil an einer Wortgrenze teilen (mindestens ein Wort je Seite, sofern möglich)
    const words = c.caption.text.split(/\s+/).filter(Boolean);
    if (words.length > 1) {
      const k = Math.max(1, Math.min(words.length - 1, Math.round((offset / (offset + right.duration)) * words.length)));
      c.caption.text = words.slice(0, k).join(' ');
      right.caption.text = words.slice(k).join(' ');
    }
  }
  p.clips[right.id] = right;
  return right.id;
}

export function deleteClips(p: Project, ids: string[], ripple = false): number {
  const del = ids.filter((id) => {
    const c = p.clips[id];
    return c && !p.tracks.find((t) => t.id === c.trackId)?.locked;
  });
  if (ripple) {
    const byTrack = new Map<string, Clip[]>();
    for (const id of del) {
      const c = p.clips[id];
      byTrack.set(c.trackId, [...(byTrack.get(c.trackId) ?? []), c]);
    }
    for (const [trackId, removed] of byTrack) {
      for (const c of clipsOnTrack(p, trackId)) {
        if (del.includes(c.id)) continue;
        c.start -= removed.filter((r) => r.start < c.start).reduce((s, r) => s + r.duration, 0);
      }
    }
  }
  for (const id of del) delete p.clips[id];
  return del.length;
}

/**
 * Ripple-Löschen: entfernt die Clips und zieht alle nachfolgenden Clips DERSELBEN Spur um die
 * gelöschte Dauer nach vorne (andere Spuren bleiben unverändert, gesperrte Spuren werden übersprungen).
 */
export const rippleDelete = (p: Project, ids: string[]): number => deleteClips(p, ids, true);

/**
 * Setzt (`t`) oder entfernt (`null`) den Übergang am Anfang (`in`) oder Ende (`out`) eines Clips.
 * Alle ausser `fade` werden auf den direkt angrenzenden Clip gespiegelt; die Dauer wird auf das Zulässige begrenzt
 * (maxTransitionFrames), im Ton wird aus jedem eine Überblendung. false = nichts geändert (gesperrt, kein Nachbar).
 */
export function setTransition(p: Project, clipId: string, side: 'in' | 'out', t: Transition | null): boolean {
  const c = p.clips[clipId];
  if (!c || p.tracks.find((x) => x.id === c.trackId)?.locked) return false;
  const nb = neighbors(p, c)[side === 'in' ? 'prev' : 'next'];
  const mine = side === 'in' ? 'transitionIn' : 'transitionOut';
  const theirs = side === 'in' ? 'transitionOut' : 'transitionIn';
  const kind = t && (isSound(c) ? audioKind(t.kind) : t.kind);
  if (kind && isOverlap(kind) && !nb) return false;
  const old = c[mine];
  if (old && nb && isPaired(old.kind)) delete nb[theirs];
  if (!t || !kind) {
    delete c[mine];
    return true;
  }
  const d = Math.max(1, Math.min(Math.round(t.duration), maxTransitionFrames(c, kind, nb)));
  c[mine] = { kind, duration: d };
  if (nb && isPaired(kind)) nb[theirs] = { kind, duration: d };
  return true;
}

export function duplicateClips(p: Project, ids: string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const c = p.clips[id];
    if (!c) continue;
    const copy: Clip = JSON.parse(JSON.stringify(c));
    copy.id = newId('clip');
    copy.start = findFreeStart(p, c.trackId, c.duration, clipEnd(c));
    p.clips[copy.id] = copy;
    out.push(copy.id);
  }
  return out;
}

/**
 * Crossfade-Helfer: Überlappt `clipId` einen Clip auf einer ANDEREN Spur gleicher Gattung
 * (visuell/Audio), werden Ausblendung des früheren und Einblendung des späteren Clips auf die
 * Überlappung gesetzt. (Echte Same-Track-Übergänge sind ein Ausbau-Modul.)
 */
export function applyCrossfade(p: Project, clipId: string): boolean {
  const s = p.clips[clipId];
  if (!s) return false;
  for (const o of Object.values(p.clips)) {
    if (o.id === s.id || o.trackId === s.trackId || isSound(o) !== isSound(s)) continue;
    const ov = Math.min(clipEnd(s), clipEnd(o)) - Math.max(s.start, o.start);
    if (ov <= 0) continue;
    if (s.start >= o.start && clipEnd(s) >= clipEnd(o)) {
      s.fadeIn = ov;
      o.fadeOut = ov;
      return true;
    }
    if (s.start <= o.start && clipEnd(s) <= clipEnd(o)) {
      s.fadeOut = ov;
      o.fadeIn = ov;
      return true;
    }
  }
  return false;
}

/* ----------------------------------------------------------------- Spuren */

export function addTrack(p: Project, kind: TrackKind): string {
  const count = p.tracks.filter((t) => t.kind === kind).length + 1;
  const label = kind === 'video' ? 'Video' : kind === 'audio' ? 'Audio' : kind === 'caption' ? 'Untertitel' : 'Grafik';
  const t = makeTrack(kind, `${label} ${count}`);
  let idx: number;
  if (kind === 'graphic' || kind === 'caption') idx = 0;
  else if (kind === 'video') {
    const firstVideo = p.tracks.findIndex((x) => x.kind === 'video');
    const firstAudio = p.tracks.findIndex((x) => x.kind === 'audio');
    idx = firstVideo >= 0 ? firstVideo : firstAudio >= 0 ? firstAudio : p.tracks.length;
  } else idx = p.tracks.length;
  p.tracks.splice(idx, 0, t);
  settleTrack(p, idx);
  return t.id;
}

export function removeTrack(p: Project, trackId: string) {
  for (const c of Object.values(p.clips)) if (c.trackId === trackId) delete p.clips[c.id];
  p.tracks = p.tracks.filter((t) => t.id !== trackId);
}

export const usesAsset = (c: Clip, assetId: string): boolean => 'assetId' in c && c.assetId === assetId;
/** Medium samt seinen Clips entfernen, in allen Sequenzen */
export function removeAsset(p: Project, assetId: string): number {
  let n = 0;
  inEachSequence(p, () => {
    const gone = Object.values(p.clips).filter((c) => usesAsset(c, assetId));
    for (const c of gone) delete p.clips[c.id];
    if (gone.length) pruneTransitions(p);
    n += gone.length;
  });
  delete p.assets[assetId];
  return n;
}

/** Sequenz löschen, samt den Clips, die sie in anderen zeigen. Rückgabe: Anzahl entfernter Clips; die letzte Sequenz bleibt (null) */
export function deleteSequence(p: Project, id: string): number | null {
  const count = sequencesOf(p).length;
  removeSequence(p, id);
  if (sequencesOf(p).length === count) return null;
  let n = 0;
  inEachSequence(p, () => {
    const gone = Object.values(p.clips).filter((c) => c.kind === 'sequence' && c.sequenceId === id);
    for (const c of gone) delete p.clips[c.id];
    if (gone.length) pruneTransitions(p);
    n += gone.length;
  });
  return n;
}

/** Alle Schnittpunkte (Clip-Anfänge/-Enden), sortiert – für Sprung zum nächsten/vorigen Schnitt. */
export function editPoints(p: Project): number[] {
  const s = new Set<number>([0]);
  for (const c of Object.values(p.clips)) {
    s.add(c.start);
    s.add(clipEnd(c));
  }
  return [...s].sort((a, b) => a - b);
}


/* ------------------------------------------------------------------- Mixer */

const trackOf = (p: Project, id: string) => p.tracks.find((t) => t.id === id);

/** Stereo-Position -1…+1 (wird geklemmt). */
export function setTrackPan(p: Project, trackId: string, pan: number) {
  const t = trackOf(p, trackId);
  if (t) t.pan = clampPan(pan);
}
/** Einzelne EQ-Bänder setzen; Werte werden auf ±12 dB geklemmt. */
export function setTrackEq(p: Project, trackId: string, patch: Partial<TrackEq>) {
  const t = trackOf(p, trackId);
  if (!t) return;
  const eq: TrackEq = { ...normalizeEq(t.eq) };
  for (const k of ['lowGainDb', 'midGainDb', 'highGainDb'] as const) if (patch[k] !== undefined) eq[k] = clampEqDb(patch[k]!);
  t.eq = eq;
}
/** Werte des Kompressors ändern; steht danach alles auf Standard, verschwindet er aus dem Projekt */
export function setTrackCompressor(p: Project, trackId: string, patch: Partial<TrackCompressor>) {
  const t = trackOf(p, trackId);
  if (!t) return;
  const c = patchCompressor(t.compressor, patch);
  if (c) t.compressor = c;
  else delete t.compressor;
}
/** Pegel (linear) eines Sends; 0 = aus */
export function setTrackSend(p: Project, trackId: string, bus: BusId, gain: number) {
  const t = trackOf(p, trackId);
  if (!t) return;
  const s = normalizeSends({ ...t.sends, [bus]: gain });
  if (s) t.sends = s;
  else delete t.sends;
}
export function setBus(p: Project, id: BusId, patch: Partial<AuxBus>) {
  const b = normalizeBuses({ ...p.buses, [id]: { ...busOf(p, id), ...patch } });
  if (b) p.buses = b;
  else delete p.buses;
}
/** Einzelne Werte der Bus-Effekte ändern; steht danach alles auf Standard, verschwinden sie aus dem Projekt */
export const setBusFx = (p: Project, id: BusId, patch: Partial<BusFx>) => setBus(p, id, { fx: patchBusFx(busOf(p, id).fx, patch) });
export function setTrackSolo(p: Project, trackId: string, solo: boolean) {
  const t = trackOf(p, trackId);
  if (t) t.solo = solo;
}
/** Spur-Gain linear (0…2). */
export function setTrackGain(p: Project, trackId: string, gain: number) {
  const t = trackOf(p, trackId);
  if (t) t.gain = clampTrackGain(gain);
}
export function setMasterGain(p: Project, gain: number) {
  p.master = { gain: clampTrackGain(gain) };
}
/** Setzt Pan, EQ und Pegel (samt Automation) einer Spur auf neutral. */
export function resetTrackMix(p: Project, trackId: string) {
  const t = trackOf(p, trackId);
  if (!t) return;
  t.pan = 0;
  t.eq = { lowGainDb: 0, midGainDb: 0, highGainDb: 0 };
  t.gain = 1;
  delete t.gainKeyframes;
  delete t.compressor;
  delete t.sends;
}
/** Hebt alle Solo-Schaltungen auf. */
export function clearSolo(p: Project) {
  for (const t of p.tracks) t.solo = false;
}

/* --------------------------------------------------- Quellmonitor: Bereich */

/**
 * Bereich im Quellmedium bereinigen. `out` ist EXKLUSIV (Ende), die Länge also `out - in`.
 *  - null → Anfang (in) bzw. Ende des Mediums (out)
 *  - ausserhalb der Dauer → auf [0, total] geklemmt
 *  - in > out → vertauscht; in == out (oder danach leer) → genau 1 Frame
 * `total` = null (unbekannte Dauer, z. B. Bild): `fallbackLen` ersetzt ein fehlendes Ende.
 */
export function clampSourceRange(total: number | null, inFrame: number | null, outFrame: number | null, fallbackLen = 1): { in: number; out: number } {
  const hi = total !== null ? Math.max(1, Math.round(total)) : Infinity;
  const fin = (v: number | null, d: number) => (v !== null && Number.isFinite(v) ? Math.round(v) : d);
  let a = fin(inFrame, 0);
  let b = fin(outFrame, total !== null ? hi : a + Math.max(1, fallbackLen));
  if (b < a) [a, b] = [b, a];
  a = Math.min(Math.max(0, a), hi - 1 === Infinity ? Infinity : hi - 1);
  b = Math.min(Math.max(0, b), hi);
  if (b <= a) {
    if (a + 1 <= hi) b = a + 1;
    else {
      b = hi;
      a = hi - 1;
    }
  }
  return { in: a, out: b };
}

export type RangeMode = 'both' | 'video' | 'audio';
export type RangePlacement = 'free' | 'insert' | 'overwrite';

export interface RangeArgs {
  assetId: string;
  sourceInFrame: number | null;
  /** exklusiv */
  sourceOutFrame: number | null;
  trackId: string;
  timelineStartFrame: number;
  /** both = Video mit eigenem Ton · video = Video stumm (Clip-Pegel 0) · audio = nur Ton als Audio-Clip */
  mode?: RangeMode;
  /** free = nächste freie Stelle · insert = ab Startpunkt alles nach hinten schieben · overwrite = darunterliegendes ersetzen */
  placement?: RangePlacement;
}

/** Baut den getrimmten Clip (ohne ihn einzufügen). null bei unbekanntem Medium/Spur oder unpassendem Spurtyp. */
export function createClipFromRange(p: Project, a: RangeArgs): MediaClip | null {
  const asset = p.assets[a.assetId];
  const track = p.tracks.find((t) => t.id === a.trackId);
  if (!asset || !track) return null;
  const mode = a.mode ?? 'both';
  const kind: 'video' | 'audio' | 'image' = asset.kind === 'image' ? 'image' : asset.kind === 'audio' || mode === 'audio' || track.kind === 'audio' ? 'audio' : 'video';
  if (!fitsTrack(track.kind, { kind })) return null;
  const clip = createMediaClip(asset, kind, a.trackId, p.fps);
  if (kind === 'image') {
    // Bilder haben keine Dauer: eine Auswahl bestimmt höchstens die Länge
    if (a.sourceInFrame !== null && a.sourceOutFrame !== null) {
      const r = clampSourceRange(null, a.sourceInFrame, a.sourceOutFrame);
      clip.duration = r.out - r.in;
    }
    return clip;
  }
  const r = clampSourceRange(assetDurationFrames(asset, p.fps), a.sourceInFrame, a.sourceOutFrame);
  clip.srcIn = r.in;
  clip.duration = r.out - r.in;
  if (mode === 'video' && kind === 'video') clip.gain = 0;
  return clip;
}

/**
 * Fügt einen getrimmten Ausschnitt eines Mediums auf einer Spur ein. Gibt den Clip zurück, bei ungültigen
 * Angaben, gesperrter oder unpassender Spur null (dann ist das Projekt unverändert).
 */
export function addClipFromRange(p: Project, a: RangeArgs): Clip | null {
  const track = p.tracks.find((t) => t.id === a.trackId);
  if (!track || track.locked) return null;
  const clip = createClipFromRange(p, a);
  if (!clip) return null;
  const start = Math.max(0, Math.round(a.timelineStartFrame));
  const placement = a.placement ?? 'free';
  if (placement === 'free') return insertClip(p, clip, start);

  const end = start + clip.duration;
  const onTrack = () => clipsOnTrack(p, track.id);
  // Clips, die über Start (und bei «überschreiben» Ende) ragen, teilen
  for (const c of onTrack()) if (c.start < start && clipEnd(c) > start) splitClip(p, c.id, start);
  if (placement === 'insert') {
    for (const c of onTrack()) if (c.start >= start) c.start += clip.duration;
  } else {
    for (const c of onTrack()) if (c.start < end && clipEnd(c) > end) splitClip(p, c.id, end);
    const gone = onTrack().filter((c) => c.start >= start && clipEnd(c) <= end).map((c) => c.id);
    for (const id of gone) delete p.clips[id];
  }
  clip.start = start;
  p.clips[clip.id] = clip;
  pruneTransitions(p);
  return clip;
}

/* ------------------------------------------------- Geschwindigkeit / Rückwärts */

/**
 * Setzt das Tempo (0.25…4). Der überstrichene Quellbereich bleibt erhalten, die Clip-Länge passt sich an
 * (2× → halb so lang). Reicht der Platz auf der Spur oder das Quellmaterial nicht, wird die Länge begrenzt.
 * Gibt false zurück, wenn nichts geändert wurde (kein Medienclip, Spur gesperrt, gleiches Tempo).
 */
export function setClipSpeed(p: Project, id: string, speed: number): boolean {
  const c = p.clips[id];
  if (!c || !isTimed(c)) return false;
  if (p.tracks.find((t) => t.id === c.trackId)?.locked) return false;
  const next = normalizeSpeed(speed);
  const old = clipSpeed(c);
  if (Math.abs(next - old) < 1e-9 && c.speed === next) return false;
  const span = c.duration * old;
  let dur = Math.max(1, Math.round(span / next));
  // Platz bis zum nächsten Clip auf der Spur
  const nextStart = clipsOnTrack(p, c.trackId).find((o) => o.id !== c.id && o.start >= clipEnd(c))?.start ?? Infinity;
  dur = Math.min(dur, nextStart - c.start);
  // Quellmaterial: der Bereich darf das Medienende nicht überschreiten
  const af = sourceFrames(p, c);
  if (af !== null) dur = Math.min(dur, Math.floor((af - c.srcIn) / next + 1e-9));
  dur = Math.max(1, dur);
  c.speed = next;
  c.duration = dur;
  c.fadeIn = Math.min(c.fadeIn, dur);
  c.fadeOut = Math.min(c.fadeOut, dur);
  return true;
}

/** Schaltet den Rückwärtslauf um. Der Quellbereich bleibt gleich, nur die Abspielrichtung dreht sich. */
export function setClipReverse(p: Project, id: string, reverse: boolean): boolean {
  const c = p.clips[id];
  if (!c || !isTimed(c)) return false;
  if (p.tracks.find((t) => t.id === c.trackId)?.locked) return false;
  if (clipReverse(c) === reverse) return false;
  c.reverse = reverse;
  return true;
}

/** Bei anderem Tempo die Tonhöhe halten oder ihm folgen lassen. false = nichts geändert */
export function setHoldPitch(p: Project, id: string, hold: boolean): boolean {
  const c = p.clips[id];
  if (!c || !isTimed(c) || (c.holdPitch === true) === hold) return false;
  if (p.tracks.find((t) => t.id === c.trackId)?.locked) return false;
  if (hold) c.holdPitch = true;
  else delete c.holdPitch;
  return true;
}

/** Oberes Ende des Quellbereichs in Frames – für Anzeige und Prüfungen */
export const clipSourceOut = sourceOut;

/* ------------------------------------------------------------ Spuren sortieren */

/**
 * Verschiebt eine Spur an die Position `targetIndex` (Index im Spuren-Array NACH dem Verschieben, auf
 * 0…n−1 begrenzt). Index 0 = oberste Spur = vorderste Ebene. Die Clips folgen ihrer Spur automatisch (sie hängen
 * an der trackId). Gibt false zurück, wenn sich die Reihenfolge nicht ändert.
 */
export function moveTrack(p: Project, trackId: string, targetIndex: number): boolean {
  const from = p.tracks.findIndex((t) => t.id === trackId);
  if (from < 0) return false;
  const to = Math.max(0, Math.min(p.tracks.length - 1, Math.round(targetIndex)));
  if (to === from) return false;
  const [t] = p.tracks.splice(from, 1);
  p.tracks.splice(to, 0, t);
  settleTrack(p, to); // die Gruppenzugehörigkeit folgt der Lage, so bleibt jede Gruppe zusammenhängend
  return true;
}
