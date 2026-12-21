/**
 * Codec-Auswahl und Hinweistexte des Exports (rein, testbar). Die Browser-Prüfung selbst
 * (`probeAudioSupport`) ist dünn und kapselt nur `AudioEncoder.isConfigSupported`.
 */
import type { ContainerFormat } from './types';

export type AudioMux = 'aac' | 'opus';
export type VideoMux = 'avc' | 'vp9' | 'vp8';

export interface AudioSupport {
  aac: boolean;
  opus: boolean;
}

/** Welcher Audio-Codec wird für den Container verwendet? null = keiner möglich. */
export function pickAudioCodec(container: ContainerFormat, s: AudioSupport): AudioMux | null {
  if (container === 'mp4') return s.aac ? 'aac' : s.opus ? 'opus' : null;
  return s.opus ? 'opus' : null;
}

export type ExportHintKind = 'opusInMp4' | 'noAudioCodec';
export interface ExportHint {
  kind: ExportHintKind;
  text: string;
  /** Alternative anbieten: WebM (VP9/Opus) */
  suggestWebm: boolean;
}

/** Hinweis für den Dialog; null = alles in Ordnung. */
export function exportHint(container: ContainerFormat, s: AudioSupport): ExportHint | null {
  const pick = pickAudioCodec(container, s);
  if (container === 'mp4' && pick === 'opus')
    return {
      kind: 'opusInMp4',
      suggestWebm: true,
      text: 'Dieser Browser kann in MP4 keinen AAC-Ton erzeugen – der Ton wird als Opus in die MP4-Datei geschrieben. Ältere Player und einzelne Plattformen (z. B. manche TV-Geräte, ältere Schnittprogramme) spielen Opus in MP4 eventuell nicht ab.',
    };
  if (pick === null)
    return {
      kind: 'noAudioCodec',
      suggestWebm: false,
      text: 'Dieser Browser bietet keinen Audio-Encoder für dieses Format. Projekte mit Ton können nicht exportiert werden; Alternativ die Echtzeit-Aufnahme wählen.',
    };
  return null;
}

export interface UsedCodecs {
  container: ContainerFormat;
  video: VideoMux;
  /** null = Export ohne Tonspur */
  audio: AudioMux | null;
  /** WebCodecs-Codec-Strings, z. B. `avc1.640028`, `mp4a.40.2` */
  videoCodecString: string;
  audioCodecString: string | null;
}

const VIDEO_LABEL: Record<VideoMux, string> = { avc: 'H.264', vp9: 'VP9', vp8: 'VP8' };
const AUDIO_LABEL: Record<AudioMux, string> = { aac: 'AAC', opus: 'Opus' };

/** Kurztext für die Anzeige nach dem Export, z. B. «MP4 · H.264 + Opus». */
export function describeCodecs(c: UsedCodecs): string {
  const audio = c.audio ? AUDIO_LABEL[c.audio] : 'kein Ton';
  return `${c.container === 'mp4' ? 'MP4' : 'WebM'} · ${VIDEO_LABEL[c.video]} + ${audio}`;
}

/** Fragt den Browser; ohne AudioEncoder ist beides false. */
export async function probeAudioSupport(rate = 48000, channels = 2, bitrate = 160_000): Promise<AudioSupport> {
  const out: AudioSupport = { aac: false, opus: false };
  if (typeof AudioEncoder === 'undefined') return out;
  const check = async (codec: string) => {
    try {
      return !!(await AudioEncoder.isConfigSupported({ codec, sampleRate: rate, numberOfChannels: channels, bitrate })).supported;
    } catch {
      return false;
    }
  };
  out.aac = await check('mp4a.40.2');
  out.opus = await check('opus');
  return out;
}
