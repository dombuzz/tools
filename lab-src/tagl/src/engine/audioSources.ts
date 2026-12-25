/**
 * Ton aus Mediendateien stückweise dekodieren (WebCodecs über mediabunny) statt ganze Dateien in den Speicher zu laden.
 * Genutzt von Wiedergabe (audioPlayer.ts), Wellenformen (waveform.ts) und Export (export/audioRender.ts). Kann der
 * Browser den Codec so nicht dekodieren, liefert `audioReader` null und die Aufrufer weichen auf Medienelemente bzw.
 * `decodeAudioData` aus.
 */
import { getRuntime } from './mediaRegistry';

export interface AudioReader {
  sampleRate: number;
  channels: number;
  /** Sekunden, ab denen es Ton gibt */
  start: number;
  /** PCM je Kanal ab `t` (Sekunden), lückenlos; Lücken in der Datei werden mit Stille gefüllt */
  stream(t: number, end?: number): AsyncGenerator<Float32Array[], void, unknown>;
  /**
   * Nur bei Ton, der erst gerechnet werden muss (madeAudio.ts): bereitstellen, was in den nächsten `seconds` ab `t` gespielt wird (ohne
   * Angabe: genug, um loszuspielen). `speed` = Tempo, negativ rückwärts; `stop` bricht ab.
   */
  prepare?(t: number, speed: number, seconds?: number, stop?: () => boolean): Promise<void>;
}

interface Entry {
  url: string;
  promise: Promise<AudioReader | null>;
  value: AudioReader | null | undefined;
  close: () => void;
}
const cache = new Map<string, Entry>();

const pcmOf = (b: AudioBuffer): Float32Array[] => Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));

async function open(file: Blob, onClose: (f: () => void) => void): Promise<AudioReader | null> {
  if (typeof AudioDecoder === 'undefined' && !/wav/i.test(file.type)) return null;
  const mb = await import('mediabunny');
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  onClose(() => input.dispose());
  const track = await input.getPrimaryAudioTrack();
  if (!track || !(await track.canDecode())) {
    input.dispose();
    return null;
  }
  const sink = new mb.AudioBufferSink(track);
  const sampleRate = track.sampleRate;
  const start = await track.getFirstTimestamp();
  return {
    sampleRate,
    channels: track.numberOfChannels,
    start,
    async *stream(t, end = Infinity) {
      let at = t; // Quellzeit, bis zu der bereits geliefert wurde
      for await (const { buffer, timestamp } of sink.buffers(Math.max(start, t), Number.isFinite(end) ? end : undefined)) {
        let data = pcmOf(buffer);
        const gap = Math.round((timestamp - at) * sampleRate);
        if (gap > 48) {
          // Ton beginnt später oder hat eine Lücke: Stille einfügen
          yield data.map(() => new Float32Array(gap));
        } else if (gap < 0) data = data.map((d) => d.subarray(Math.min(d.length, -gap)));
        if (data[0].length) yield data;
        at = Math.max(at, timestamp + buffer.length / sampleRate);
        if (at >= end) return;
      }
    },
  };
}

function entry(assetId: string): Entry | null {
  const rt = getRuntime(assetId);
  if (!rt) return null;
  const old = cache.get(assetId);
  if (old?.url === rt.url) return old;
  old?.close();
  const e: Entry = { url: rt.url, value: undefined, close: () => {}, promise: Promise.resolve(null) };
  e.promise = open(rt.file, (f) => void (e.close = f))
    .catch(() => null)
    .then((r) => (e.value = r));
  cache.set(assetId, e);
  return e;
}

/** Leser für ein Medium öffnen (einmal je Datei); null = so nicht dekodierbar oder kein Ton */
export const audioReader = (assetId: string): Promise<AudioReader | null> => entry(assetId)?.promise ?? Promise.resolve(null);
/** Schon bekanntes Ergebnis: Leser, null (geht nicht) oder undefined (wird noch geprüft; stösst die Prüfung an) */
export const audioReaderState = (assetId: string): AudioReader | null | undefined => entry(assetId)?.value;

/** Länge des Bereichs [a, b) Sekunden in Samples */
export const rangeLength = (r: AudioReader, a: number, b: number): number => Math.max(0, Math.round((b - a) * r.sampleRate));
/** Bereich [a, b) Sekunden als zusammenhängendes PCM je Kanal; `out` = dort hineinschreiben */
export async function readRange(r: AudioReader, a: number, b: number, out?: Float32Array[], signal?: AbortSignal): Promise<Float32Array[]> {
  const n = rangeLength(r, a, b);
  out ??= Array.from({ length: r.channels }, () => new Float32Array(n));
  let at = 0;
  if (n) for await (const part of r.stream(a, b)) {
    signal?.throwIfAborted();
    const k = Math.min(part[0].length, n - at);
    part.forEach((d, c) => out[c]?.set(k < d.length ? d.subarray(0, k) : d, at));
    at += k;
    if (at >= n) break;
  }
  return out;
}

/** Fertig dekodierter Ton als Leser */
export const bufferReader = (b: AudioBuffer): AudioReader => ({
  sampleRate: b.sampleRate,
  channels: b.numberOfChannels,
  start: 0,
  async *stream(t, end = Infinity) {
    const from = Math.max(0, Math.round(t * b.sampleRate)), to = Math.min(b.length, Math.round(end * b.sampleRate));
    if (to > from) yield pcmOf(b).map((d) => d.subarray(from, to));
  },
});

/** Rückwärts ab `t`: Blöcke werden vorwärts gelesen und umgedreht geliefert */
export async function* reverseStream(r: AudioReader, t: number, block = 0.5): AsyncGenerator<Float32Array[], void, unknown> {
  for (let end = t; end > 0; end -= block) {
    void r.prepare?.(end, -1, 5).catch(() => {}); // was als Nächstes kommt, liegt davor
    const part = await readRange(r, Math.max(0, end - block), end);
    yield part.map((d) => d.reverse());
  }
}
