/**
 * Eine Spur als Folge von Medien-Stücken, wie sie eine EDL braucht (rein).
 *
 * Verschachtelte Sequenzen lassen sich dabei auflösen: An ihrer Stelle stehen dann die Medien, die sie dort zeigt, mit umgerechneter Quellzeit,
 * verrechnetem Tempo und den Übergängen, die in ihrem Ausschnitt liegen. Die Schnitte fallen auf dieselben Bilder wie in Vorschau und Export
 * (engine/evaluate.ts). Eine EDL hat nur eine Ebene; liegen in einer Sequenz mehrere Spuren übereinander, entsteht je Spur eine: Die unterste
 * Bildspur (A1 beim Ton) kommt zu den übrigen Clips der äusseren Spur, die weiteren auf Ebene 2, 3 …
 */
import { trackAudible } from './audioMix';
import { clipReverse, clipSpeed } from './clipTime';
import { clipLosses, clipSpot, ownSound, sequenceLosses, sequenceSpot, trackLosses, trackSpot, wholeLoss, type Spot, type What, type Within } from './losses';
import { MAX_SEQUENCE_DEPTH, sequenceFrames } from './nesting';
import { clipEnd, clipsOnTrack } from './ops';
import { activeSequence, viewOf } from './tabs';
import { audioTracks, captionTracks, visualTracks } from './tracks';
import { headFrames, isOverlap, tailFrames } from './transitions';
import type { Clip, MediaClip, Project, SequenceClip, Track, TransitionKind } from './types';

/** Ein Stück eines Mediums; alle Zeiten in Bildern der Sequenz, für die die Liste gilt */
export interface Cut {
  clip: MediaClip;
  start: number;
  end: number;
  /** unteres Ende des Ausschnitts der Quelle (Bruchteile möglich), auch rückwärts */
  src: number;
  speed: number;
  reverse: boolean;
  spot: Spot;
  /** Namen der Sequenzen, aus denen es kommt, äusserste zuerst */
  from: readonly string[];
}
/** Übergang an einem Schnitt; `at` = erstes Bild des kommenden Stücks, dazu die Bilder davor und danach. Gezählt wird er beim kommenden Clip */
export interface Join {
  at: number;
  head: number;
  tail: number;
  kind: TransitionKind;
  spot: Spot;
  /** Daneben liegt eine Sequenz. Ihr fehlt das Material dafür (freeze), oder es kommt darin noch während des Übergangs der nächste Schnitt (over) */
  edge?: 'freeze' | 'over';
}
/** Etwas, das der Liste fehlt oder nur ungefähr stimmt, und wo */
export interface Miss {
  what: What;
  spot: Spot;
  start: number;
  end: number;
  /** ein ganzer Clip fehlt: Er steht als Kommentar in der EDL, mit den Sequenzen darum herum */
  clip?: Clip;
  from?: readonly string[];
}
export interface Layer {
  cuts: Cut[];
  joins: Join[];
  misses: Miss[];
}
const empty = (): Layer => ({ cuts: [], joins: [], misses: [] });

export interface Inner {
  view: Project;
  at: Within;
}
/** Sequenz hinter einem Clip, oder warum sie nicht aufgeht. Ringe und zu tiefe lässt das Modell nicht zu; hier darf trotzdem nie etwas endlos laufen */
export function innerOf(p: Project, c: SequenceClip, at: Within): Inner | 'ring' | 'deep' | 'missing' {
  const ids = [...at.ids, activeSequence(p).id];
  if (ids.includes(c.sequenceId)) return 'ring';
  if (ids.length > MAX_SEQUENCE_DEPTH) return 'deep';
  const view = viewOf(p, c.sequenceId);
  return view ? { view, at: { ids, names: [...at.names, activeSequence(view).name] } } : 'missing';
}

/** So viele Bilder hätte ein Ausschnitt vor seinem Anfang (`before`) bzw. nach seinem Ende noch; `total` = Länge der Quelle, null = Standbild */
export function handle(c: { srcIn: number; duration: number; speed?: number; reverse?: boolean }, before: boolean, total: number | null): number {
  if (total === null) return Infinity;
  const { srcIn, speed = 1, reverse = false } = c;
  return Math.max(0, Math.floor((before === reverse ? (total - srcIn) / speed - c.duration : srcIn / speed) + 1e-3));
}
/** Fehlt einer Überblendung auf einer Seite das Material? Tagl hält dann das erste oder letzte Bild an */
export function isHeld(p: Project, prev: Clip, c: Clip, duration: number): boolean {
  const spare = (x: Clip, before: boolean) => (x.kind === 'sequence' ? handle(x, before, sequenceFrames(p, x.sequenceId)) : x.kind === 'video' || x.kind === 'audio' ? handle(x, before, (p.assets[x.assetId]?.duration ?? Infinity) * p.fps) : Infinity);
  return spare(c, true) < headFrames(duration) || spare(prev, false) < tailFrames(duration);
}

/** Ebenen einer Spur, unterste zuerst; die erste gibt es immer. `flat` = verschachtelte Sequenzen auflösen */
export function layersOf(p: Project, t: Track, flat: boolean, at: Within = { ids: [], names: [] }): Layer[] {
  const layers = [empty()];
  const clips = clipsOnTrack(p, t.id);
  /** aufgelöste Sequenzen: der Clip und was von ihr auf der ersten Ebene liegt, noch in ihren eigenen Zeiten */
  const opened = new Map<Clip, { fps: number; base?: Layer }>();
  /** Läuft am Rand von `c` dasselbe Medium noch `by` Bilder weiter (`before`: schon so lange vorher)? */
  const runsOn = (c: Clip, before: boolean, by: number) => {
    const { fps, base } = opened.get(c) ?? {};
    if (c.kind !== 'sequence' || !base || !by) return true;
    const from = before ? c.start - by : c.start, to = before ? clipEnd(c) : clipEnd(c) + by;
    const wide = { ...c, start: from, duration: to - from, srcIn: before === clipReverse(c) ? c.srcIn : c.srcIn - by * clipSpeed(c) };
    return through(wide, p.fps, fps!, base).cuts.some((x) => (before ? x.start === from && x.end > c.start : x.start < clipEnd(c) && x.end === to));
  };
  clips.forEach((c, i) => {
    const prev = clips[i - 1], next = clips[i + 1], end = clipEnd(c), spot = clipSpot(p, at, c);
    const miss = (what: What, clip?: Clip) => void layers[0].misses.push({ what, spot, start: c.start, end, ...(clip ? { clip, from: at.names } : {}) });
    const tr = !c.disabled && c.transitionIn && isOverlap(c.transitionIn.kind) && prev && clipEnd(prev) === c.start ? c.transitionIn : null;
    const join = (edge?: Join['edge']) => tr && layers[0].joins.push({ at: c.start, head: headFrames(tr.duration), tail: tailFrames(tr.duration), kind: tr.kind, spot, ...(edge ? { edge } : {}) });
    const inner = c.kind !== 'sequence' ? null : flat ? innerOf(p, c, at) : 'nested';
    const why = c.disabled ? 'disabled' : typeof inner === 'string' ? inner : wholeLoss(c);
    if (why) {
      miss(why, c);
      join();
      return;
    }
    if (c.kind === 'sequence' && inner && typeof inner !== 'string') {
      const all = contents(inner.view, t.kind === 'audio', inner.at).map((base) => ({ base, l: through(c, p.fps, inner.view.fps, base) }));
      const full = all.filter(({ l }) => l.cuts.length);
      opened.set(c, { fps: inner.view.fps, base: full[0]?.base });
      for (const { l } of all) if (!l.cuts.length) layers[0].misses.push(...l.misses);
      full.forEach(({ l }, n) => {
        const to = (layers[n] ??= empty());
        to.cuts.push(...l.cuts);
        to.joins.push(...l.joins);
        to.misses.push(...l.misses);
        // Ein Übergang vom oder zum Nachbarn gehört zur ersten Ebene, die übrigen beginnen und enden hart
        if (!n) return;
        const edge = (x: Clip | undefined, meets: boolean) => {
          if (x?.transitionIn && isOverlap(x.transitionIn.kind) && meets) to.misses.push({ what: 'hard', spot: clipSpot(p, at, x), start: x.start, end: x.start + 1 });
        };
        edge(prev && clipEnd(prev) === c.start ? c : undefined, l.cuts.some((x) => x.start === c.start));
        edge(next?.start === end ? next : undefined, l.cuts.some((x) => x.end === end));
      });
    } else if (c.kind === 'video' || c.kind === 'audio' || c.kind === 'image') {
      const still = c.kind === 'image';
      layers[0].cuts.push({ clip: c, start: c.start, end, src: still ? 0 : c.srcIn, speed: still ? 1 : clipSpeed(c), reverse: !still && clipReverse(c), spot, from: at.names });
    }
    for (const what of clipLosses(p, c, next?.start === end)) miss(what);
    if (!tr || (c.kind !== 'sequence' && prev.kind !== 'sequence')) return void join();
    join(isHeld(p, prev, c, tr.duration) ? 'freeze' : runsOn(c, true, headFrames(tr.duration)) && runsOn(prev, false, tailFrames(tr.duration)) ? undefined : 'over');
  });
  for (const what of trackLosses(p, t)) layers[0].misses.push({ what, spot: trackSpot(p, at, t), start: 0, end: Infinity });
  return layers;
}

/** Bild oder Ton einer inneren Sequenz, alle Spuren von unten nach oben */
function contents(p: Project, sound: boolean, at: Within): Layer[] {
  const rest = empty();
  const add = (what: What, spot: Spot, c?: Clip) => rest.misses.push({ what, spot, start: c?.start ?? 0, end: c ? clipEnd(c) : Infinity });
  const layers = (sound ? audioTracks(p) : visualTracks(p)).flatMap((t) => {
    if (sound ? trackAudible(p, t) : !t.muted) return layersOf(p, t, true, at);
    if (clipsOnTrack(p, t.id).length) add('hidden', trackSpot(p, at, t));
    return [];
  });
  if (sound) {
    for (const t of visualTracks(p)) if (trackAudible(p, t)) for (const c of clipsOnTrack(p, t.id)) if (!c.disabled && ownSound(p, c)) add('embedded', clipSpot(p, at, c), c);
    for (const what of sequenceLosses(p)) add(what, sequenceSpot(p));
  } else for (const t of captionTracks(p)) if (!t.muted) for (const c of clipsOnTrack(p, t.id)) add('caption', clipSpot(p, at, c), c);
  return [...layers, rest];
}

const MIRROR: Partial<Record<TransitionKind, TransitionKind>> = { wipeLeft: 'wipeRight', wipeRight: 'wipeLeft' };
const EPS = 1e-6;
/**
 * Eine Ebene der inneren Sequenz, gesehen durch den Clip, der sie zeigt: Ausschnitt, Tempo, Richtung und Bildrate verrechnet.
 * `fps` = Bildrate aussen, `own` = die der inneren
 */
function through(n: SequenceClip, fps: number, own: number, l: Layer): Layer {
  const s = clipSpeed(n), rev = clipReverse(n), k = fps / own;
  /** Stelle der inneren in Bildern ab dem Anfang des Clips; Bruchteile und Werte ausserhalb sind möglich */
  const pos = (x: number) => (x * k - n.srcIn) / s;
  /** … und das Bild aussen, bei dem ein Schnitt dort zu sehen ist: evaluate.ts zeigt immer das Bild, das schon begonnen hat */
  const edge = (x: number) => n.start + Math.min(n.duration, Math.max(0, rev ? Math.floor(n.duration - 1 - pos(x) + (EPS * k) / s) + 1 : Math.ceil(pos(x) - (EPS * k) / s)));
  const seen = (from: number, to: number) => pos(from) < n.duration - EPS && pos(to) > EPS;
  const span = (from: number, to: number): [number, number] => (rev ? [edge(to), edge(from)] : [edge(from), edge(to)]);
  const out: Layer = { cuts: [], joins: [], misses: [] };
  for (const m of l.misses) if (seen(m.start, m.end)) {
    const [start, end] = span(m.start, m.end);
    out.misses.push({ ...m, start, end });
  }
  for (const c of l.cuts) {
    if (!seen(c.start, c.end)) continue;
    const [start, end] = span(c.start, c.end);
    if (end <= start) {
      out.misses.push({ what: 'short', spot: c.spot, start, end: start, clip: c.clip, from: c.from });
      continue;
    }
    if (c.clip.kind === 'image') {
      out.cuts.push({ ...c, start, end });
      continue;
    }
    // Welchen Teil des inneren Stücks spielen diese Bilder (in seinen Bildern ab seinem Anfang)? Rückwärts liegt das untere Ende der Quelle hinten
    const time = (f: number) => (n.srcIn + (rev ? n.duration - (f - n.start) : f - n.start) * s) / k - c.start;
    const low = c.reverse ? c.end - c.start - time(rev ? start : end) : time(rev ? end : start);
    out.cuts.push({ ...c, start, end, src: (c.src + Math.max(0, low) * c.speed) * k, speed: c.speed * s, reverse: rev !== c.reverse });
  }
  for (const j of l.joins) {
    const at = edge(j.at), [from, to] = span(j.at - j.head, j.at + j.tail);
    if (from === to) continue; // so kurz, dass ihn kein Bild zeigt
    if (at > n.start && at < clipEnd(n)) out.joins.push({ ...j, at, head: at - from, tail: to - at, kind: (rev && MIRROR[j.kind]) || j.kind });
    else out.misses.push({ what: 'hard', spot: j.spot, start: at, end: at }); // mitten im Übergang angeschnitten
  }
  return out;
}
