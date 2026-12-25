/**
 * Übergaben aus Tun, rein rechnerisch: prüfen, den O-Ton im Projekt wiederfinden, seinen Clip ersetzen oder neu einsetzen.
 *
 * Tun gibt jedem O-Ton eine feste Kennung, hier steht sie am Medium (`Asset.handoff`). Kommt derselbe O-Ton nochmals, bekommt sein Clip den
 * neuen Inhalt, wenn klar ist, welcher gemeint ist: genau ein Clip in der offenen Sequenz, sonst genau einer im übrigen Projekt. Gibt es
 * keinen mehr, mehrere (kopiert, geschnitten) oder ist seine Spur gesperrt, kommt der O-Ton neu an den Playhead.
 *
 * Beim Ersetzen bleibt der Anfang des Clips stehen, ebenso Spur, Pegel, Blenden, Tempo, Gruppe und ein eigener Name. Ungekürzte Ränder zeigen
 * wieder den ganzen O-Ton, gekürzte bleiben beim selben Wort. Dafür schickt Tun mit, aus welchen Stellen der Aufnahmen er besteht (`parts`).
 * Der Clip reicht höchstens bis zum nächsten auf seiner Spur, nichts anderes verschiebt sich. Was in Tagl an Untertiteln und Marken
 * geändert oder gelöscht wurde, bleibt so und rückt mit; der Rest kommt aus der neuen Fassung.
 */
import { clipReverse, clipSpeed, sourceSpan } from './clipTime';
import { normalizeGroups } from './groups';
import { newId } from './ids';
import { linkMarker } from './markers';
import * as ops from './ops';
import { activeSequence, clipsIn, inEachSequence, inSequence, sequencesOf } from './tabs';
import { captionsForClip, CUE_RULES, freeTrack, isUntouched, layCues, putCaptions } from './transcript';
import { pruneTransitions } from './transitions';
import { KEY_PROPS, type Asset, type CaptionClip, type Clip, type Keyframe, type Marker, type MediaClip, type Project } from './types';

/** Stück eines O-Tons, Zeiten in Sekunden: Kennung der Aufnahme, Stelle darin, Dauer, Stelle im O-Ton */
export type Part = [source: string, from: number, dur: number, at: number];
export interface HandoffMark { id: string; t: number; name: string }
/** Herkunft eines Mediums: welcher O-Ton, wann übergeben, woraus er besteht und welche Marken er mitbrachte */
export interface HandoffInfo { id: string; at: number; parts?: Part[]; marks?: HandoffMark[] }

/* ---------------------------------------------------------------- Prüfen */

export const HANDOFF_HOURS = 12;
/** Was an einer Übergabe scheitern kann; die Sätze zeigt auch Tun */
export const HANDOFF_ERRORS = {
  empty: 'In der Übergabe liegt nichts mehr. Bitte in Tun nochmals übergeben.',
  expired: `Die Übergabe ist älter als ${HANDOFF_HOURS} Stunden und gilt nicht mehr. Bitte in Tun nochmals übergeben.`,
  newer: 'Die Übergabe stammt aus einer neueren Fassung von Tun. Bitte Tagl neu laden und in Tun nochmals übergeben.',
  broken: 'Die Übergabe ist unvollständig. Bitte in Tun nochmals übergeben.',
  sound: 'Der Ton lässt sich nicht lesen. Bitte in Tun nochmals übergeben.',
  failed: 'Die Übergabe aus Tun ist fehlgeschlagen. Bitte nochmals versuchen.',
} as const;
export type HandoffError = keyof typeof HANDOFF_ERRORS;

/** Abgelegten Eintrag prüfen; null = brauchbar */
export function handoffProblem(rec: unknown, now: number): HandoffError | null {
  const r = rec as { v?: unknown; at?: unknown; clips?: unknown } | null | undefined;
  if (!r) return 'empty';
  if (typeof r.v === 'number' && r.v > 1) return 'newer';
  if (r.v !== 1 || !isNum(r.at) || !Array.isArray(r.clips) || !r.clips.some(Boolean)) return 'broken';
  return now - r.at > HANDOFF_HOURS * 3_600_000 ? 'expired' : null;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const word = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const list = (v: unknown): any[] => (Array.isArray(v) ? v.slice(0, 5000) : []);
/** Nur Gültiges übernehmen (Übergaben und Projektdateien kommen von aussen). Ohne Kennung bleibt nichts */
export function cleanHandoff(v: unknown): HandoffInfo | undefined {
  const o = v as Partial<Record<keyof HandoffInfo, unknown>> | null | undefined;
  const id = word(o?.id, 80);
  if (!o || !id) return undefined;
  const parts = list(o.parts).filter((x) => Array.isArray(x) && word(x[0], 80) && [1, 2, 3].every((i) => isNum(x[i])) && x[2] > 0).map((x): Part => [word(x[0], 80), x[1], x[2], x[3]]);
  const marks = list(o.marks).flatMap((m, i): HandoffMark[] => (m && isNum(m.t) ? [{ id: word(m.id, 80) || String(i), t: m.t, name: word(m.name, 500) }] : []));
  return { id, at: isNum(o.at) ? o.at : 0, ...(parts.length ? { parts } : {}), ...(marks.length ? { marks } : {}) };
}

/* ---------------------------------------------------------- Wiederfinden */

/** Warum nicht ersetzt wurde, obwohl der O-Ton schon einmal da war */
export type NotReplaced = 'deleted' | 'many' | 'locked';
interface Spot { sequence: string; clip: string }

const versionsOf = (p: Project, id: string) => Object.values(p.assets).filter((a) => a.handoff?.id === id);
/** Clip, der diesen O-Ton zeigt. Liegen mehrere Fassungen da, zählt nur die jüngste. null = er war noch nie in diesem Projekt */
function findSpot(p: Project, id: string): Spot | NotReplaced | null {
  const when = new Map(versionsOf(p, id).map((a) => [a.id, a.handoff!.at]));
  if (!when.size) return null;
  const now = activeSequence(p).id;
  const found = sequencesOf(p).map((s) => {
    const all = Object.values(clipsIn(p, s.id) ?? {}).filter((c): c is MediaClip => c.kind === 'audio' && when.has(c.assetId));
    const last = Math.max(...all.map((c) => when.get(c.assetId)!));
    return { sequence: s, clips: all.filter((c) => when.get(c.assetId) === last) };
  }).filter((f) => f.clips.length);
  const here = found.filter((f) => f.sequence.id === now);
  const [first, second] = here.length ? here : found;
  if (!first) return 'deleted';
  if (second || first.clips.length > 1) return 'many';
  const [clip] = first.clips;
  const tracks = first.sequence.id === now ? p.tracks : first.sequence.content!.tracks;
  return tracks.find((t) => t.id === clip.trackId)?.locked ? 'locked' : { sequence: first.sequence.id, clip: clip.id };
}

/* ------------------------------------------------- Alte Zeit → neue Zeit */

/**
 * Stelle der bisherigen Fassung (s) in der neuen. Gibt es das Material dort nicht mehr, gilt für einen Anfang (−1) das nächste dahinter, für
 * ein Ende (1) das letzte davor; null = auch da ist nichts mehr.
 */
type Move = (t: number, side: -1 | 1) => number | null;
const TINY = 1e-3;
export function moveBetween(from: readonly Part[] | undefined, to: readonly Part[] | undefined): Move {
  /** gemeinsames Material: Stelle alt, Stelle neu, Dauer */
  const same = (from ?? []).flatMap(([src, a, d, at]) => (to ?? []).flatMap(([src2, a2, d2, at2]) => {
    const lo = Math.max(a, a2), len = Math.min(a + d, a2 + d2) - lo;
    return src === src2 && len > TINY ? [{ old: at + lo - a, now: at2 + lo - a2, len }] : [];
  })).sort((x, y) => x.old - y.old || x.now - y.now);
  if (!same.length) return (t) => t;
  return (t, side) => {
    if (side < 0) {
      const s = same.find((x) => t < x.old + x.len - TINY);
      return s ? s.now + Math.max(0, t - s.old) : null;
    }
    const s = same.findLast((x) => t > x.old + TINY);
    return s ? s.now + Math.min(s.len, t - s.old) : null;
  };
}

/* ------------------------------------------------------------- Ersetzen */

/** Zeiten eines Clips vor und nach dem Tausch */
interface Swap {
  was: Pick<Clip, 'start' | 'duration' | 'srcIn'>;
  /** Frame im Clip: bisher → neu (kann ausserhalb des sichtbaren Teils liegen) */
  frame: (f: number, side: -1 | 1) => number | null;
  move: Move;
  /** am nächsten Clip gekürzt */
  short: boolean;
}

const bare = (name: string) => name.replace(/\.[^.]+$/, '');
/** Neuen Ton in den Clip setzen; Ränder, Blenden und Pegelpunkte nachführen */
function swapSound(d: Project, clip: MediaClip, old: Asset, next: Asset): Swap {
  const { fps } = d;
  const speed = clipSpeed(clip), back = clipReverse(clip);
  const was = { start: clip.start, duration: clip.duration, srcIn: clip.srcIn };
  const move = moveBetween(old.handoff?.parts, next.handoff?.parts);
  const full = ops.assetDurationFrames(next, fps) ?? clip.duration, before = ops.assetDurationFrames(old, fps) ?? full;
  /** sichtbarer Ausschnitt, in Frames der Quelle */
  const lo = clip.srcIn, hi = clip.srcIn + sourceSpan(clip);
  const edge = (f: number, side: -1 | 1) => { const t = move(f / fps, side); return t === null ? null : Math.min(full, Math.max(0, t * fps)); };
  let a = lo < TINY ? 0 : edge(lo, -1), b = hi > before - speed + TINY ? full : edge(hi, 1);
  if (a === null || b === null || b - a < speed / 2) [a, b] = [0, full];   // von diesem Ausschnitt ist nichts übrig: den ganzen zeigen
  const wish = Math.max(1, Math.round((b - a) / speed));
  const room = Math.min(...Object.values(d.clips).filter((o) => o.trackId === clip.trackId && o.id !== clip.id && o.start >= clip.start).map((o) => o.start)) - clip.start;
  const short = wish > room;
  if (clip.name === bare(old.name)) clip.name = bare(next.name);
  clip.assetId = next.id;
  clip.duration = short ? room : wish;
  clip.srcIn = back && short ? Math.max(0, b - clip.duration * speed) : a;
  clip.fadeIn = Math.min(clip.fadeIn, clip.duration);
  clip.fadeOut = Math.min(clip.fadeOut, clip.duration);
  const { srcIn, duration } = clip;
  const frame: Swap['frame'] = (f, side) => {
    const t = move((back ? hi - f * speed : lo + f * speed) / fps, back ? (-side as -1 | 1) : side);
    if (t === null) return null;
    const at = (t * fps - srcIn) / speed;
    return Math.round(back ? duration - at : at);
  };
  for (const prop of KEY_PROPS) {
    const keys = clip.keyframes[prop];
    if (!keys) continue;
    const at = new Map<number, Keyframe>();
    for (const k of keys) { const t = frame(k.t, -1) ?? frame(k.t, 1) ?? k.t; at.set(t, { ...k, t }); }
    clip.keyframes[prop] = [...at.values()].sort((x, y) => x.t - y.t);
  }
  return { was, frame, move, short };
}

const over = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c));
/** Nummer der nächstgelegenen Zeit in einer aufsteigenden Liste */
function nearest(times: readonly number[], t: number): number {
  let lo = 0, hi = times.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (times[m] <= t) lo = m; else hi = m; }
  return t - times[lo] <= times[hi] - t ? lo : hi;
}
/**
 * Untertitel auf die neue Fassung bringen. In Tagl geänderte (`own`) bleiben, gelöschte bleiben weg. Alle anderen richten sich nach dem
 * neuen Text: Bei gleichem Wortlaut rückt der Untertitel nur mit, sonst entsteht er neu.
 */
function renewCaptions(d: Project, clip: MediaClip, old: Asset, next: Asset, { was, frame, move }: Swap): { ids: string[]; own: number } {
  const linked = Object.values(d.clips).filter((c): c is CaptionClip => c.kind === 'caption' && c.caption.src === old.id);
  if (!linked.length) return { ids: old.transcript ? [] : putCaptions(d, clip), own: 0 };
  const { fps } = d;
  const before = old.transcript, text = next.transcript, wasEnd = was.start + was.duration;
  const locked = new Set(d.tracks.filter((t) => t.locked).map((t) => t.id));
  const plain: CaptionClip[] = [], own: CaptionClip[] = [];
  const meets = (c: CaptionClip) => over(c.start, ops.clipEnd(c), was.start, wasEnd) > 0;
  /** Wörter des alten Textes, die ein unveränderter Untertitel zeigt */
  const shown = new Set<number>();
  for (const c of linked) {
    const same = !c.disabled && !!before && !!text && isUntouched(c.caption, before), [first, count] = c.caption.words ?? [0, 0];
    delete c.caption.words;
    c.caption.src = next.id;
    if (locked.has(c.trackId)) continue;
    if (!meets(c) && (!c.group || c.group !== clip.group)) delete c.caption.src;   // eine Kopie an einem anderen Ort: gehört nicht dazu
    else if (!same) own.push(c);
    else {
      plain.push(c);
      for (let i = first; i < first + count; i++) shown.add(i);
    }
  }
  if (clipReverse(clip)) return { ids: [], own: 0 };

  /** Wo ein bisheriger Untertitel jetzt liegt. Ragte er über den Clip hinaus, tut er das von derselben Stelle aus weiterhin */
  const placed = (c: CaptionClip): [number, number] => {
    const end = ops.clipEnd(c);
    if (!meets(c)) return [c.start, end];
    const from = Math.max(c.start, was.start), to = Math.min(end, wasEnd);
    const a = frame(from - was.start, -1), b = frame(to - was.start, 1);
    if (a === null || b === null || b <= a || a >= clip.duration || b <= 0) return [0, 0];
    return [clip.start + Math.max(0, a) + c.start - from, clip.start + Math.min(clip.duration, b) + end - to];
  };
  const spots = new Map([...plain, ...own].map((c) => [c.id, placed(c)]));
  for (const c of [...plain, ...own]) delete d.clips[c.id];
  const back: string[] = [];
  const keep = (c: CaptionClip) => {
    const [a, b] = spots.get(c.id)!;
    if (b <= a) return false;   // seine Stelle gibt es im Ton nicht mehr
    Object.assign(c, { start: a, duration: b - a, fadeIn: Math.min(c.fadeIn, b - a), fadeOut: Math.min(c.fadeOut, b - a) });
    if (!ops.isFree(d, c.trackId, a, b - a)) c.trackId = freeTrack(d, 'caption', a, b - a);
    d.clips[c.id] = c;
    back.push(c.id);
    return true;
  };
  const kept = own.filter(keep).length;

  // Wörter, die schon in der alten Fassung zu sehen waren, aber keinen unveränderten Untertitel hatten, bekommen auch jetzt keinen
  const mids = (before?.words ?? []).map((w) => (w.a + w.b) / 2);
  const from = was.srcIn / fps, to = from + (was.duration * clipSpeed(clip)) / fps;
  const again = moveBetween(next.handoff?.parts, old.handoff?.parts);
  const skip = new Set<number>();
  if (mids.length) text?.words.forEach((w, i) => {
    const t = (w.a + w.b) / 2, o = again(t, -1);
    if (o === null || Math.abs((move(o, -1) ?? Infinity) - t) > 0.01) return;   // neues Material
    const k = nearest(mids, o);
    if (Math.abs(mids[k] - o) < 0.5 && mids[k] >= from && mids[k] < to && !shown.has(k)) skip.add(i);
  });
  const cues = text ? captionsForClip(clip, text, fps, CUE_RULES, skip) : [];
  const open = cues.filter((q) => {
    const i = plain.findIndex((c) => c.caption.text === q.text && c.caption.speaker === q.speaker && over(...spots.get(c.id)!, q.startFrame, q.endFrame) > 0);
    if (i < 0 || !keep(plain[i])) return true;
    plain.splice(i, 1)[0].caption.words = q.words;
    return false;
  });
  const taken = linked.filter((c) => d.clips[c.id]).map((c): [number, number] => [c.start, ops.clipEnd(c)]);
  const free = open.flatMap((q) => {
    let { startFrame: a, endFrame: b } = q;
    for (const [s, e] of taken) if (over(a, b, s, e)) { if (s <= a) a = e; else b = s; }
    return b - a >= Math.min(q.endFrame - q.startFrame, fps / 2) ? [{ ...q, startFrame: a, endFrame: b }] : [];
  });
  if (!free.length) return { ids: back, own: kept };
  const home = (plain[0] ?? own[0] ?? d.clips[back[0]])?.trackId;
  const fits = home && free.every((q) => ops.isFree(d, home, q.startFrame, q.endFrame - q.startFrame));
  const fresh = layCues(d, free, fits ? home : freeTrack(d, 'caption', clip.start, clip.duration), next.id, clip.group);
  // Der Text ist neu, das Aussehen bleibt
  for (const id of fresh) {
    const c = d.clips[id] as CaptionClip;
    const look = plain.find((p) => p.caption.style && over(...spots.get(p.id)!, c.start, ops.clipEnd(c)) > c.duration / 2);
    if (look) c.caption.style = look.caption.style;
  }
  return { ids: [...back, ...fresh], own: kept };
}

const markOf = (a: Asset, id: string) => a.handoff?.marks?.find((m) => m.id === id);
/** Hat jemand die Marke in Tagl angefasst? */
const touched = (m: Marker, was: HandoffMark | undefined) => m.name !== was?.name || !!m.note || !!m.color;
/**
 * Marken auf die neue Fassung bringen: Farbe, Notiz und eigener Name bleiben, gelöschte bleiben weg. Rückgabe: die Marken, die es hier gab;
 * fehlt eine davon beim nächsten Mal, hat sie jemand gelöscht. Was ausserhalb des Ausschnitts liegt, zählt nicht dazu.
 */
function renewMarks(d: Project, clip: MediaClip, old: Asset, next: Asset): HandoffMark[] {
  const linked = new Map((d.markers ?? []).filter((m) => m.src?.[0] === old.id).map((m) => [m.src![1], m]));
  const known = (next.handoff?.marks ?? []).filter((n) => {
    const was = markOf(old, n.id), m = linked.get(n.id), at = markFrame(d, clip, n.t);
    if (was && !m) return true;
    if (at === null && !(m && touched(m, was))) return false;
    if (!m) linkMarker(d, at!, n.name, [next.id, n.id]);
    else {
      linked.delete(n.id);
      if (at !== null) m.frame = at;
      if (m.name === was?.name) m.name = n.name;
      m.src = [next.id, n.id];
    }
    return true;
  });
  dropMarks(d, new Map([[old.id, old]]));
  d.markers?.sort((x, y) => x.frame - y.frame);
  return known;
}
/** Marken von Medien, die gehen, mitnehmen; angefasste bleiben als eigene stehen */
function dropMarks(d: Project, gone: ReadonlyMap<string, Asset>) {
  if (!d.markers?.some((m) => m.src && gone.has(m.src[0]))) return;
  d.markers = d.markers.filter((m) => {
    const from = m.src && gone.get(m.src[0]);
    if (!from) return true;
    if (!touched(m, markOf(from, m.src![1]))) return false;
    delete m.src;
    return true;
  });
  if (!d.markers.length) delete d.markers;
}
/** Frame einer Stelle des Mediums (s) auf der Timeline; null = im Clip nicht zu sehen */
function markFrame(d: Project, clip: MediaClip, t: number): number | null {
  const at = (t * d.fps - clip.srcIn) / clipSpeed(clip), f = Math.round(clipReverse(clip) ? clip.duration - at : at);
  return f >= 0 && f <= clip.duration ? clip.start + f : null;
}

/* ------------------------------------------------------------- Einsetzen */

/** Was mit einem übergebenen O-Ton geschah */
export interface Placement {
  /** Kennung des O-Tons */
  id: string;
  how: 'replaced' | 'new';
  /** neu, obwohl er schon einmal da war */
  why?: NotReplaced;
  /** Name der Sequenz, wenn er in einer anderen als der offenen ersetzt wurde */
  sequence?: string;
  /** am nächsten Clip gekürzt */
  short?: true;
  /** Sequenzen, in denen noch eine frühere Fassung liegt */
  older?: string[];
  clip: string;
  captions: string[];
  /** Untertitel, die in Tagl geändert wurden und geblieben sind */
  own: number;
}

/** O-Ton einsetzen: ersetzt seinen Clip, wenn eindeutig ist, welcher das ist, sonst neu ab Frame `at` der offenen Sequenz */
export function placeHandoff(d: Project, next: Asset, at: number): Placement {
  const id = next.handoff?.id ?? '';
  const spot = id ? findSpot(d, id) : null;
  d.assets[next.id] = next;
  let out: Placement;
  if (spot && typeof spot === 'object') {
    out = inSequence(d, spot.sequence, () => {
      const clip = d.clips[spot.clip] as MediaClip, old = d.assets[clip.assetId];
      const swap = swapSound(d, clip, old, next);
      const captions = renewCaptions(d, clip, old, next, swap);
      const marks = renewMarks(d, clip, old, next);
      if (next.handoff?.marks) d.assets[next.id] = { ...next, handoff: { ...next.handoff, marks } };
      normalizeGroups(d);
      pruneTransitions(d);
      return { id, how: 'replaced', ...(swap.short ? { short: true as const } : {}), clip: clip.id, captions: captions.ids, own: captions.own };
    });
    if (spot.sequence !== activeSequence(d).id) out.sequence = sequencesOf(d).find((s) => s.id === spot.sequence)!.name;
  } else {
    const clip = ops.createMediaClip(next, 'audio', '', d.fps);
    clip.trackId = freeTrack(d, 'audio', at, clip.duration);
    clip.role = 'dialogue';   // damit «Angleichen» und das Ducking ihn kennen, auch auf einer Spur ohne Rolle
    ops.insertClip(d, clip, at);
    const captions = putCaptions(d, d.clips[clip.id] as MediaClip);
    for (const m of next.handoff?.marks ?? []) {
      const f = markFrame(d, clip, m.t);
      if (f !== null) linkMarker(d, f, m.name, [next.id, m.id]);
    }
    out = { id, how: 'new', ...(spot ? { why: spot } : {}), clip: clip.id, captions, own: 0 };
  }
  // Frühere Fassungen, die niemand mehr zeigt, gehen aus dem Projekt (Rückgängig holt sie zurück)
  const shows = (clips: Record<string, Clip> | undefined, a: Asset) => Object.values(clips ?? {}).some((c) => ops.usesAsset(c, a.id));
  const rest = id ? versionsOf(d, id).filter((a) => a.id !== next.id) : [];
  const gone = new Map(rest.filter((a) => !sequencesOf(d).some((s) => shows(clipsIn(d, s.id), a))).map((a) => [a.id, a]));
  if (gone.size) inEachSequence(d, (p) => dropMarks(p, gone));
  for (const a of gone.keys()) delete d.assets[a];
  const older = sequencesOf(d).filter((s) => rest.some((a) => shows(clipsIn(d, s.id), a))).map((s) => s.name);
  if (older.length) out.older = older;
  return out;
}
