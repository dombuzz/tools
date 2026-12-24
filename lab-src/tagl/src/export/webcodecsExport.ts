/**
 * WebCodecs-Export: frame-genau und schneller als Echtzeit.
 *
 *   Projekt ──► planAudioMix ──► OfflineAudioContext ──► AudioEncoder ──────────┐
 *      │                                                                         ├─► Muxer (mp4-muxer / webm-muxer) ─► Blob
 *      └──► for n in 0..N-1: evaluateFrame ► Offline-Seek der <video>-Quellen ► renderFrame(OffscreenCanvas)
 *                              ► VideoFrame(Timestamp = round(n·1e6/fps)) ► VideoEncoder  ──────────────────────┘
 *
 * Es gibt keinen Echtzeit-Takt (kein requestAnimationFrame, keine Timer als Taktgeber): die Schleife läuft so
 * schnell, wie Quellen dekodiert und Frames kodiert werden. Backpressure über `encodeQueueSize` hält den
 * RAM-Verbrauch konstant. Jedes VideoFrame/AudioData wird unmittelbar nach `encode()` mit close() freigegeben;
 * bei Abbruch oder Fehler räumt `finally` Encoder und Videoelemente auf.
 *
 * Abhängigkeiten (package.json): "mp4-muxer" (H.264/AAC → .mp4) und "webm-muxer" (VP9/Opus → .webm).
 * Beide werden erst beim Export per dynamischem import() geladen.
 */
import type { ContainerFormat, ExportBackend, ExportJob, ExportResult } from './types';
import { makeEvaluator } from '../engine/evaluate';
import { lastFallback, renderFrame } from '../engine/compositor';
import { frameKey } from '../engine/frameKey';
import { engine } from '../engine/playback';
import { projectDuration } from '../model/ops';
import { titleOf } from '../model/tabs';
import { AUDIO_CHANNELS, AUDIO_SAMPLE_RATE, planAudioMix, renderAudioMix } from './audioRender';
import { ExportVideoSources } from './videoSources';
import {
  UnsupportedError, bitrateFor, frameTimestamps, h264Codec, keyframeInterval, outputFrameCount, projectFrameFor,
  resolveOutputSize, vp9Codec, waitForQueue,
} from './utils';

/** Maximal so viele unkodierte Frames/Audio-Blöcke dürfen in den Encodern warten */
const MAX_VIDEO_QUEUE = 8;
const MAX_AUDIO_QUEUE = 16;
const AUDIO_CHUNK_FRAMES = 4800; // 100 ms
const AUDIO_BITRATE = 192_000;
const STATUS_INTERVAL_MS = 100;

/* ------------------------------------------------------- Feature-Detection */

export interface WebCodecsSupport {
  video: boolean;
  audio: boolean;
  offlineAudio: boolean;
}

/** Synchrone Prüfung der benötigten APIs. Ob ein konkreter Codec läuft, klärt erst `probePlan()`. */
export function detectWebCodecs(g: Record<string, unknown> = globalThis as unknown as Record<string, unknown>): WebCodecsSupport {
  const has = (n: string) => typeof g[n] === 'function';
  return {
    video: has('VideoEncoder') && has('VideoFrame'),
    audio: has('AudioEncoder') && has('AudioData'),
    offlineAudio: has('OfflineAudioContext'),
  };
}
export const webCodecsAvailable = (s: WebCodecsSupport = detectWebCodecs()) => s.video && s.audio && s.offlineAudio;

/* ------------------------------------------------------------ Codec-Wahl */

const OPUS_IN_MP4_NOTE = 'Ton als Opus in MP4 geschrieben (kein AAC-Encoder im Browser) – manche Player spielen das nicht ab. WebM (VP9/Opus) ist dafür die sicherere Wahl.';

interface Plan {
  container: ContainerFormat;
  video: VideoEncoderConfig;
  videoMux: 'avc' | 'vp9' | 'vp8';
  /** null = AudioEncoder kennt für diesen Container keinen unterstützten Codec */
  audio: AudioEncoderConfig | null;
  audioMux: 'aac' | 'opus' | null;
}

async function probeContainer(container: ContainerFormat, w: number, h: number, fps: number, bitrateFor1: (c: 'avc' | 'vp9') => number): Promise<Plan | null> {
  const videoCandidates: { cfg: VideoEncoderConfig; mux: Plan['videoMux'] }[] =
    container === 'mp4'
      ? [{ cfg: { codec: h264Codec(w, h, fps), width: w, height: h, bitrate: bitrateFor1('avc'), framerate: fps, latencyMode: 'quality', avc: { format: 'avc' } }, mux: 'avc' }]
      : [
          { cfg: { codec: vp9Codec(w, h, fps), width: w, height: h, bitrate: bitrateFor1('vp9'), framerate: fps, latencyMode: 'quality' }, mux: 'vp9' },
          { cfg: { codec: 'vp8', width: w, height: h, bitrate: bitrateFor1('vp9'), framerate: fps, latencyMode: 'quality' }, mux: 'vp8' },
        ];
  let video: Plan | null = null;
  for (const c of videoCandidates) {
    try {
      const r = await VideoEncoder.isConfigSupported(c.cfg);
      if (r.supported) {
        video = { container, video: { ...c.cfg, ...r.config }, videoMux: c.mux, audio: null, audioMux: null };
        break;
      }
    } catch {
      /* Codec unbekannt -> nächster Kandidat */
    }
  }
  if (!video) return null;

  const audioCandidates: { codec: string; mux: 'aac' | 'opus' }[] =
    container === 'mp4' ? [{ codec: 'mp4a.40.2', mux: 'aac' }, { codec: 'opus', mux: 'opus' }] : [{ codec: 'opus', mux: 'opus' }];
  for (const a of audioCandidates) {
    try {
      const cfg: AudioEncoderConfig = { codec: a.codec, sampleRate: AUDIO_SAMPLE_RATE, numberOfChannels: AUDIO_CHANNELS, bitrate: AUDIO_BITRATE };
      if ((await AudioEncoder.isConfigSupported(cfg)).supported) {
        video.audio = cfg;
        video.audioMux = a.mux;
        break;
      }
    } catch {
      /* nächster Kandidat */
    }
  }
  return video;
}

/** Wählt Container + Codecs; weicht auf den anderen Container aus, wenn der gewünschte nicht möglich ist. */
export async function probePlan(want: ContainerFormat, w: number, h: number, fps: number, bitrateFor1: (c: 'avc' | 'vp9') => number, warnings: string[]): Promise<Plan> {
  const order: ContainerFormat[] = want === 'mp4' ? ['mp4', 'webm'] : ['webm', 'mp4'];
  for (const c of order) {
    const plan = await probeContainer(c, w, h, fps, bitrateFor1);
    if (plan) {
      if (c !== want) warnings.push(`${want.toUpperCase()} wird von diesem Browser nicht kodiert – als ${c.toUpperCase()} exportiert.`);
      return plan;
    }
  }
  throw new UnsupportedError('Kein Video-Codec (H.264 / VP9 / VP8) für WebCodecs verfügbar');
}

/* ----------------------------------------------------------------- Muxer */

interface MuxerLike {
  addVideoChunk(c: EncodedVideoChunk, m?: EncodedVideoChunkMetadata): void;
  addAudioChunk(c: EncodedAudioChunk, m?: EncodedAudioChunkMetadata): void;
  finish(): Blob;
}

async function createMuxer(plan: Plan, w: number, h: number, fps: number, withAudio: boolean): Promise<MuxerLike> {
  const audio = withAudio && plan.audioMux ? { numberOfChannels: AUDIO_CHANNELS, sampleRate: AUDIO_SAMPLE_RATE } : undefined;
  if (plan.container === 'mp4') {
    const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
    const target = new ArrayBufferTarget();
    const m = new Muxer({
      target,
      video: { codec: plan.videoMux as 'avc', width: w, height: h, frameRate: fps },
      audio: audio && { codec: plan.audioMux as 'aac' | 'opus', ...audio },
      fastStart: 'in-memory',
    });
    return {
      addVideoChunk: (c, meta) => m.addVideoChunk(c, meta),
      addAudioChunk: (c, meta) => m.addAudioChunk(c, meta),
      finish: () => (m.finalize(), new Blob([target.buffer], { type: 'video/mp4' })),
    };
  }
  const { Muxer, ArrayBufferTarget } = await import('webm-muxer');
  const target = new ArrayBufferTarget();
  const m = new Muxer({
    target,
    video: { codec: plan.videoMux === 'vp8' ? 'V_VP8' : 'V_VP9', width: w, height: h, frameRate: fps },
    audio: audio && { codec: 'A_OPUS', ...audio },
  });
  return {
    addVideoChunk: (c, meta) => m.addVideoChunk(c, meta),
    addAudioChunk: (c, meta) => m.addAudioChunk(c, meta),
    finish: () => (m.finalize(), new Blob([target.buffer], { type: 'video/webm' })),
  };
}

/* ------------------------------------------------------------- Hilfsstücke */

const makeCanvas = (w: number, h: number): OffscreenCanvas | HTMLCanvasElement => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};
type AnyCtx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const ctxOf = (c: OffscreenCanvas | HTMLCanvasElement): AnyCtx => {
  const ctx = c.getContext('2d', { alpha: false }) as AnyCtx | null;
  if (!ctx) throw new Error('2D-Zeichenkontext nicht verfügbar');
  return ctx;
};

const safeClose = (enc: { state: string; close(): void } | null) => {
  try {
    if (enc && enc.state !== 'closed') enc.close();
  } catch {
    /* schon geschlossen */
  }
};

/** Audio-Puffer in Blöcken enkodieren; jedes AudioData wird direkt danach geschlossen. */
async function encodeAudio(ch: readonly Float32Array[], enc: AudioEncoder, signal: AbortSignal, failed: () => void, onProgress: (f: number) => void) {
  const total = ch[0].length;
  for (let i = 0; i < total; i += AUDIO_CHUNK_FRAMES) {
    signal.throwIfAborted();
    failed();
    await waitForQueue(enc, MAX_AUDIO_QUEUE, signal);
    const size = Math.min(AUDIO_CHUNK_FRAMES, total - i);
    const data = new Float32Array(size * AUDIO_CHANNELS);
    for (let c = 0; c < AUDIO_CHANNELS; c++) {
      const src = ch[c];
      for (let k = 0; k < size; k++) data[c * size + k] = Math.max(-1, Math.min(1, src[i + k])); // planar, hart begrenzt
    }
    const ad = new AudioData({ format: 'f32-planar', sampleRate: AUDIO_SAMPLE_RATE, numberOfFrames: size, numberOfChannels: AUDIO_CHANNELS, timestamp: Math.round((i * 1_000_000) / AUDIO_SAMPLE_RATE), data });
    try {
      enc.encode(ad);
    } finally {
      ad.close();
    }
    onProgress((i + size) / total);
  }
  await enc.flush();
}

/* --------------------------------------------------------------- Backend */

export const webCodecsBackend: ExportBackend = {
  id: 'webcodecs',
  label: 'WebCodecs (frame-genau, schneller als Echtzeit)',
  description: 'MP4 (H.264/AAC) oder WebM (VP9/Opus). Rendert offline Frame für Frame – unabhängig von Echtzeit und Tab-Sichtbarkeit.',
  implemented: true,
  isSupported: () => webCodecsAvailable(),

  async run(job: ExportJob): Promise<ExportResult> {
    const { project, options, signal } = job;
    const warnings: string[] = [];
    const startedAt = performance.now();
    if (!webCodecsAvailable()) throw new UnsupportedError('WebCodecs (VideoEncoder/AudioEncoder) fehlt in diesem Browser');

    const from = options.range?.a ?? 0;
    const totalFrames = (options.range?.b ?? projectDuration(project)) - from;
    if (totalFrames <= 0) throw new Error('Die Timeline ist leer');
    const outFps = options.fps || project.fps;
    const { width, height } = resolveOutputSize(project.width, project.height, options.height ?? null);
    const outFrames = outputFrameCount(totalFrames, project.fps, outFps);
    const quality = options.quality ?? 'medium';
    const bitrate = (c: 'avc' | 'vp9') => (options.quality === undefined && options.videoBitsPerSecond ? options.videoBitsPerSecond : bitrateFor(width, height, outFps, quality, c));

    let lastStatus = 0;
    const status = (phase: 'prepare' | 'audio' | 'video' | 'finalize', frame: number, force = false) => {
      const now = performance.now();
      if (!force && now - lastStatus < STATUS_INTERVAL_MS) return;
      lastStatus = now;
      job.onStatus?.({ phase, frame, totalFrames: outFrames });
    };

    status('prepare', 0, true);
    job.onProgress(0);
    const plan = await probePlan(options.container ?? 'mp4', width, height, outFps, bitrate, warnings);
    signal.throwIfAborted();
    if (plan.container === 'mp4' && plan.audioMux === 'opus') warnings.push(OPUS_IN_MP4_NOTE);

    // Audioplan ist reine Rechnung – so wissen wir vor dem teuren Teil, ob Ton enkodiert werden muss und kann
    const mixPlan = planAudioMix(project, totalFrames, signal, from);
    if (mixPlan.segments.length && !plan.audio) throw new UnsupportedError('AudioEncoder unterstützt keinen passenden Codec (AAC/Opus)');

    engine.pause(); // Vorschau anhalten; der Export hat eigene Videoelemente und Canvas
    let videoEnc: VideoEncoder | null = null;
    let audioEnc: AudioEncoder | null = null;
    let sources: ExportVideoSources | null = null;
    let fatal: Error | null = null;
    const checkFatal = () => {
      if (fatal) throw fatal;
    };

    try {
      /* ---- Audio: mischen und enkodieren (Chunks werden zwischengespeichert und beim Muxen einsortiert) ---- */
      status('audio', 0, true);
      const audioChunks: { chunk: EncodedAudioChunk; meta?: EncodedAudioChunkMetadata }[] = [];
      let hasAudio = false;
      if (mixPlan.segments.length) {
        const mix = await renderAudioMix(project, mixPlan, signal, (f) => job.onProgress(0.02 + f * 0.1));
        warnings.push(...mix.warnings);
        if (mix.channels && plan.audio) {
          hasAudio = true;
          audioEnc = new AudioEncoder({ output: (chunk, meta) => audioChunks.push({ chunk, meta }), error: (e) => (fatal = e) });
          audioEnc.configure(plan.audio);
          await encodeAudio(mix.channels, audioEnc, signal, checkFatal, (f) => job.onProgress(0.12 + f * 0.03));
          safeClose(audioEnc);
          audioEnc = null;
        }
      }
      signal.throwIfAborted();

      /* ---- Muxer + Video-Encoder ---- */
      const muxer = await createMuxer(plan, width, height, outFps, hasAudio);
      let audioIdx = 0;
      const flushAudioUpTo = (ts: number) => {
        while (audioIdx < audioChunks.length && audioChunks[audioIdx].chunk.timestamp <= ts) {
          const a = audioChunks[audioIdx++];
          muxer.addAudioChunk(a.chunk, a.meta);
        }
      };
      videoEnc = new VideoEncoder({
        output: (chunk, meta) => {
          try {
            flushAudioUpTo(chunk.timestamp); // Audio und Video zeitlich verschränkt schreiben
            muxer.addVideoChunk(chunk, meta);
          } catch (e) {
            fatal = e as Error;
          }
        },
        error: (e) => (fatal = e),
      });
      videoEnc.configure(plan.video);

      /* ---- Frame-Schleife ---- */
      sources = new ExportVideoSources(project.fps, signal, !options.forceElementSources);
      const renderCanvas = makeCanvas(project.width, project.height);
      const renderCtx = ctxOf(renderCanvas);
      const scaled = width !== project.width || height !== project.height;
      const outCanvas = scaled ? makeCanvas(width, height) : renderCanvas;
      const outCtx = scaled ? ctxOf(outCanvas) : renderCtx;
      if (scaled) outCtx.imageSmoothingQuality = 'high';
      const kfi = keyframeInterval(outFps);
      const evalAt = makeEvaluator(project, 'picture');

      const prof = { queueMs: 0, seekMs: 0, renderMs: 0 };
      let lastKey: string | null = null;
      let reused = 0;
      let substitutes = 0;
      for (let n = 0; n < outFrames; n++) {
        signal.throwIfAborted();
        checkFatal();
        let t = performance.now();
        await waitForQueue(videoEnc, MAX_VIDEO_QUEUE, signal);
        prof.queueMs += performance.now() - t; // Zeit, in der der Encoder der Engpass ist

        const pf = projectFrameFor(n, project.fps, outFps, totalFrames);
        const state = evalAt(from + pf);
        // Gleicher Bildinhalt wie der Frame davor (Standbild, ruhender Titel, Halteframes): Ausgabe-Canvas bleibt
        // unverändert, kein Dekodieren/Compositing. Der Encoder bekommt trotzdem einen eigenen Frame.
        const key = frameKey(state, project.width, project.height);
        if (key === lastKey) {
          reused++;
        } else {
          t = performance.now();
          await sources.prepare(state, n);
          prof.seekMs += performance.now() - t; // Zeit für Video-Seeks/Dekodieren
          t = performance.now();
          renderFrame(renderCtx, project.width, project.height, state, sources);
          if (scaled) outCtx.drawImage(renderCanvas, 0, 0, width, height);
          prof.renderMs += performance.now() - t;
          lastKey = lastFallback === 'temporary' ? null : key; // ein Ersatzbild nicht weiterverwenden
        }
        if (lastFallback) substitutes++;

        const { timestamp, duration } = frameTimestamps(n, outFps);
        const vf = new VideoFrame(outCanvas, { timestamp, duration });
        try {
          videoEnc.encode(vf, { keyFrame: n % kfi === 0 });
        } finally {
          vf.close();
        }
        job.onProgress(0.15 + ((n + 1) / outFrames) * 0.82);
        status('video', n + 1);
      }

      status('finalize', outFrames, true);
      await videoEnc.flush(); // (auch Rest der Queue zählt zur Encoder-Zeit)
      checkFatal();
      flushAudioUpTo(Infinity);
      const blob = muxer.finish();
      job.onProgress(1);

      console.info('[Export] Frames ohne Neuberechnung:', reused, 'von', outFrames);
      console.info('[Export] Quellpfade:', sources.paths);
      if (substitutes) warnings.push(`${substitutes} Bild(er) mussten ohne WebGL gerechnet werden: Farbkorrektur, Mischmodi oder Linear-Light weichen darin ab.`);
      if (sources.failed.size) warnings.push(`${sources.failed.size} Video-Clip(s) konnten nicht geladen werden und erscheinen schwarz.`);
      const base = (titleOf(project) || 'export').replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'export';
      const elapsedMs = performance.now() - startedAt;
      return {
        blob,
        filename: `${base}.${plan.container}`,
        warnings,
        codecs: {
          container: plan.container,
          video: plan.videoMux,
          audio: hasAudio ? plan.audioMux : null,
          videoCodecString: plan.video.codec,
          audioCodecString: hasAudio && plan.audio ? plan.audio.codec : null,
        },
        stats: { elapsedMs, mediaSeconds: totalFrames / project.fps, profile: prof },
      };
    } finally {
      safeClose(videoEnc);
      safeClose(audioEnc);
      sources?.dispose();
    }
  },
};
