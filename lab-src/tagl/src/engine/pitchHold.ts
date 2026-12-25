/**
 * «Tonhöhe halten»: eine Tonquelle (Medium oder verschachtelte Sequenz) bei anderem Tempo, aber gleicher Tonhöhe. Ihre Zeit ist die gespielte.
 * Wiedergabe, Export und verschachtelte Sequenzen lesen dieselben gerechneten Stücke (madeAudio.ts, Verfahren in timeStretch.ts). Rückwärts
 * lesen sie sie einfach vom Ende her: Auch dann stimmt die Tonhöhe.
 *
 * Kann der Browser ein Medium nicht stückweise dekodieren (audioSources.ts), spielt es wie immer über ein Medienelement. Dann hält der Browser die
 * Tonhöhe auf seine Art (`preservesPitch`), nur der Export rechnet wie hier.
 */
import type { AudioReader } from './audioSources';
import { MADE_RATE, MadeAudio } from './madeAudio';
import { convertRate } from './resample';
import { stretchGrid, stretchRange, stretchSteps, type StretchGrid } from './timeStretch';

/** So lange (ms) wird am Stück gerechnet, bevor die Oberfläche wieder drankommt */
const SLICE_MS = 6;
/** Sofort weitermachen, aber hinter allem, was schon ansteht (`setTimeout` wartet nach ein paar Malen 4 ms, im Hintergrund eine Sekunde) */
const pause = () => new Promise<void>((ok) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    ok();
  };
  port2.postMessage(0);
});

export class PitchHold extends MadeAudio {
  readonly channels: number;
  readonly start: number;
  private readonly grid: StretchGrid;
  /** Hier hört die Quelle auf (Samples), sobald eine Lesung dort angekommen ist */
  private end = Infinity;

  constructor(private readonly inner: AudioReader, readonly speed: number) {
    super();
    this.channels = inner.channels;
    this.start = inner.start / speed;
    this.grid = stretchGrid(inner.sampleRate, speed);
  }

  /** Samples der Quellrate je Abschnitt */
  private get size() {
    return this.grid.K * this.grid.H;
  }
  get length() {
    return Math.ceil((this.end / this.speed) * (MADE_RATE / this.grid.rate));
  }
  protected first(n: number) {
    return Math.ceil((n * this.size * MADE_RATE) / this.grid.rate);
  }
  protected chunkOf(i: number) {
    return Math.floor((i * this.grid.rate) / (this.size * MADE_RATE));
  }

  protected async make(n: number): Promise<Float32Array[]> {
    const { grid } = this;
    const steps = stretchSteps(grid, n, await this.read(...stretchRange(grid, n)));
    let made = steps.next();
    for (let t = performance.now(); !made.done; made = steps.next()) if (performance.now() - t > SLICE_MS) {
      await pause();
      t = performance.now();
    }
    // Auf die Rate des Exports; `at` = Stelle im Abschnitt, auf die das erste Sample fällt
    const first = this.first(n), count = this.first(n + 1) - first, at = grid.G + (first * grid.rate) / MADE_RATE - n * this.size;
    return made.value.map((d) => (grid.rate === MADE_RATE ? d.slice(at, at + count) : convertRate(d, grid.rate, MADE_RATE, at, count)));
  }

  /** Bereich [a, b) der Quelle in Samples; davor und dahinter Stille */
  private async read(a: number, b: number): Promise<Float32Array[]> {
    const { rate } = this.grid;
    const out = Array.from({ length: this.channels }, () => new Float32Array(b - a));
    let at = Math.max(0, a);
    if (at >= Math.min(b, this.end)) return out;
    for await (const part of this.inner.stream(at / rate, b / rate)) {
      const n = Math.min(part[0].length, b - at);
      part.forEach((d, c) => out[c]?.set(n < d.length ? d.subarray(0, n) : d, at - a));
      at += n;
      if (at >= b) return out;
    }
    this.end = Math.min(this.end, at);
    return out;
  }
}

const made = new WeakMap<AudioReader, Map<number, PitchHold>>();
/** Quelle beim Tempo `speed` mit ihrer eigenen Tonhöhe; je Leser und Tempo gibt es sie einmal */
export function pitchHold(inner: AudioReader, speed: number): PitchHold {
  const all = made.get(inner) ?? made.set(inner, new Map()).get(inner)!;
  return all.get(speed) ?? all.set(speed, new PitchHold(inner, speed)).get(speed)!;
}
