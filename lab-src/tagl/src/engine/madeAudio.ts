/**
 * Ton, der nicht fertig in einer Datei liegt, sondern gerechnet wird: der Mix einer verschachtelten Sequenz (nestedMix.ts) und ein Clip, der bei
 * anderem Tempo seine Tonhöhe hält (pitchHold.ts). Für Wiedergabe und Export ist es eine Quelle wie jede andere. Beide lesen dieselben
 * Stücke, spielen also dieselben Samples.
 *
 * Gerechnet wird in Stücken fester Lage, sobald eines gebraucht wird, das nächste im Voraus; am stehenden Playhead rechnet audioPlayer.ts schon
 * einige Sekunden voraus. Fertige Stücke bleiben liegen, bis der Platz gebraucht wird.
 */
import type { AudioReader } from './audioSources';
import { LruCache } from './frameCache';

/** Alle gerechneten Töne haben diese Rate, wie der Export */
export const MADE_RATE = 48_000;
/** So viel (s) liefert der Leser aufs Mal */
const BLOCK_S = 1;
/** Fertige Stücke aller Quellen zusammen */
const CACHE_BYTES = 192 * 1024 * 1024;

const chunks = new LruCache<Promise<Float32Array[]>>(CACHE_BYTES, 2000);
let uid = 0;

export abstract class MadeAudio implements AudioReader {
  readonly sampleRate = MADE_RATE;
  readonly start: number = 0;
  abstract readonly channels: number;
  /** unterscheidet Fassungen derselben Quelle */
  readonly id = `ton${++uid}`;
  /** So lange (s) hat das letzte Stück gebraucht */
  private cost = 0;

  /** Länge in Samples, soweit bekannt (Infinity = noch offen) */
  abstract get length(): number;
  /** Sample, auf dem Stück `n` beginnt */
  protected abstract first(n: number): number;
  /** Stück, in dem ein Sample liegt */
  protected abstract chunkOf(i: number): number;
  /** Stück `n` rechnen: first(n) bis first(n + 1) */
  protected abstract make(n: number): Promise<Float32Array[]>;

  /** Stück `n` rechnen oder nehmen, was schon da ist */
  protected chunk(n: number): Promise<Float32Array[]> {
    const key = `${this.id}|${n}`;
    const have = chunks.get(key);
    if (have) return have;
    const t0 = performance.now();
    const work = this.make(n);
    work.then(() => (this.cost = (performance.now() - t0) / 1000), () => chunks.drop(key));
    chunks.set(key, work, (this.first(n + 1) - this.first(n)) * this.channels * 4);
    return work;
  }

  async prepare(t: number, speed: number, seconds?: number, stop?: () => boolean): Promise<void> {
    const last = () => Math.max(0, this.length - 1);
    const of = (s: number) => this.chunkOf(Math.max(0, Math.min(last(), Math.round(s * this.sampleRate))));
    if (this.length <= 0) return;
    /** letztes nötiges Stück: Ohne Angabe so weit, dass das nächste fertig ist, bevor die Wiedergabe dort ankommt */
    const end = () => of(t + speed * (seconds ?? Math.max(1, 2.5 * this.cost)));
    for (let n = of(t); (end() - n) * speed >= 0 && !stop?.(); n += Math.sign(speed)) await this.chunk(n);
  }

  async *stream(t: number, end = Infinity): AsyncGenerator<Float32Array[], void, unknown> {
    const last = end * this.sampleRate;
    let i = Math.max(0, Math.round(t * this.sampleRate));
    while (i < Math.min(last, this.length)) {
      const n = this.chunkOf(i), a = this.first(n), b = this.first(n + 1);
      const data = await this.chunk(n);
      if (b < Math.min(last, this.length)) void this.chunk(n + 1).catch(() => {}); // fertig, bis die Wiedergabe dort ankommt
      const to = Math.min(b, i + BLOCK_S * this.sampleRate);
      yield data.map((d) => d.subarray(i - a, to - a));
      i = to;
    }
  }
}
