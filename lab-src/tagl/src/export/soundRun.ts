/**
 * Messungen für Essential Sound (Angleichen, Ducking). Beides rechnet dieselbe Offline-Mischung wie der Export; was gemessen wird, ist
 * also auch das, was man hört.
 */
import { produce } from 'immer';
import { sourceVersion } from '../engine/nestedMix';
import { normalizeEq, trackAudible } from '../model/audioMix';
import { mixId } from '../model/clipKinds';
import { applyDucking, isDucked } from '../model/ducking';
import { TARGET_LUFS, clipLoudness, levelPerFrame } from '../model/loudness';
import { clipEnd, projectDuration } from '../model/ops';
import { audibleClips, matchClips, roleOf, type MatchResult } from '../model/sound';
import type { Clip, Project, Track } from '../model/types';
import { AUDIO_SAMPLE_RATE, planAudioMix, renderAudioMix } from './audioRender';
import { normalizeProjectLoudness, type LoudnessReport } from './loudnessRun';

type Progress = (fraction: number) => void;
/** So viel (s) wird höchstens am Stück gemischt; ein einzelner längerer Clip bleibt ganz */
const BATCH_S = 300;
/** Beim Messen einzelner Clips so viel leiser (dB), damit der Limiter am Ausgang nie eingreift */
const HEADROOM_DB = 24;

/** Eine Spur für sich, ohne Mixer: So klingen ihre Clips mit nichts als dem eigenen Pegel */
const bare = (p: Project, t: Track): Project => ({
  ...p,
  tracks: [{ ...t, muted: false, solo: false, gain: 10 ** (-HEADROOM_DB / 20), gainKeyframes: undefined, pan: 0, eq: normalizeEq(null), compressor: undefined, sends: undefined }],
  master: { gain: 1 },
  buses: undefined,
});

/** Integrierte Lautheit einzelner Clips in LUFS, mit ihrem jetzigen Pegel */
export async function measureClips(p: Project, clips: readonly Clip[], signal: AbortSignal, onProgress?: Progress): Promise<{ lufs: Map<string, number>; warnings: string[] }> {
  const batches: { track: Track; list: Clip[] }[] = [];
  for (const track of p.tracks) {
    let list: Clip[] = [];
    for (const c of clips.filter((x) => x.trackId === track.id).sort((a, b) => a.start - b.start)) {
      if (list.length && clipEnd(c) - list[0].start <= BATCH_S * p.fps) list.push(c);
      else batches.push({ track, list: (list = [c]) });
    }
  }
  const lufs = new Map<string, number>();
  const warnings = new Set<string>();
  for (const [i, { track, list }] of batches.entries()) {
    const from = list[0].start;
    const q = bare(p, track);
    const mix = await renderAudioMix(q, planAudioMix(q, Math.max(...list.map(clipEnd)) - from, signal, from), signal);
    mix.warnings.forEach((w) => warnings.add(w));
    const at = (frame: number) => Math.round(((frame - from) / p.fps) * AUDIO_SAMPLE_RATE);
    if (mix.channels) for (const c of list) lufs.set(c.id, clipLoudness(mix.channels.map((ch) => ch.subarray(at(c.start), at(clipEnd(c))))) + HEADROOM_DB);
    onProgress?.((i + 1) / batches.length);
  }
  return { lufs, warnings: [...warnings] };
}

/** Nur die Dialoge, so wie sie auf den Master gehen (Clip-Pegel, EQ, Kompressor, Spur-Pegel), ohne Sends */
export function dialogueOnly(p: Project): Project {
  const clips = audibleClips(p, 'dialogue');
  const ids = new Set(clips.map((c) => c.trackId));
  return {
    ...p,
    tracks: p.tracks.filter((t) => ids.has(t.id) && trackAudible(p, t)).map((t) => ({ ...t, solo: false, sends: undefined })),
    clips: Object.fromEntries(clips.map((c) => [c.id, c])),
    master: { gain: 1 },
    buses: undefined,
  };
}
/** Woran der Dialogpegel hängt: Bleibt der Text gleich, gilt eine frühere Messung weiter */
export function dialogueKey(p: Project): string {
  const q = dialogueOnly(p);
  const inner = Object.values(q.clips).flatMap((c) => (c.kind === 'sequence' ? [sourceVersion(p, mixId(c.sequenceId))] : []));
  return JSON.stringify([q.fps, projectDuration(p), q.tracks, q.clips, ...inner]);
}
/** Dialogpegel je Frame in LUFS */
export async function dialogueLevels(p: Project, signal: AbortSignal, onProgress?: Progress): Promise<{ levels: Float32Array; warnings: string[] }> {
  const q = dialogueOnly(p);
  const frames = projectDuration(p);
  const mix = await renderAudioMix(q, planAudioMix(q, frames, signal), signal, onProgress);
  return { levels: mix.channels ? levelPerFrame(mix.channels, p.fps, frames) : new Float32Array(frames).fill(-Infinity), warnings: mix.warnings };
}

export interface MatchReport extends MatchResult {
  /** durchgerechnetes Projekt mit den neuen Pegeln */
  project: Project;
  /** der ganze Mix danach; fehlt, wenn nichts zu hören ist */
  mix?: LoudnessReport;
  notes: string[];
  warnings: string[];
}
/**
 * Angleichen: jeden hörbaren Clip mit Rolle auf deren Lautheit, dann den Master so, dass der ganze Mix auf −23 LUFS kommt. Hat das
 * Projekt Ducking, wird es dazwischen an die neuen Dialogpegel angepasst.
 */
export async function matchProject(p: Project, signal: AbortSignal, onProgress?: Progress): Promise<MatchReport> {
  const clips = audibleClips(p).filter((c) => roleOf(p, c));
  const { lufs, warnings } = await measureClips(p, clips, signal, (f) => onProgress?.(f * 0.5));
  let result: MatchResult = { changed: 0, limited: [] };
  let q = produce(p, (d) => void (result = matchClips(d, lufs)));
  if (q.tracks.some(isDucked) && dialogueKey(q) !== dialogueKey(p)) {
    const { levels } = await dialogueLevels(q, signal, (f) => onProgress?.(0.5 + f * 0.2));
    q = produce(q, (d) => void applyDucking(d, levels));
  }
  onProgress?.(0.7);
  const { project, report, notes } = await normalizeProjectLoudness(q, TARGET_LUFS, signal);
  onProgress?.(1);
  return { ...result, project, mix: report, notes, warnings: [...new Set([...warnings, ...(report?.warnings ?? [])])] };
}
