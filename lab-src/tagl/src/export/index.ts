import type { ExportBackend, ExportJob } from './types';
import { mediaRecorderBackend } from './mediaRecorderExport';
import { webCodecsBackend } from './webcodecsExport';
import { runWithFallback, type FallbackOutcome } from './utils';
import { normalizeProjectLoudness } from './loudnessRun';

/** Reihenfolge = Priorität: WebCodecs zuerst, MediaRecorder als Echtzeit-Fallback. */
export const EXPORT_BACKENDS: ExportBackend[] = [webCodecsBackend, mediaRecorderBackend];

/** Bestes verfügbares Backend (für die Vorauswahl im Dialog). */
export const defaultBackendId = () => (EXPORT_BACKENDS.find((b) => b.implemented && b.isSupported()) ?? mediaRecorderBackend).id;

/**
 * Führt den Export mit dem gewünschten Backend aus; fehlt WebCodecs oder ein passender Codec, wird automatisch
 * auf die übrigen Backends ausgewichen (`fellBackBecause` nennt den Grund).
 */
export async function runExport(preferredId: string, job: ExportJob): Promise<FallbackOutcome> {
  const preferred = EXPORT_BACKENDS.find((b) => b.id === preferredId) ?? EXPORT_BACKENDS[0];
  let run = job;
  let notes: string[] = [];
  const target = job.options.normalizeLufs;
  if (typeof target === 'number' && Number.isFinite(target)) {
    const n = await normalizeProjectLoudness(job.project, target, job.signal, job.options.range);
    run = { ...job, project: n.project };
    notes = n.notes;
  }
  const out = await runWithFallback(preferred, EXPORT_BACKENDS.filter((b) => b !== preferred), run);
  if (notes.length) out.result.warnings = [...notes, ...(out.result.warnings ?? [])];
  return out;
}

export type { ExportBackend, ExportOptions, ExportJob, ExportResult, ExportStatus, ContainerFormat } from './types';
export { QUALITY_LABELS, type QualityPreset, bitrateFor, resolveOutputSize } from './utils';
