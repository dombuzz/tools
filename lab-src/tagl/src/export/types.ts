import type { Project } from '../model/types';

export type ContainerFormat = 'mp4' | 'webm';

export interface ExportOptions {
  /** Bits pro Sekunde (Video). Das WebCodecs-Backend berechnet sie aus `quality`, wenn nicht gesetzt. */
  videoBitsPerSecond: number;
  /** Nur WebCodecs: Container (mp4 = H.264/AAC, webm = VP9/Opus). Standard mp4. */
  container?: ContainerFormat;
  /** Nur WebCodecs: Ausgabehöhe in Pixeln, null/undefined = Projektgrösse (Seitenverhältnis bleibt) */
  height?: number | null;
  /** Nur WebCodecs: Ausgabe-fps, null/undefined = Projekt-fps */
  fps?: number | null;
  /** Nur WebCodecs: Qualitätsstufe für die Bitrate (Standard 'medium') */
  quality?: 'low' | 'medium' | 'high';
  /** Diagnose: erzwingt den langsamen <video>-Seek-Pfad statt Demuxer + VideoDecoder */
  forceElementSources?: boolean;
  /** Ziel-Lautheit in LUFS (z. B. −23): der Master-Pegel wird vor dem Export entsprechend angepasst; null/undefined = aus */
  normalizeLufs?: number | null;
  /** nur diesen Bereich ausgeben (Frames, `b` exklusiv); null/undefined = ganze Sequenz */
  range?: { a: number; b: number } | null;
}

/** Fortschritt mit Phase und Frame-Zählern (für „Frame X / Y“ und Restzeit). */
export interface ExportStatus {
  phase: 'prepare' | 'audio' | 'video' | 'finalize';
  frame: number;
  totalFrames: number;
}

export interface ExportJob {
  project: Project;
  options: ExportOptions;
  onProgress: (fraction: number) => void;
  /** optional: genauere Statusmeldungen (nur das WebCodecs-Backend sendet Frame-Zähler) */
  onStatus?: (s: ExportStatus) => void;
  signal: AbortSignal;
}

export interface ExportResult {
  blob: Blob;
  filename: string;
  /** Hinweise, z. B. nicht dekodierbare Tonspuren oder gewechselter Container */
  warnings?: string[];
  /** Tatsächlich geschriebene Codecs (nur WebCodecs-Backend) */
  codecs?: import('./codecInfo').UsedCodecs;
  /** Laufzeit und Medienlänge – daraus ergibt sich der Faktor gegenüber Echtzeit */
  stats?: { elapsedMs: number; mediaSeconds: number; profile?: { queueMs: number; seekMs: number; renderMs: number } };
}

/**
 * Export-Backends sind austauschbar. Sie hängen NUR am Projektmodell (evaluateFrame/renderFrame) und
 * an der Engine – nie an der UI. Neues Backend = Objekt dieser Form in export/index.ts registrieren.
 */
export interface ExportBackend {
  id: string;
  label: string;
  description: string;
  /** false = Gerüst/Platzhalter, noch nicht lauffähig */
  implemented: boolean;
  isSupported(): boolean;
  run(job: ExportJob): Promise<ExportResult>;
}
