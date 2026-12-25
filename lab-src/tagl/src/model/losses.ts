/**
 * Was eine Schnittliste (interchange.ts) weglässt oder nur annähert. Der Export-Dialog zählt es auf, jede Stelle einmal, mit Zeit und Namen.
 */
import { isAutomated, busInUse, BUS_IDS, masterGainOf, normalizeEq } from './audioMix';
import { clipLabel, holdsPitch, isSound, type TimedClip } from './clipKinds';
import { fxIsNeutral, normalizeBlend, resolveFx } from './color';
import { isCompressing } from './compressor';
import { groupPath } from './groups';
import { assetHasAudio, hasEmbeddedAudio } from './links';
import { MAX_SEQUENCE_DEPTH } from './nesting';
import { activeSequence } from './tabs';
import { framesToTimecode } from './timecode';
import { trackLabel } from './tracks';
import { ANIM_PROPS, type Clip, type Project, type Track } from './types';

/** left = fehlt in der Liste, near = steht nur ungefähr darin */
export type LossKind = 'left' | 'near';

/** In der Reihenfolge der Anzeige: Einzahl, Mehrzahl (fehlt = gleich) */
const WHAT = {
  nested: ['left', 'Sequenz, nicht aufgelöst', 'Sequenzen, nicht aufgelöst'],
  deep: ['left', `Sequenz, tiefer als ${MAX_SEQUENCE_DEPTH} Ebenen`, `Sequenzen, tiefer als ${MAX_SEQUENCE_DEPTH} Ebenen`],
  ring: ['left', 'Sequenz, die sich selbst enthält', 'Sequenzen, die sich selbst enthalten'],
  missing: ['left', 'Sequenz, die es nicht mehr gibt', 'Sequenzen, die es nicht mehr gibt'],
  title: ['left', 'Titel'],
  lowerThird: ['left', 'Einblender'],
  caption: ['left', 'Untertitel'],
  adjustment: ['left', 'Einstellungsebene', 'Einstellungsebenen'],
  disabled: ['left', 'deaktivierter Clip', 'deaktivierte Clips'],
  hidden: ['left', 'stumme oder ausgeblendete Spur einer Sequenz', 'stumme oder ausgeblendete Spuren von Sequenzen'],
  short: ['left', 'Clip, kürzer als ein Bild', 'Clips, kürzer als ein Bild'],
  embedded: ['left', 'Videoclip mit eigenem Ton (nur das Bild kommt mit)', 'Videoclips mit eigenem Ton (nur das Bild kommt mit)'],
  fx: ['left', 'Clip mit Farbkorrektur oder Effekten', 'Clips mit Farbkorrektur oder Effekten'],
  motion: ['left', 'Clip mit Lage, Grösse, Drehung oder Deckkraft', 'Clips mit Lage, Grösse, Drehung oder Deckkraft'],
  blend: ['left', 'Clip mit Mischmodus', 'Clips mit Mischmodus'],
  group: ['left', 'Spurgruppe mit Mischmodus oder Deckkraft', 'Spurgruppen mit Mischmodus oder Deckkraft'],
  fade: ['left', 'Clip mit Ein- oder Ausblendung', 'Clips mit Ein- oder Ausblendung'],
  dip: ['left', 'Übergang über Schwarz', 'Übergänge über Schwarz'],
  gain: ['left', 'Clip mit eigenem Pegel', 'Clips mit eigenem Pegel'],
  pitch: ['left', 'Clip mit gehaltener Tonhöhe', 'Clips mit gehaltener Tonhöhe'],
  strip: ['left', 'Spur mit Mixer-Einstellungen', 'Spuren mit Mixer-Einstellungen'],
  master: ['left', 'Sequenz mit Master- oder Buseinstellungen', 'Sequenzen mit Master- oder Buseinstellungen'],
  late: ['near', 'Überblendung beginnt erst am Schnitt (davor fehlt Material oder Platz)', 'Überblendungen beginnen erst am Schnitt (davor fehlt Material oder Platz)'],
  freeze: ['near', 'Überblendung ohne genug Material (Tagl hält das Bild an)', 'Überblendungen ohne genug Material (Tagl hält das Bild an)'],
  over: ['near', 'Überblendung am Rand einer Sequenz, in die noch ein Schnitt daraus fällt (er fehlt)', 'Überblendungen am Rand einer Sequenz, in die noch ein Schnitt daraus fällt (er fehlt)'],
  shorter: ['near', 'verkürzte Überblendung', 'verkürzte Überblendungen'],
  hard: ['near', 'Übergang, der zum harten Schnitt wird', 'Übergänge, die zu harten Schnitten werden'],
  dissolve: ['near', 'Wischen, Zoom oder Unschärfe als Überblendung (die Art steht im Kommentar)'],
  custom: ['near', 'Wischen, Zoom oder Unschärfe als eigene Übergangsart (nicht jedes Programm kennt sie)'],
  tempo: ['near', 'Tempo auf 0,1 Bilder je Sekunde gerundet', 'Tempi auf 0,1 Bilder je Sekunde gerundet'],
  round: ['near', 'Quellzeit auf ganze Bilder gerundet', 'Quellzeiten auf ganze Bilder gerundet'],
} as const satisfies Record<string, readonly [LossKind, string, string?]>;
export type What = keyof typeof WHAT;

/** Weg zu einer inneren Sequenz: Kennungen aller darum herum und die Namen, durch die man zu ihr kommt */
export interface Within {
  ids: readonly string[];
  names: readonly string[];
}
export const TOP: Within = { ids: [], names: [] };

/** Stelle im Projekt. Mehrmals dieselbe (`key`) zählt einmal, auch wenn ihre Sequenz mehrmals vorkommt */
export interface Spot {
  key: string;
  text: string;
}
const inside = (at: Within) => at.names.map((n) => `${n}: `).join('');
export const clipSpot = (p: Project, at: Within, c: Clip): Spot => ({ key: `${activeSequence(p).id}/${c.id}`, text: `${inside(at)}${framesToTimecode(c.start, p.fps)} «${clipLabel(c)}»` });
export const trackSpot = (p: Project, at: Within, t: Track): Spot => ({ key: `${activeSequence(p).id}/${t.id}`, text: `${inside(at)}${trackLabel(p, t.id)} «${t.name}»` });

export interface Loss {
  what: What;
  kind: LossKind;
  count: number;
  /** passt hinter die Zahl: «2 Untertitel» */
  label: string;
  places: string[];
}
/** Sammelt Verluste und zählt sie am Schluss auf */
export class Losses {
  private found = new Map<What, Map<string, string>>();
  add(what: What, spot: Spot) {
    (this.found.get(what) ?? this.found.set(what, new Map()).get(what)!).set(spot.key, spot.text);
  }
  list(): Loss[] {
    return (Object.keys(WHAT) as What[]).flatMap((what) => {
      const places = [...(this.found.get(what)?.values() ?? [])];
      const [kind, one, many = one] = WHAT[what] as readonly [LossKind, string, string?];
      return places.length ? [{ what, kind, count: places.length, label: places.length === 1 ? one : many, places }] : [];
    });
  }
}
/** Zahl der Stellen einer Art (Standard: alles, was fehlt oder angenähert ist) */
export const countLosses = (list: readonly Loss[], kind?: LossKind): number => list.reduce((n, l) => n + (!kind || l.kind === kind ? l.count : 0), 0);

/** Fehlt der Clip ganz? null = er kommt mit, wenigstens als Schnitt */
export function wholeLoss(c: Clip): What | null {
  switch (c.kind) {
    case 'text': return 'title';
    case 'lowerThird':
    case 'caption':
    case 'adjustment': return c.kind;
    default: return null;
  }
}
/** Medium oder Sequenz: kommt wenigstens als Schnitt mit */
export const isCut = (c: Clip): c is TimedClip => wholeLoss(c) === null;
/** Was von einem übertragenen Clip fehlt. `next` = liegt direkt dahinter noch einer? */
export function clipLosses(p: Project, c: Clip, next: boolean): What[] {
  const out: What[] = [];
  const moves = (...props: readonly (keyof Clip['keyframes'])[]) => props.some((k) => c.keyframes[k]?.length);
  if (isSound(c)) {
    if (c.gain !== 1 || moves('gain')) out.push('gain');
    if (holdsPitch(c)) out.push('pitch');
  } else {
    const { x, y, scale, rotation, opacity } = c.transform;
    if (!fxIsNeutral(resolveFx(c.fx), !!c.fx?.lutId && !!p.luts?.[c.fx.lutId])) out.push('fx');
    if (x || y || rotation || scale !== 1 || opacity !== 1 || moves(...ANIM_PROPS)) out.push('motion');
    if (normalizeBlend(c.blend) !== 'normal') out.push('blend');
    if (ownSound(p, c)) out.push('embedded');
  }
  const ends = [c.transitionIn?.kind, next ? undefined : c.transitionOut?.kind]; // am Schnitt trägt der spätere Clip den Übergang
  if (c.fadeIn || c.fadeOut || c.transitionIn?.kind === 'fade' || c.transitionOut?.kind === 'fade') out.push('fade');
  if (ends.includes('dipToBlack')) out.push('dip');
  return out;
}
/** Bringt dieser Videoclip seinen Ton selbst mit (ältere Projekte)? */
export const ownSound = (p: Project, c: Clip): boolean => hasEmbeddedAudio(c) && 'assetId' in c && assetHasAudio(p.assets[c.assetId]);

export function trackLosses(p: Project, t: Track): What[] {
  if (t.kind !== 'audio') return groupPath(p.groups, t.groupId).some((g) => p.groups![g].isolated && (normalizeBlend(p.groups![g].blend) !== 'normal' || (p.groups![g].opacity ?? 1) !== 1)) ? ['group'] : [];
  const { lowGainDb, midGainDb, highGainDb } = normalizeEq(t.eq);
  return t.gain !== 1 || t.pan || lowGainDb || midGainDb || highGainDb || isAutomated(t) || isCompressing(t.compressor) || t.compressor?.makeup || t.sends ? ['strip'] : [];
}
export const sequenceLosses = (p: Project): What[] => (masterGainOf(p) !== 1 || BUS_IDS.some((id) => busInUse(p, id)) ? ['master'] : []);
export const sequenceSpot = (p: Project): Spot => ({ key: activeSequence(p).id, text: `«${activeSequence(p).name}»` });
