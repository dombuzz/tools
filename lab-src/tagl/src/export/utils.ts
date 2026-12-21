/**
 * Reine Hilfsfunktionen des Exports (kein DOM, kein WebCodecs) – dadurch einzeln testbar.
 */
import type { ExportBackend, ExportJob, ExportResult } from './types';

/* ----------------------------------------------------------------- Zeitstempel */

/**
 * Zeitstempel/Dauer eines Ausgabe-Frames in Mikrosekunden. Beide Werte werden aus GERUNDETEN
 * Frame-Grenzen abgeleitet, damit aufeinanderfolgende Frames lückenlos aneinanderstossen
 * (t[n] + d[n] === t[n+1]) und über lange Videos keine Rundungsdrift entsteht.
 */
export function frameTimestamps(n: number, fps: number): { timestamp: number; duration: number } {
  const timestamp = Math.round((n * 1_000_000) / fps);
  const next = Math.round(((n + 1) * 1_000_000) / fps);
  return { timestamp, duration: next - timestamp };
}

/** Anzahl der Ausgabe-Frames bei anderer Ausgabe-fps (Dauer bleibt gleich, aufgerundet). */
export function outputFrameCount(totalFrames: number, projectFps: number, outFps: number): number {
  if (outFps === projectFps) return totalFrames;
  return Math.max(1, Math.ceil((totalFrames * outFps) / projectFps - 1e-9));
}

/** Projekt-Frame, der zum Ausgabe-Frame `n` gehört (Frame-Mitte als Referenz, nie ausserhalb der Timeline). */
export function projectFrameFor(n: number, projectFps: number, outFps: number, totalFrames: number): number {
  if (outFps === projectFps) return Math.min(n, totalFrames - 1);
  return Math.max(0, Math.min(totalFrames - 1, Math.floor(((n + 0.5) * projectFps) / outFps)));
}

/** Keyframe-Abstand in Frames (z. B. alle 2 s); mindestens 1. */
export const keyframeInterval = (fps: number, seconds = 2) => Math.max(1, Math.round(fps * seconds));

/* ------------------------------------------------------------- Grösse / Bitrate */

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/** Ausgabegrösse: `targetHeight` = null -> Projektgrösse. Seitenverhältnis bleibt, Masse sind gerade (H.264/VP9). */
export function resolveOutputSize(projW: number, projH: number, targetHeight: number | null): { width: number; height: number } {
  if (!targetHeight || targetHeight === projH) return { width: even(projW), height: even(projH) };
  return { width: even((projW * targetHeight) / projH), height: even(targetHeight) };
}

export type QualityPreset = 'low' | 'medium' | 'high';
export const QUALITY_LABELS: Record<QualityPreset, string> = { low: 'Niedrig', medium: 'Mittel', high: 'Hoch' };
const BITS_PER_PIXEL: Record<QualityPreset, number> = { low: 0.04, medium: 0.08, high: 0.15 };

/** Videobitrate aus Auflösung, fps und Preset (Bits pro Pixel und Frame, H.264-Referenz; VP9 kommt mit ~20 % weniger aus). */
export function bitrateFor(width: number, height: number, fps: number, quality: QualityPreset, codec: 'avc' | 'vp9' = 'avc'): number {
  const bps = width * height * fps * BITS_PER_PIXEL[quality] * (codec === 'vp9' ? 0.8 : 1);
  return Math.max(500_000, Math.round(bps / 50_000) * 50_000);
}

/** H.264-Codecstring (High Profile) mit passendem Level für Auflösung und fps. */
export function h264Codec(width: number, height: number, fps: number): string {
  const mbps = Math.ceil(width / 16) * Math.ceil(height / 16) * fps; // Makroblöcke pro Sekunde
  const level = mbps <= 245_760 ? 0x28 : mbps <= 589_824 ? 0x32 : mbps <= 983_040 ? 0x33 : 0x34;
  return `avc1.6400${level.toString(16).toUpperCase().padStart(2, '0')}`;
}

/** VP9-Codecstring (Profil 0, 8 Bit) mit Level nach Luma-Samplerate. */
export function vp9Codec(width: number, height: number, fps: number): string {
  const rate = width * height * fps;
  const level = rate <= 83_558_400 ? '40' : rate <= 160_432_128 ? '41' : rate <= 311_951_360 ? '50' : rate <= 667_094_016 ? '51' : '52';
  return `vp09.00.${level}.08`;
}

/* ------------------------------------------------------------ Backpressure */

/** Minimale Sicht auf VideoEncoder/AudioEncoder, die für die Warteschlangen-Steuerung nötig ist. */
export interface QueueLike {
  readonly encodeQueueSize: number;
  addEventListener(type: 'dequeue', fn: () => void, opts?: { once?: boolean }): void;
  removeEventListener(type: 'dequeue', fn: () => void): void;
}

/**
 * Wartet, bis die Encoder-Warteschlange unter `max` liegt. Hält so den Speicherverbrauch konstant: es
 * liegen nie mehr als ~max unkodierte Frames im RAM. Sicherheitsnetz: auch ohne 'dequeue'-Ereignis wird
 * alle `pollMs` neu geprüft; Abbruch löst sofort aus.
 */
export async function waitForQueue(enc: QueueLike, max: number, signal?: AbortSignal, pollMs = 10): Promise<void> {
  while (enc.encodeQueueSize > max) {
    signal?.throwIfAborted();
    await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const done = () => {
        clearTimeout(timer);
        enc.removeEventListener('dequeue', done);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      timer = setTimeout(done, pollMs);
      enc.addEventListener('dequeue', done, { once: true });
      signal?.addEventListener('abort', done, { once: true });
    });
  }
  signal?.throwIfAborted();
}

/* ---------------------------------------------------------------- Fallback */

/** Wird geworfen, wenn ein Backend in dieser Umgebung nicht laufen kann (Feature fehlt, Codec nicht unterstützt). */
export class UnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedError';
  }
}

export interface FallbackOutcome {
  result: ExportResult;
  usedId: string;
  /** gesetzt, wenn vom gewünschten Backend abgewichen wurde: Begründung */
  fellBackBecause?: string;
}

/**
 * Führt das gewünschte Backend aus; ist es nicht unterstützt (isSupported() false oder UnsupportedError
 * beim Start), wird das erste unterstützte Backend der Fallback-Liste verwendet. Alle anderen Fehler
 * (inkl. Abbruch) werden unverändert weitergereicht – ein laufender Export wird nie stillschweigend neu gestartet.
 */
export async function runWithFallback(preferred: ExportBackend, fallbacks: ExportBackend[], job: ExportJob): Promise<FallbackOutcome> {
  let reason: string | undefined;
  if (preferred.implemented && preferred.isSupported()) {
    try {
      return { result: await preferred.run(job), usedId: preferred.id };
    } catch (e) {
      if (!(e instanceof UnsupportedError)) throw e;
      reason = e.message;
    }
  } else reason = `${preferred.label} wird von diesem Browser nicht unterstützt`;
  for (const fb of fallbacks) {
    if (fb.id === preferred.id || !fb.implemented || !fb.isSupported()) continue;
    return { result: await fb.run(job), usedId: fb.id, fellBackBecause: reason };
  }
  throw new UnsupportedError(`${reason}; kein Ersatz-Backend verfügbar`);
}
