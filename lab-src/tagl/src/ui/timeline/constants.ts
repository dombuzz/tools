import type { Track } from '../../model/types';

export const HEADER_W = 212;
/** Leiste der Sequenz-Tabs; kommt zur eingestellten Höhe der Timeline dazu, die Spuren behalten so ihren Platz */
export const TABS_H = 26;
export const RULER_H = 40;
/** Freie Fläche unter den Spuren (Ablegen erzeugt dort neue Spuren) */
export const TAIL_H = 64;
/** Abstand der Clips zum Spurrand */
export const CLIP_PAD = 2;

export const rowHeight = (k: Track['kind'], hV: number, hA: number) => (k === 'audio' ? hA : k === 'caption' ? Math.min(hV, 44) : hV);

export interface Row {
  track: Track;
  /** Abstand zur ersten Spur in px */
  top: number;
  height: number;
}

export function layoutRows(tracks: readonly Track[], hV: number, hA: number): Row[] {
  let top = 0;
  return tracks.map((track) => {
    const height = rowHeight(track.kind, hV, hA);
    const r = { track, top, height };
    top += height;
    return r;
  });
}
