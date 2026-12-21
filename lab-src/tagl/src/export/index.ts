import type { ExportBackend, ExportJob } from './types';
import { mediaRecorderBackend } from './mediaRecorderExport';
import { webCodecsBackend } from './webcodecsExport';
import { runWithFallback, type FallbackOutcome } from './utils';

/** Reihenfolge = Priorität: WebCodecs zuerst, MediaRecorder als Echtzeit-Fallback. */
export const EXPORT_BACKENDS: ExportBackend[] = [webCodecsBackend, mediaRecorderBackend];

/** Bestes verfügbares Backend (für die Vorauswahl im Dialog). */
export const defaultBackendId = () => (EXPORT_BACKENDS.find((b) => b.implemented && b.isSupported()) ?? mediaRecorderBackend).id;

/**
 * Führt den Export mit dem gewünschten Backend aus; fehlt WebCodecs oder ein passender Codec, wird automatisch
 * auf die übrigen Backends ausgewichen (`fellBackBecause` nennt den Grund).
 */
export function runExport(preferredId: string, job: ExportJob): Promise<FallbackOutcome> {
  const preferred = EXPORT_BACKENDS.find((b) => b.id === preferredId) ?? EXPORT_BACKENDS[0];
  return runWithFallback(preferred, EXPORT_BACKENDS.filter((b) => b !== preferred), job);
}

export type { ExportBackend, ExportOptions, ExportJob, ExportResult, ExportStatus, ContainerFormat } from './types';
export { QUALITY_LABELS, type QualityPreset, bitrateFor, resolveOutputSize } from './utils';
