/**
 * Spur-Begriffe wie in Premiere Pro (rein): Nummerierung V1/A1, Zielspuren, Sync-Sperre, Quell-Zuordnung.
 * Bildspuren (Video und Grafik) zählen von UNTEN nach oben, Tonspuren von OBEN nach unten.
 */
import type { ClipKind, Project, Track, TrackKind } from './types';

/** Bildspur: Video- und Grafikspuren nehmen denselben Inhalt auf und werden gemeinsam nummeriert. */
export const isVisualTrack = (k: TrackKind): boolean => k === 'video' || k === 'graphic';
export const isVisualClip = (k: ClipKind): boolean => k !== 'audio' && k !== 'caption';

/** V1 zuerst (unterste Bildspur) */
export const visualTracks = (p: Project): Track[] => p.tracks.filter((t) => isVisualTrack(t.kind)).reverse();
/** A1 zuerst (oberste Tonspur) */
export const audioTracks = (p: Project): Track[] => p.tracks.filter((t) => t.kind === 'audio');
export const captionTracks = (p: Project): Track[] => p.tracks.filter((t) => t.kind === 'caption').reverse();

export type TrackFamily = 'V' | 'A' | 'C';
export const familyOf = (k: TrackKind): TrackFamily => (k === 'audio' ? 'A' : k === 'caption' ? 'C' : 'V');
export const familyTracks = (p: Project, f: TrackFamily): Track[] => (f === 'A' ? audioTracks(p) : f === 'C' ? captionTracks(p) : visualTracks(p));

/** Nummer innerhalb der Gattung, 1-basiert (V1, A1 …); 0 = unbekannt */
export function trackNumber(p: Project, trackId: string): number {
  const t = p.tracks.find((x) => x.id === trackId);
  return t ? familyTracks(p, familyOf(t.kind)).findIndex((x) => x.id === trackId) + 1 : 0;
}
export function trackLabel(p: Project, trackId: string): string {
  const t = p.tracks.find((x) => x.id === trackId);
  return t ? `${familyOf(t.kind)}${trackNumber(p, trackId)}` : '';
}

/** Zielspur? Ohne ausdrückliche Wahl gelten die unterste Bildspur und alle Tonspuren (Premiere-Vorgabe). */
export function isTargeted(p: Project, t: Track): boolean {
  if (t.target !== undefined) return t.target;
  if (t.kind === 'audio') return true;
  if (t.kind === 'caption') return false;
  return visualTracks(p)[0]?.id === t.id;
}
export const targetedTracks = (p: Project): Track[] => p.tracks.filter((t) => isTargeted(p, t));

/** Rückt die Spur bei Einfügen/Ripple mit? (gesperrte Spuren nie) */
export const isSyncLocked = (t: Track): boolean => !t.locked && t.syncLock !== false;

/** Alle Spuren, die bei einem Ripple mitrücken; `own` (direkt bearbeitete Spuren) immer, sofern nicht gesperrt. */
export function rippleTracks(p: Project, own: Iterable<string> = []): Set<string> {
  const o = new Set(own);
  return new Set(p.tracks.filter((t) => !t.locked && (o.has(t.id) || isSyncLocked(t))).map((t) => t.id));
}

/** Spur um `d` Plätze in ihrer Gattung verschieben (Bild: +1 = nach oben, Ton: +1 = nach unten); null am Rand. */
export function offsetTrack(p: Project, trackId: string, d: number): string | null {
  const t = p.tracks.find((x) => x.id === trackId);
  if (!t) return null;
  const list = familyTracks(p, familyOf(t.kind));
  return list[list.findIndex((x) => x.id === trackId) + d]?.id ?? null;
}

/**
 * Quell-Zuordnung (Source Patching): auf welche Spur gehen Bild und Ton aus dem Quellmonitor?
 * undefined = Vorgabe (V1 bzw. A1), null = aus. Verschwundene Spuren fallen auf die Vorgabe zurück.
 */
export function resolvePatch(p: Project, patchV: string | null | undefined, patchA: string | null | undefined): { video: string | null; audio: string | null } {
  const pick = (want: string | null | undefined, list: Track[]) => (want === null ? null : list.find((t) => t.id === want)?.id ?? list[0]?.id ?? null);
  return { video: pick(patchV, visualTracks(p)), audio: pick(patchA, audioTracks(p)) };
}
