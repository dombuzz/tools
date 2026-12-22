/**
 * Offline-Audiomischung für den Export.
 *
 * Clip-Pegel pro Frame (Clip-Gain, Fades, Cross-Dissolve/Equal-Power-Crossfade) stammen aus derselben
 * `evaluateFrame()`-Auswertung wie die Vorschau. Pro zusammenhängendem Auftreten eines Clips (Segment) entsteht ein
 * AudioBufferSourceNode mit Gain-Automation (lineare Rampen zwischen den Frame-Mitten). Jedes Segment speist den
 * Kanalzug seiner Spur (EQ → Pan → Spur-Gain inkl. Mute/Solo) und der Master-Bus (Master-Gain → Limiter) – gebaut mit
 * denselben Funktionen und Parametern wie die Live-Wiedergabe (engine/dsp.ts), damit der Export wie die Vorschau klingt.
 * Anschliessend rendert ein OfflineAudioContext die ganze Timeline schneller als Echtzeit.
 *
 * Kleine Dateien werden am Stück dekodiert (decodeAudioData, bestes Resampling); aus grossen Videodateien liest der Export
 * nur die benötigten Bereiche (engine/audioSources.ts). Der Mix-Puffer belegt ~23 MB pro Minute (48 kHz, Stereo, Float32).
 */
import { makeEvaluator } from '../engine/evaluate';
import { audioReader, readRange } from '../engine/audioSources';
import { getRuntime } from '../engine/mediaRegistry';
import type { Project } from '../model/types';
import { channelMixOf, effectiveTrackGain, masterGainOf } from '../model/audioMix';
import { applyChannelMix, createMasterBus, createTrackChannel, type TrackChannel } from '../engine/dsp';

export const AUDIO_SAMPLE_RATE = 48_000;
export const AUDIO_CHANNELS = 2;
/** Ab dieser Dateigrösse nur die benötigten Bereiche lesen */
const RANGE_BYTES = 120 * 1024 * 1024;
/** Lässt sich eine Datei nicht bereichsweise lesen, wird sie bis zu dieser Grösse ganz dekodiert (RAM) */
const MAX_DECODE_BYTES = 600 * 1024 * 1024;

/** Dekodierter Ton eines Mediums ab `base` Sekunden */
interface DecodedPart {
  buf: AudioBuffer;
  base: number;
}

/** Benötigter Quellbereich eines Segments in Sekunden */
export function segmentRange(s: Pick<AudioSegment, 'srcStart' | 'rate' | 'reverse' | 'gains'>, fps: number): { a: number; b: number } {
  const len = (s.gains.length / fps) * s.rate;
  return s.reverse ? { a: Math.max(0, s.srcStart - len), b: s.srcStart } : { a: Math.max(0, s.srcStart), b: s.srcStart + len };
}
/** Bereiche mit etwas Rand zusammenfassen (näher als eine Sekunde = ein Bereich) */
export function mergeRanges(list: readonly { a: number; b: number }[], pad = 0.1, join = 1): { a: number; b: number }[] {
  const out: { a: number; b: number }[] = [];
  for (const r of [...list].sort((x, y) => x.a - y.a)) {
    const last = out[out.length - 1];
    if (last && r.a - pad <= last.b + join) last.b = Math.max(last.b, r.b + pad);
    else out.push({ a: Math.max(0, r.a - pad), b: r.b + pad });
  }
  return out;
}

export interface AudioSegment {
  assetId: string;
  clipId: string;
  trackId: string;
  startFrame: number;
  /** Position im Quellmedium (Sekunden) beim ersten Frame des Segments */
  srcStart: number;
  /** Tempo-Faktor des Clips */
  rate: number;
  /** Ton rückwärts (aus umgekehrtem Puffer); `srcStart` ist dann das obere Ende, von dem aus abwärts gespielt wird */
  reverse: boolean;
  /** Pegel je Frame (linear) */
  gains: number[];
}

/** Sammelt, wann welcher Clip mit welchem Pegel zu hören ist (ab `from`, Zeiten relativ dazu). Rein rechnerisch, ohne Dekodierung. */
export function collectAudioSegments(project: Project, totalFrames: number, signal?: AbortSignal, from = 0): AudioSegment[] {
  const evalAt = makeEvaluator(project);
  const open = new Map<string, AudioSegment & { last: number }>();
  const done: AudioSegment[] = [];
  for (let f = 0; f < totalFrames; f++) {
    if ((f & 1023) === 0) signal?.throwIfAborted();
    const seen = new Set<string>();
    for (const a of evalAt(from + f).audio) {
      seen.add(a.clipId);
      const cur = open.get(a.clipId);
      if (cur && cur.last === f - 1) {
        cur.gains.push(a.gain);
        cur.last = f;
      } else {
        if (cur) done.push(cur);
        open.set(a.clipId, { assetId: a.assetId, clipId: a.clipId, trackId: a.trackId, startFrame: f, srcStart: a.srcSeconds, rate: a.rate, reverse: a.reverse, gains: [a.gain], last: f });
      }
    }
  }
  for (const s of open.values()) done.push(s);
  // Stumme/solo-ausgeschlossene Spuren tragen nichts bei (spart Dekodieren und Rendern)
  const live = new Set(project.tracks.filter((t) => effectiveTrackGain(project, t) > 1e-4).map((t) => t.id));
  return done.filter((s) => live.has(s.trackId) && s.gains.some((g) => g > 1e-4));
}

/** Zeitlich umgekehrte Kopie eines Puffers */
export function reverseBuffer(ctx: BaseAudioContext, buf: AudioBuffer): AudioBuffer {
  const out = ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const src = buf.getChannelData(c);
    const dst = out.getChannelData(c);
    for (let i = 0, n = src.length; i < n; i++) dst[i] = src[n - 1 - i];
  }
  return out;
}

/** Ton eines Mediums dekodieren: klein = ganz, gross = nur die Bereiche. null = nicht möglich */
async function decodeAsset(ctx: BaseAudioContext, id: string, file: File, ranges: { a: number; b: number }[], signal: AbortSignal): Promise<DecodedPart[] | null> {
  const whole = async (): Promise<DecodedPart[] | null> => {
    try {
      return [{ buf: await ctx.decodeAudioData(await file.arrayBuffer()), base: 0 }];
    } catch {
      return null;
    }
  };
  const byRange = async (): Promise<DecodedPart[] | null> => {
    const reader = await audioReader(id);
    if (!reader) return null;
    const out: DecodedPart[] = [];
    for (const r of ranges) {
      signal.throwIfAborted();
      const pcm = await readRange(reader, r.a, r.b);
      if (!pcm[0]?.length) continue;
      const buf = ctx.createBuffer(pcm.length, pcm[0].length, reader.sampleRate);
      pcm.forEach((d, c) => buf.copyToChannel(d as Float32Array<ArrayBuffer>, c));
      out.push({ buf, base: r.a });
    }
    return out;
  };
  if (file.size > RANGE_BYTES) return (await byRange()) ?? (file.size <= MAX_DECODE_BYTES ? whole() : null);
  return (await whole()) ?? byRange();
}

export interface AudioMix {
  buffer: AudioBuffer | null;
  warnings: string[];
}

/** Dekodiert die benötigten Assets und rendert den Mix. `buffer` ist null, wenn nichts Hörbares übrig bleibt. */
export async function renderAudioMix(
  project: Project,
  segments: AudioSegment[],
  totalFrames: number,
  signal: AbortSignal,
  onProgress?: (fraction: number) => void,
): Promise<AudioMix> {
  const warnings: string[] = [];
  if (!segments.length) return { buffer: null, warnings };
  const length = Math.ceil((totalFrames / project.fps) * AUDIO_SAMPLE_RATE);
  const ctx = new OfflineAudioContext(AUDIO_CHANNELS, length, AUDIO_SAMPLE_RATE);

  // Master-Bus und Kanalzüge: dieselbe Kette wie live (ohne Pegelabgriffe)
  const bus = createMasterBus(ctx, ctx.destination);
  bus.input.gain.value = masterGainOf(project);
  const channels = new Map<string, TrackChannel>();
  const channelFor = (trackId: string): TrackChannel | null => {
    let ch = channels.get(trackId);
    if (!ch) {
      const t = project.tracks.find((x) => x.id === trackId);
      if (!t) return null;
      ch = createTrackChannel(ctx, bus.input);
      applyChannelMix(ch, channelMixOf(project, t), ctx, false);
      channels.set(trackId, ch);
    }
    return ch;
  };

  // Dekodieren
  const assetIds = [...new Set(segments.map((s) => s.assetId))];
  const parts = new Map<string, DecodedPart[]>();
  for (let i = 0; i < assetIds.length; i++) {
    signal.throwIfAborted();
    const id = assetIds[i];
    const name = project.assets[id]?.name ?? id;
    const rt = getRuntime(id);
    if (!rt) warnings.push(`Ton von «${name}» fehlt (Medium offline).`);
    else {
      const got = await decodeAsset(ctx, id, rt.file, mergeRanges(segments.filter((s) => s.assetId === id).map((s) => segmentRange(s, project.fps))), signal);
      if (got) parts.set(id, got);
      else if (rt.file.size > MAX_DECODE_BYTES) warnings.push(`Ton von «${name}» ist zu gross zum Dekodieren (${Math.round(rt.file.size / 1048576)} MB) und fehlt im Export.`);
      // Videos ohne Tonspur landen auch hier – bei reinen Bildquellen unkritisch
      else if (project.assets[id]?.kind === 'audio') warnings.push(`Ton von «${name}» konnte nicht dekodiert werden.`);
    }
    onProgress?.(((i + 1) / assetIds.length) * 0.5);
  }

  const reversed = new Map<AudioBuffer, AudioBuffer>();
  let scheduled = 0;
  const fps = project.fps;
  for (const seg of segments) {
    const need = segmentRange(seg, fps);
    const list = parts.get(seg.assetId);
    const part = list?.find((x) => x.base <= need.a + 1e-6 && x.base + x.buf.duration > need.a) ?? list?.find((x) => need.b > x.base && need.a < x.base + x.buf.duration);
    if (!part) continue;
    let buf = part.buf;
    let offset = seg.srcStart - part.base;
    if (seg.reverse) {
      // Umgekehrter Puffer: Position p im Original entspricht (Dauer − p) im umgekehrten
      let rev = reversed.get(buf);
      if (!rev) {
        rev = reverseBuffer(ctx, buf);
        reversed.set(buf, rev);
      }
      offset = buf.duration - Math.min(offset, buf.duration);
      buf = rev;
    }
    if (offset >= buf.duration) continue;
    const ch = channelFor(seg.trackId);
    if (!ch) continue;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = seg.rate;
    const g = ctx.createGain();
    const t0 = seg.startFrame / fps;
    const n = seg.gains.length;
    g.gain.setValueAtTime(seg.gains[0], t0);
    for (let i = 0; i < n; i++) {
      // Konstante Abschnitte brauchen keine Zwischenpunkte
      if (i > 0 && i < n - 1 && seg.gains[i] === seg.gains[i - 1] && seg.gains[i] === seg.gains[i + 1]) continue;
      g.gain.linearRampToValueAtTime(seg.gains[i], (seg.startFrame + i + 0.5) / fps);
    }
    g.gain.linearRampToValueAtTime(seg.gains[n - 1], (seg.startFrame + n) / fps);
    src.connect(g).connect(ch.input);
    src.start(t0, offset, (n / fps) * seg.rate); // Dauer in Puffersekunden (unabhängig vom Tempo)
    scheduled++;
  }
  if (!scheduled) return { buffer: null, warnings };

  signal.throwIfAborted();
  onProgress?.(0.6);
  const rendered = await ctx.startRendering();
  onProgress?.(1);
  return { buffer: rendered, warnings };
}
