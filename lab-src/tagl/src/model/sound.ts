/**
 * Essential Sound, rein rechnerisch: Rollen von Spuren und Clips und das Angleichen der Clip-Lautheit. Gemessen wird in
 * export/soundRun.ts, das Ducking steht in ducking.ts.
 */
import { hasAudio, trackAudible } from './audioMix';
import { GAIN_MAX, clampGain } from './level';
import { isSound } from './clipKinds';
import { hasEmbeddedAudio } from './links';
import type { AudioRole, Clip, Project, Track } from './types';

/** Rollen und die Lautheit (LUFS), auf die ein Clip dieser Rolle gebracht wird. Der ganze Mix kommt danach auf −23 LUFS. */
export const ROLES: readonly { id: AudioRole; label: string; lufs: number }[] = [
  { id: 'dialogue', label: 'Dialog', lufs: -23 },
  { id: 'music', label: 'Musik', lufs: -25 },
  { id: 'sfx', label: 'SFX', lufs: -21 },
  { id: 'ambience', label: 'Atmo', lufs: -30 },
];
export const cleanRole = (r: unknown): AudioRole | undefined => ROLES.find((x) => x.id === r)?.id;
export const roleLabel = (r: AudioRole | undefined): string => ROLES.find((x) => x.id === r)?.label ?? 'Keine';

/** Trägt der Clip Ton? (reine Bild-Clips nicht, ihr Ton liegt im verknüpften Clip) */
export const hasSound = (c: Clip): boolean => isSound(c) || hasEmbeddedAudio(c);
const trackOf = (p: Pick<Project, 'tracks'>, c: Clip): Track | undefined => p.tracks.find((t) => t.id === c.trackId);
/** Rolle eines Clips: seine eigene, sonst die seiner Spur */
export const roleOf = (p: Pick<Project, 'tracks'>, c: Clip): AudioRole | undefined => c.role ?? trackOf(p, c)?.role;

/** Clips mit Ton, die man hört (Mute, Solo, Aktivierung), nach Beginn geordnet */
export const audibleClips = (p: Pick<Project, 'tracks' | 'clips'>, role?: AudioRole): Clip[] => {
  const on = new Set(p.tracks.filter((t) => trackAudible(p, t)).map((t) => t.id));
  return Object.values(p.clips)
    .filter((c) => on.has(c.trackId) && !c.disabled && hasSound(c) && (!role || roleOf(p, c) === role))
    .sort((a, b) => a.start - b.start);
};

/* ---------------------------------------------------------- Bearbeiten (Immer-Entwürfe) */

export function setTrackRole(p: Project, trackId: string, role: AudioRole | undefined) {
  const t = p.tracks.find((x) => x.id === trackId);
  if (!t || !hasAudio(t)) return;
  if (role) t.role = role;
  else delete t.role;
}
/** Rolle für Clips mit Ton; undefined = die der Spur */
export function setClipRole(p: Project, ids: readonly string[], role: AudioRole | undefined) {
  for (const id of ids) {
    const c = p.clips[id];
    if (!c || !hasSound(c) || trackOf(p, c)?.locked) continue;
    if (role) c.role = role;
    else delete c.role;
  }
}

export interface MatchResult {
  /** so viele Clips haben einen neuen Pegel */
  changed: number;
  /** Clips, die ihr Ziel nicht erreichen, weil ihr Pegel bei +15 dB endet */
  limited: string[];
}
/** Clips auf die Lautheit ihrer Rolle bringen. `measured` = gemessene Lautheit je Clip mit seinem jetzigen Pegel; Pegel-Keyframes behalten ihre Form. */
export function matchClips(p: Project, measured: ReadonlyMap<string, number>): MatchResult {
  const out: MatchResult = { changed: 0, limited: [] };
  for (const [id, lufs] of measured) {
    const c = p.clips[id];
    const target = c && ROLES.find((x) => x.id === roleOf(p, c))?.lufs;
    if (target === undefined || !Number.isFinite(lufs) || trackOf(p, c)?.locked) continue;
    const keys = c.keyframes.gain ?? [];
    const top = keys.length ? Math.max(...keys.map((k) => k.v)) : c.gain;
    const want = 10 ** ((target - lufs) / 20);
    const factor = Math.min(want, GAIN_MAX / top);
    if (want > factor * 1.012) out.limited.push(c.name); // mehr als 0,1 dB daneben
    if (Math.abs(factor - 1) < 1e-4) continue;
    c.gain = clampGain(c.gain * factor);
    for (const k of keys) k.v = clampGain(k.v * factor);
    out.changed++;
  }
  return out;
}

/** Pegel aus einer durchgerechneten Fassung desselben Projekts übernehmen: Clips, Pegelautomation und Master */
export function takeLevels(p: Project, from: Project) {
  for (const c of Object.values(p.clips)) {
    const x = from.clips[c.id];
    if (!x) continue;
    c.gain = x.gain;
    if (x.keyframes.gain) c.keyframes.gain = x.keyframes.gain;
  }
  for (const t of p.tracks) {
    const x = from.tracks.find((o) => o.id === t.id);
    if (x?.gainKeyframes) t.gainKeyframes = x.gainKeyframes;
    else if (x) delete t.gainKeyframes;
  }
  if (from.master) p.master = from.master;
}
