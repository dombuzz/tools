/** Welche Videos ein Bild braucht, auch die in verschachtelten Sequenzen (rein). Wiedergabe und Export stellen genau diese bereit. */
import { clipReverse, clipSpeed } from '../model/clipTime';
import { clipsIn } from '../model/tabs';
import type { Clip, Project } from '../model/types';
import type { FrameState } from './evaluate';

export interface VideoUse {
  /** Clip samt dem Weg zu ihm (`VisualLayer.clipId`): Steckt dieselbe Sequenz zweimal im Bild, läuft jedes für sich */
  clipId: string;
  assetId: string;
  srcSeconds: number;
  /** Bildrate der Sequenz, in der er liegt */
  fps: number;
  /** Bild steht: Überblend-Partner ohne Material, auch bei einer Sequenz darum herum */
  hold: boolean;
}
export function videosOf(state: FrameState, fps: number, hold = false): VideoUse[] {
  return state.visual.flatMap((L) => {
    const still = hold || !!L.hold;
    if (L.nested) return videosOf(L.nested.state, L.nested.fps, still);
    return L.kind === 'video' && L.assetId ? [{ clipId: L.clipId, assetId: L.assetId, srcSeconds: L.srcSeconds, fps, hold: still }] : [];
  });
}

/** Liegt der Clip in einer verschachtelten Sequenz? */
export const isInner = (clipId: string): boolean => clipId.includes('/');
/** Clips auf dem Weg zu einer Ebene, der äusserste zuerst; null, wenn es einen davon nicht (mehr) gibt */
export function clipsOnPath(p: Project, clipId: string): Clip[] | null {
  const out: Clip[] = [];
  let clips: Record<string, Clip> | undefined = p.clips;
  for (const id of clipId.split('/')) {
    const c: Clip | undefined = clips?.[id];
    if (!c) return null;
    out.push(c);
    clips = c.kind === 'sequence' ? clipsIn(p, c.sequenceId) : undefined;
  }
  return out;
}
/** Tempo und Richtung aller Clips auf dem Weg zusammengenommen */
export const motionOf = (path: readonly Clip[]): { speed: number; reverse: boolean } => ({
  speed: path.reduce((s, c) => s * clipSpeed(c), 1),
  reverse: path.filter(clipReverse).length % 2 === 1,
});
