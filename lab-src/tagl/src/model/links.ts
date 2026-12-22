// Verknüpfte Clips (Bild + Ton desselben Videos): gemeinsame `link`-Kennung. Reine Funktionen, kein DOM.
import { newId } from './ids';
import { addClipFromRange, addTrack, isFree, moveTrack, type RangeArgs } from './ops';
import type { Asset, Clip, Project } from './types';

/** Hat das Medium (vermutlich) Ton? Unbekannt (ältere Projekte) gilt als ja. */
export function assetHasAudio(a: Asset | undefined): boolean {
  return !!a && a.kind === 'video' && a.audio !== false;
}

/** Alle Clips mit derselben Verknüpfung (ohne den Clip selbst). */
export function linkedPartners(p: Project, id: string): Clip[] {
  const c = p.clips[id];
  if (!c?.link) return [];
  return Object.values(p.clips).filter((o) => o.id !== id && o.link === c.link);
}

/** Auswahl um alle verknüpften Clips erweitern (Reihenfolge: zuerst die Auswahl). */
export function expandLinks(p: Project, ids: readonly string[]): string[] {
  const links = new Set<string>();
  for (const id of ids) {
    const l = p.clips[id]?.link;
    if (l) links.add(l);
  }
  if (!links.size) return [...ids];
  const out = [...ids];
  const have = new Set(ids);
  for (const c of Object.values(p.clips)) if (c.link && links.has(c.link) && !have.has(c.id)) out.push(c.id);
  return out;
}

/** Verknüpfungen mit nur einem Mitglied entfernen (nach Löschen/Kopieren). */
export function pruneLinks(p: Project) {
  const count = new Map<string, number>();
  for (const c of Object.values(p.clips)) if (c.link) count.set(c.link, (count.get(c.link) ?? 0) + 1);
  for (const c of Object.values(p.clips)) if (c.link && (count.get(c.link) ?? 0) < 2) delete c.link;
}

/** Kopien (Teilen, Duplizieren) bekommen je Original-Verknüpfung eine neue gemeinsame Kennung. */
export function relinkCopies(p: Project, pairs: ReadonlyArray<readonly [string, string]>) {
  const map = new Map<string, string>();
  for (const [orig, copy] of pairs) {
    const l = p.clips[orig]?.link;
    const c = p.clips[copy];
    if (!l || !c) continue;
    if (!map.has(l)) map.set(l, newId('link'));
    c.link = map.get(l);
  }
}

/** Audiospur unterhalb der Videospur: erste freie darunter, sonst neue direkt unter der Videospur. */
export function audioTrackBelow(p: Project, videoTrackId: string, start: number, dur: number, needFree: boolean): string {
  const vi = p.tracks.findIndex((t) => t.id === videoTrackId);
  for (let i = vi + 1; i < p.tracks.length; i++) {
    const t = p.tracks[i];
    if (t.kind === 'audio' && !t.locked && (!needFree || isFree(p, t.id, start, dur))) return t.id;
  }
  const id = addTrack(p, 'audio');
  moveTrack(p, id, vi + 1);
  return id;
}

/**
 * Wie `addClipFromRange`, aber ein Video mit Ton wird als verknüpftes Paar eingefügt: Bild auf der Videospur
 * (Clip-Pegel 0) und der Ton als eigener Clip auf einer Audiospur darunter. Gibt den Videoclip zurück.
 */
export function addVideoWithAudio(p: Project, a: RangeArgs): Clip | null {
  const asset = p.assets[a.assetId];
  const track = p.tracks.find((t) => t.id === a.trackId);
  const both = (a.mode ?? 'both') === 'both';
  if (!asset || !track || track.kind !== 'video' || !both || !assetHasAudio(asset)) return addClipFromRange(p, a);
  const video = addClipFromRange(p, { ...a, mode: 'video' });
  if (!video) return null;
  const placement = a.placement ?? 'free';
  const tid = audioTrackBelow(p, a.trackId, video.start, video.duration, placement === 'free');
  const audio = addClipFromRange(p, { ...a, trackId: tid, mode: 'audio', timelineStartFrame: video.start });
  if (!audio) {
    video.gain = 1;
    return video;
  }
  const link = newId('link');
  video.link = link;
  audio.link = link;
  return video;
}
