import { planAudioMix, renderAudioMix, AUDIO_SAMPLE_RATE } from './audioRender';
import { measureLoudness, type LoudnessResult } from '../model/loudness';
import { projectDuration } from '../model/ops';
import type { Project } from '../model/types';
import { TRACK_GAIN_MAX, masterGainOf } from '../model/audioMix';
import { gainToTarget, formatLufs } from '../model/loudness';

export interface LoudnessReport extends LoudnessResult {
  seconds: number;
  warnings: string[];
}

/** Rendert den Mix wie beim Export (inkl. Master-Limiter) und misst ihn. Wirft bei Abbruch; null, wenn nichts Hörbares im Projekt liegt. */
export async function measureProjectLoudness(project: Project, signal: AbortSignal, onProgress?: (f: number) => void, range?: { a: number; b: number } | null): Promise<LoudnessReport | null> {
  const from = range?.a ?? 0;
  const total = (range?.b ?? projectDuration(project)) - from;
  if (total <= 0) return null;
  const mix = await renderAudioMix(project, planAudioMix(project, total, signal, from), signal, onProgress);
  if (!mix.channels) return null;
  const r = measureLoudness(mix.channels, AUDIO_SAMPLE_RATE);
  return { ...r, seconds: mix.channels[0].length / AUDIO_SAMPLE_RATE, warnings: mix.warnings };
}

export interface NormalizeResult {
  project: Project;
  notes: string[];
  /** Messung mit dem neuen Pegel; fehlt, wenn nichts zu hören ist */
  report?: LoudnessReport;
}

/**
 * Passt den Master-Pegel einer Kopie des Projekts an die Ziel-Lautheit an (höchstens zwei Messdurchgänge, weil der
 * Limiter das Ergebnis leicht verändern kann). Das Original bleibt unverändert; Master-Pegel ist auf +6 dB begrenzt.
 */
export async function normalizeProjectLoudness(project: Project, target: number, signal: AbortSignal, range?: { a: number; b: number } | null): Promise<NormalizeResult> {
  const notes: string[] = [];
  let work: Project = { ...project, master: { ...(project.master ?? { gain: 1 }) } };
  let report = await measureProjectLoudness(work, signal, undefined, range);
  if (!report || !Number.isFinite(report.integrated)) return { project, notes: ['Lautheit nicht angepasst: kein hörbarer Ton.'] };
  const before = report.integrated;
  for (let pass = 0; pass < 2; pass++) {
    const delta = gainToTarget(report.integrated, target);
    if (delta === null || Math.abs(delta) < 0.1) break;
    const want = masterGainOf(work) * 10 ** (delta / 20);
    const gain = Math.min(TRACK_GAIN_MAX, want);
    work = { ...work, master: { ...work.master, gain } };
    if (want > TRACK_GAIN_MAX) {
      notes.push('Master-Pegel an der Grenze von +6 dB – Ziel evtl. nicht erreicht; Pegel der Spuren/Clips anheben.');
      break;
    }
    const next = await measureProjectLoudness(work, signal, undefined, range);
    if (!next) break;
    report = next;
  }
  notes.unshift(`Lautheit angepasst: ${formatLufs(before)} → ${formatLufs(report.integrated)} LUFS (Ziel ${formatLufs(target)}), Spitze ${formatLufs(report.samplePeak)} dBFS.`);
  return { project: work, notes, report };
}

/** Diagnose: Mischung ab Frame `from` offline rechnen, wie im Export (Vergleich mit der Wiedergabe) */
(globalThis as Record<string, unknown>).__nleMix = async (project: Project, from: number, frames: number) => {
  const signal = new AbortController().signal;
  const mix = await renderAudioMix(project, planAudioMix(project, frames, signal, from), signal);
  return mix.channels && { rate: AUDIO_SAMPLE_RATE, left: mix.channels[0], right: mix.channels[1] };
};
