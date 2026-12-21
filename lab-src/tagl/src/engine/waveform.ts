import { audioGraph } from './audio';

export interface Peaks {
  /** Maximale Amplitude (0..1) je Bucket */
  data: Float32Array;
  perSec: number;
}

const MAX_BYTES = 250 * 1024 * 1024;

/**
 * Dekodiert die Audiospur über WebAudio und bildet Peaks.
 * Limit: sehr grosse Dateien werden übersprungen (decodeAudioData lädt alles in den Speicher).
 * Ausbau: Streaming-Dekodierung per WebCodecs AudioDecoder oder Peaks in einem Worker.
 */
export async function computePeaks(file: File, targetPerSec = 100): Promise<Peaks> {
  if (file.size > MAX_BYTES) throw new Error('Datei zu gross für Wellenform');
  const buf = await file.arrayBuffer();
  const audio = await audioGraph.ctx.decodeAudioData(buf);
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
