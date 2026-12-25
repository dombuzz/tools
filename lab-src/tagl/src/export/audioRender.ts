/**
 * Offline-Audiomischung für den Export.
 *
 * Clip-Pegel pro Frame (Clip-Gain, Fades, Cross-Dissolve/Equal-Power-Crossfade) stammen aus derselben
 * `evaluateFrame()`-Auswertung wie die Vorschau. Pro zusammenhängendem Auftreten eines Clips (Segment) entsteht ein
 * AudioBufferSourceNode mit Gain-Automation (lineare Rampen zwischen den Frame-Mitten). Jedes Segment speist den
 * Kanalzug seiner Spur (EQ → Pan → Pegelautomation → Kompressor → Spur-Gain inkl. Mute/Solo), der auf den Master (Gain → Limiter)
 * und die Aux-Busse mit ihren Effekten geht. Es ist derselbe Mischgraph wie in der Live-Wiedergabe (`MixGraph` in engine/dsp.ts,
 * engine/busFx.ts, engine/gainAutomation.ts), damit der Export wie die Vorschau klingt.
 * Anschliessend rendert ein OfflineAudioContext die ganze Timeline schneller als Echtzeit.
 *
 * Kleine Dateien werden am Stück dekodiert (decodeAudioData, bestes Resampling); aus grossen Videodateien liest der Export
 * nur die benötigten Bereiche (engine/audioSources.ts). Der Mix-Puffer belegt ~23 MB pro Minute (48 kHz, Stereo, Float32).
 *
 * Eine verschachtelte Sequenz ist eine Quelle wie jede andere: Ihr fertiger Mix (engine/nestedMix.ts) entsteht mit denselben Funktionen. Ebenso
 * ein Clip mit gehaltener Tonhöhe (engine/pitchHold.ts). Beide liest die Wiedergabe genau gleich.
 */
import { makeEvaluator } from '../engine/evaluate';
import { audioReader, bufferReader, rangeLength, readRange, type AudioReader } from '../engine/audioSources';
import { getRuntime } from '../engine/mediaRegistry';
import { nestedMix, sourceReader } from '../engine/nestedMix';
import { pitchHold } from '../engine/pitchHold';
import { convertRate } from '../engine/resample';
import { heldSource, sequenceOfMix } from '../model/clipKinds';
import type { Project } from '../model/types';
import { effectiveTrackGain, isAutomated, mixTail } from '../model/audioMix';
import { MixGraph, chainLatencyFrames, type TrackChannel } from '../engine/dsp';
import { gainAtStart, gainReader, scheduleGain } from '../engine/gainAutomation';

export const AUDIO_SAMPLE_RATE = 48_000;
export const AUDIO_CHANNELS = 2;
/**
 * Limiter und Kompressoren (DynamicsCompressorNode) blenden nach dem Start des Graphen kurz ein und verzögern um je 6 ms. Darum wird so
 * viel Stille vorweg gerechnet und wieder weggeschnitten: der erste Ton kommt voll und genau an seiner Stelle.
 */
const SETTLE_S = 0.5;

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
  const evalAt = makeEvaluator(project, 'sound');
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

/** Was gemischt wird: `frames` Bilder ab `from`; die ersten `lead` davon sind Vorlauf und fallen am Schluss weg */
export interface MixPlan {
  segments: AudioSegment[];
  from: number;
  lead: number;
  frames: number;
}
/**
 * Mix für `frames` Bilder ab `from` planen. Klingen Echo oder Hall der Busse nach, beginnt er entsprechend früher: Ein Ausschnitt
 * tönt dann am Anfang gleich wie dieselbe Stelle im ganzen Export. `settle` = mindestens so viele Sekunden früher beginnen.
 */
export function planAudioMix(project: Project, frames: number, signal?: AbortSignal, from = 0, settle = 0): MixPlan {
  const lead = Math.min(from, Math.ceil(Math.max(mixTail(project), settle) * project.fps));
  return { segments: collectAudioSegments(project, lead + frames, signal, from - lead), from: from - lead, lead, frames: lead + frames };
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

/** Bereiche einer Quelle als Puffer in der Rate des Graphen lesen (`exact`) oder in ihrer eigenen */
async function decodeRanges(ctx: BaseAudioContext, reader: AudioReader, ranges: { a: number; b: number }[], signal: AbortSignal, exact: boolean): Promise<DecodedPart[]> {
  const out: DecodedPart[] = [];
  for (const r of ranges) {
    signal.throwIfAborted();
    const n = rangeLength(reader, r.a, r.b);
    if (!n) continue;
    let buf = ctx.createBuffer(reader.channels, n, reader.sampleRate);
    const pcm = Array.from({ length: reader.channels }, (_, c) => buf.getChannelData(c));
    await readRange(reader, r.a, r.b, pcm, signal); // gleich an Ort und Stelle, lange Bereiche liegen sonst zweimal im Speicher
    if (exact && reader.sampleRate !== ctx.sampleRate) {
      const other = pcm.map((d) => convertRate(d, reader.sampleRate, ctx.sampleRate));
      buf = ctx.createBuffer(other.length, other[0].length, ctx.sampleRate);
      other.forEach((d, c) => buf.copyToChannel(d as Float32Array<ArrayBuffer>, c));
    }
    out.push({ buf, base: Math.round(r.a * reader.sampleRate) / reader.sampleRate }); // gelesen wird ab einem ganzen Sample
  }
  return out;
}

/** Datei am Stück dekodieren; null = zu gross oder nicht möglich */
async function decodeWhole(ctx: BaseAudioContext, file: File): Promise<AudioBuffer | null> {
  if (file.size > MAX_DECODE_BYTES) return null;
  try {
    return await ctx.decodeAudioData(await file.arrayBuffer());
  } catch {
    return null;
  }
}
/**
 * Ton eines Mediums dekodieren: klein = ganz, gross = nur die Bereiche. null = nicht möglich. `ranges` = immer nur die Bereiche: für
 * viele kurze Durchgänge, die sonst jedes Mal die ganze Datei dekodierten.
 */
async function decodeAsset(ctx: BaseAudioContext, id: string, file: File, ranges: { a: number; b: number }[], signal: AbortSignal, onlyRanges = false): Promise<DecodedPart[] | null> {
  const whole = async (): Promise<DecodedPart[] | null> => {
    const buf = await decodeWhole(ctx, file);
    return buf && [{ buf, base: 0 }];
  };
  const byRange = async (): Promise<DecodedPart[] | null> => {
    const reader = await audioReader(id);
    return reader && decodeRanges(ctx, reader, ranges, signal, onlyRanges);
  };
  return onlyRanges || file.size > RANGE_BYTES ? (await byRange()) ?? whole() : (await whole()) ?? byRange();
}
/** Leser für eine Quelle, die gerechnet wird: verschachtelte Sequenz oder gehaltene Tonhöhe. Letztere geht auch, wenn sich das Medium nur am Stück dekodieren lässt */
async function madeReader(ctx: BaseAudioContext, p: Project, id: string): Promise<AudioReader | null> {
  const reader = await sourceReader(p, id), held = heldSource(id), file = held && getRuntime(held.source)?.file;
  if (reader || !file) return reader;
  const buf = await decodeWhole(ctx, file);
  return buf && pitchHold(bufferReader(buf), held.speed);
}

export interface AudioMix {
  /** Links und rechts bei AUDIO_SAMPLE_RATE; null, wenn nichts Hörbares übrig bleibt */
  channels: Float32Array[] | null;
  warnings: string[];
}

/**
 * Dekodiert die benötigten Assets und rendert den geplanten Mix. `ranges`: siehe `decodeAsset`. `shift` = so viele Sekunden (weniger als
 * ein Sample) nach dem ersten Sample beginnt das erste Bild; damit schliessen Stücke bei krummen Bildraten ohne Versatz aneinander.
 */
export async function renderAudioMix(project: Project, plan: MixPlan, signal: AbortSignal, onProgress?: (fraction: number) => void, opts: { ranges?: boolean; shift?: number } = {}): Promise<AudioMix> {
  const { segments, from, lead, frames } = plan;
  const warnings: string[] = [];
  if (!segments.length) return { channels: null, warnings };
  const fps = project.fps;
  const length = Math.ceil(((frames - lead) / fps) * AUDIO_SAMPLE_RATE);
  const leadIn = Math.round((lead / fps) * AUDIO_SAMPLE_RATE);
  const skip = Math.round(SETTLE_S * AUDIO_SAMPLE_RATE) + leadIn + chainLatencyFrames(AUDIO_SAMPLE_RATE);
  const ctx = new OfflineAudioContext(AUDIO_CHANNELS, skip + length, AUDIO_SAMPLE_RATE);
  /** Zeit im Graphen zu einem Frame des Plans; das erste Bild nach dem Vorlauf beginnt genau auf einem Sample (ausser mit `shift`) */
  const at = (frame: number) => SETTLE_S + leadIn / AUDIO_SAMPLE_RATE + (opts.shift ?? 0) + (frame - lead) / fps;

  // Mischgraph: derselbe wie live (ohne Pegelabgriffe)
  const mix = new MixGraph(ctx, ctx.destination);
  mix.sync(project, false);
  const channels = new Map<string, TrackChannel>();
  const channelFor = (trackId: string): TrackChannel | null => {
    const open = channels.get(trackId);
    if (open) return open;
    const t = project.tracks.find((x) => x.id === trackId);
    if (!t) return null;
    const ch = mix.channel(trackId);
    if (isAutomated(t)) {
      const read = gainReader(t);
      ch.auto.gain.setValueAtTime(gainAtStart(read, from), at(0));
      scheduleGain(ch.auto.gain, read, from, from + frames, (f) => at(f - from));
    }
    channels.set(trackId, ch);
    return ch;
  };

  // Dekodieren
  const assetIds = [...new Set(segments.map((s) => s.assetId))];
  const parts = new Map<string, DecodedPart[]>();
  for (let i = 0; i < assetIds.length; i++) {
    signal.throwIfAborted();
    const id = assetIds[i];
    /** das Medium oder die Sequenz dahinter */
    const { source } = heldSource(id) ?? { source: id };
    const sequence = sequenceOfMix(source), made = sequence !== null || source !== id;
    const name = project.assets[source]?.name ?? source, rt = getRuntime(source);
    if (sequence === null && !rt) warnings.push(`Ton von «${name}» fehlt (Medium offline).`);
    else {
      const need = mergeRanges(segments.filter((s) => s.assetId === id).map((s) => segmentRange(s, project.fps)));
      const reader = made ? await madeReader(ctx, project, id) : null;
      const got = made ? reader && (await decodeRanges(ctx, reader, need, signal, true)) : await decodeAsset(ctx, id, rt!.file, need, signal, opts.ranges);
      if (got) parts.set(id, got);
      else if (rt && rt.file.size > MAX_DECODE_BYTES) warnings.push(`Ton von «${name}» ist zu gross zum Dekodieren (${Math.round(rt.file.size / 1048576)} MB) und fehlt im Export.`);
      // Videos ohne Tonspur landen auch hier – bei reinen Bildquellen unkritisch
      else if (project.assets[source]?.kind === 'audio') warnings.push(`Ton von «${name}» konnte nicht dekodiert werden.`);
    }
    if (sequence !== null) for (const w of nestedMix(project, sequence)?.warnings ?? []) if (!warnings.includes(w)) warnings.push(w);
    onProgress?.(((i + 1) / assetIds.length) * 0.5);
  }

  const reversed = new Map<AudioBuffer, AudioBuffer>();
  let scheduled = 0;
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
    const t0 = at(seg.startFrame);
    const n = seg.gains.length;
    g.gain.setValueAtTime(seg.gains[0], t0);
    for (let i = 0; i < n; i++) {
      // Konstante Abschnitte brauchen keine Zwischenpunkte
      if (i > 0 && i < n - 1 && seg.gains[i] === seg.gains[i - 1] && seg.gains[i] === seg.gains[i + 1]) continue;
      g.gain.linearRampToValueAtTime(seg.gains[i], at(seg.startFrame + i + 0.5));
    }
    g.gain.linearRampToValueAtTime(seg.gains[n - 1], at(seg.startFrame + n));
    src.connect(g).connect(ch.input);
    src.start(t0, offset, (n / fps) * seg.rate); // Dauer in Puffersekunden (unabhängig vom Tempo)
    scheduled++;
  }
  if (!scheduled) return { channels: null, warnings };

  signal.throwIfAborted();
  onProgress?.(0.6);
  const rendered = await ctx.startRendering();
  onProgress?.(1);
  return { channels: Array.from({ length: AUDIO_CHANNELS }, (_, c) => rendered.getChannelData(c).subarray(skip)), warnings };
}
