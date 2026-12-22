import { audioGraph } from './audio';
import { audioReader } from './audioSources';

export interface Peaks {
  /** Maximale Amplitude (0..1) je Bucket */
  data: Float32Array;
  perSec: number;
}

/** Kleine Dateien dekodiert der Browser am Stück (schnell), grössere werden stückweise gelesen. */
const WHOLE_BYTES = 60 * 1024 * 1024;

/** Spitzenwerte der Audiospur für die Wellenform. Grosse Videodateien belasten den Speicher nicht: gelesen wird nur der Ton. */
export async function computePeaks(assetId: string, file: File, targetPerSec = 100): Promise<Peaks> {
  if (file.size <= WHOLE_BYTES) {
    try {
      return peaksOf(await audioGraph.ctx.decodeAudioData(await file.arrayBuffer()), targetPerSec);
    } catch {
      /* Format am Stück nicht dekodierbar: stückweise versuchen */
    }
  }
  const reader = await audioReader(assetId);
  if (!reader) throw new Error('Ton nicht dekodierbar');
  const bucket = Math.max(1, Math.floor(reader.sampleRate / targetPerSec));
  let out = new Float32Array(4096);
  let pos = 0; // Samples ab Dateianfang
  let last = performance.now();
  for await (const part of reader.stream(0)) {
    const n = part[0].length;
    const need = Math.ceil((pos + n) / bucket);
    if (need > out.length) {
      const bigger = new Float32Array(Math.max(need, out.length * 2));
      bigger.set(out);
      out = bigger;
    }
    for (const d of part) for (let i = 0; i < n; i++) {
      const v = d[i] < 0 ? -d[i] : d[i];
      const k = ((pos + i) / bucket) | 0;
      if (v > out[k]) out[k] = v;
    }
    pos += n;
    if (performance.now() - last > 12) {
      await new Promise((r) => setTimeout(r, 0)); // Oberfläche nicht blockieren
      last = performance.now();
    }
  }
  return { data: out.slice(0, Math.ceil(pos / bucket)), perSec: reader.sampleRate / bucket };
}

function peaksOf(audio: AudioBuffer, targetPerSec: number): Peaks {
  const bucket = Math.max(1, Math.floor(audio.sampleRate / targetPerSec));
  const n = Math.ceil(audio.length / bucket);
  const out = new Float32Array(n);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const d = audio.getChannelData(c);
    for (let i = 0; i < n; i++) {
      let m = out[i];
      const s = i * bucket;
      const e = Math.min(d.length, s + bucket);
      for (let j = s; j < e; j++) {
        const v = d[j] < 0 ? -d[j] : d[j];
        if (v > m) m = v;
      }
      out[i] = m;
    }
  }
  return { data: out, perSec: audio.sampleRate / bucket };
}
