/** Einteilung der Clip-Arten: Was liegt auf einer Audiospur, was läuft durch eine Quelle? */
import { clipSpeed } from './clipTime';
import type { Clip, ClipKind, MediaClip, SequenceClip, TrackKind } from './types';

/** Nur zu hören: Ton-Clip oder Tonhälfte einer verschachtelten Sequenz */
export const isSound = (c: Clip): boolean => c.kind === 'audio' || (c.kind === 'sequence' && c.sound === true);

export type TimedClip = MediaClip | SequenceClip;
/** Läuft durch eine Quelle (Medium oder Sequenz): kennt Quellzeit, Tempo und Richtung */
export const isTimed = (c: Clip): c is TimedClip => c.kind === 'video' || c.kind === 'audio' || c.kind === 'sequence';

/** Wie der Clip in der Timeline heisst: Titel und Untertitel nach ihrer ersten Zeile */
export const clipLabel = (c: Clip): string =>
  c.kind === 'lowerThird' ? `${c.name}: ${c.lowerThird.title}` : c.kind === 'text' ? c.text.text.split('\n')[0] : c.kind === 'caption' ? c.caption.text.split('\n')[0] : c.name;

/** Passt ein Clip auf diese Spur? */
export function canPlace(trackKind: TrackKind, clipKind: ClipKind, sound = false): boolean {
  switch (trackKind) {
    case 'audio':
      return clipKind === 'audio' || (clipKind === 'sequence' && sound);
    case 'caption':
      return clipKind === 'caption';
    case 'video':
    case 'graphic': // Bildspuren nehmen jeden sichtbaren Inhalt auf (wie V1, V2 … in Premiere)
      return clipKind !== 'audio' && clipKind !== 'caption' && !(clipKind === 'sequence' && sound);
  }
}
/** Passt dieser Clip auf diese Spur? */
export const fitsTrack = (trackKind: TrackKind, c: { kind: ClipKind; sound?: boolean }): boolean => canPlace(trackKind, c.kind, c.sound === true);

/** Eine Sequenz als Tonquelle: So heisst sie dort, wo sonst die Kennung eines Mediums steht */
export const mixId = (sequenceId: string): string => `seq:${sequenceId}`;
/** Umkehrung von `mixId`; null = gewöhnliches Medium */
export const sequenceOfMix = (assetId: string): string | null => (assetId.startsWith('seq:') ? assetId.slice(4) : null);
/**
 * Eine Tonquelle (Medium oder `mixId`) bei anderem Tempo, aber gleicher Tonhöhe. Ihre Zeit ist die gespielte: Sekunde 1 ist das, was nach einer
 * Sekunde klingt. Gelesen wird sie deshalb immer mit Tempo 1.
 */
export const holdId = (source: string, speed: number): string => `hold:${speed}:${source}`;
/** Umkehrung von `holdId`; null = nicht gehalten */
export function heldSource(id: string): { source: string; speed: number } | null {
  if (!id.startsWith('hold:')) return null;
  const at = id.indexOf(':', 5);
  return { source: id.slice(at + 1), speed: Number(id.slice(5, at)) };
}
/** Bleibt die Tonhöhe dieses Clips trotz anderem Tempo gleich? */
export const holdsPitch = (c: Clip): boolean => isTimed(c) && c.holdPitch === true && clipSpeed(c) !== 1;
/** Quelle eines Clips: Medium oder Sequenz; undefined = keine (Titel, Bild ohne Zeit zählt als Medium) */
export const sourceIdOf = (c: Clip): string | undefined => ('assetId' in c ? c.assetId : c.kind === 'sequence' ? mixId(c.sequenceId) : undefined);
