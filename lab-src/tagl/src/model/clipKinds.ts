/** Einteilung der Clip-Arten: Was liegt auf einer Audiospur, was läuft durch eine Quelle? */
import type { Clip, ClipKind, MediaClip, SequenceClip, TrackKind } from './types';

/** Nur zu hören: Ton-Clip oder Tonhälfte einer verschachtelten Sequenz */
export const isSound = (c: Clip): boolean => c.kind === 'audio' || (c.kind === 'sequence' && c.sound === true);

export type TimedClip = MediaClip | SequenceClip;
/** Läuft durch eine Quelle (Medium oder Sequenz): kennt Quellzeit, Tempo und Richtung */
export const isTimed = (c: Clip): c is TimedClip => c.kind === 'video' || c.kind === 'audio' || c.kind === 'sequence';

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
/** Quelle eines Clips: Medium oder Sequenz; undefined = keine (Titel, Bild ohne Zeit zählt als Medium) */
export const sourceIdOf = (c: Clip): string | undefined => ('assetId' in c ? c.assetId : c.kind === 'sequence' ? mixId(c.sequenceId) : undefined);
