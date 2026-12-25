/** Halbe Breite des Filters in Schwingungen der tieferen Rate, Zwischenstellungen und Form des Fensters (Kaiser, etwa −100 dB) */
const HALF = 24;
const PHASES = 512;
const BETA = 9;
const bessel = (x: number) => {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 40; k++) sum += term *= (x / (2 * k)) ** 2;
  return sum;
};
const kernels = new Map<number, Float32Array>();
/** Rechte Hälfte des Filterkerns (gefensterter Sinus cardinalis) für eine Grenzfrequenz, `PHASES` Werte je Quellsample */
function kernel(cut: number): Float32Array {
  const have = kernels.get(cut);
  if (have) return have;
  const reach = HALF / cut;
  const out = new Float32Array(Math.ceil(reach * PHASES) + 2);
  for (let i = 0; i < out.length; i++) {
    const x = i / PHASES;
    const w = x < reach ? bessel(BETA * Math.sqrt(1 - (x / reach) ** 2)) / bessel(BETA) : 0;
    out[i] = w * cut * (x ? Math.sin(Math.PI * cut * x) / (Math.PI * cut * x) : 1);
  }
  kernels.set(cut, out);
  return out;
}
/**
 * Abschnitt in bester Güte auf eine andere Rate umrechnen (Filterkern statt Interpolation). Ausserhalb gilt Stille. `at` = Stelle in `data`
 * (auch gebrochen) für das erste Sample, `count` = so viele Samples; ohne Angabe alles.
 */
export function convertRate(data: Float32Array, from: number, to: number, at = 0, count = Math.round((data.length * to) / from)): Float32Array {
  if (from === to && !at && count === data.length) return data;
  const step = from / to;
  // Beim Herunterrechnen so tief filtern, dass nichts zurückgespiegelt wird; beim Hinaufrechnen knapp unter der halben Quellrate
  const cut = Math.min(1, to / from) * 0.97;
  const k = kernel(cut);
  const reach = HALF / cut;
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const x = at + i * step;
    let sum = 0;
    for (let j = Math.max(0, Math.ceil(x - reach)), end = Math.min(data.length - 1, Math.floor(x + reach)); j <= end; j++) {
      const p = Math.abs(x - j) * PHASES;
      const n = p | 0;
      sum += data[j] * (k[n] + (k[n + 1] - k[n]) * (p - n));
    }
    out[i] = sum;
  }
  return out;
}

/**
 * Fortlaufender Umrechner auf eine Zielrate mit beliebigem Tempo (rein, ohne Browser-Zugriff). Rechnet über Puffergrenzen
 * hinweg weiter, deshalb gibt es an den Übergängen keine Sprünge oder Knackser. Interpolation: kubisch (Hermite).
 */
export class StreamResampler {
  private q: Float32Array[];
  private len = 0;
  /** Leseposition in `q` (Quellsamples, mit Nachkommastellen); das erste Sample dient nur der Interpolation */
  private pos = 1;

  /** `step` = Quellsamples je Zielsample (Quellrate × Tempo ÷ Zielrate) */
  constructor(readonly step: number, readonly channels: number) {
    this.q = Array.from({ length: channels }, () => new Float32Array(1));
    this.len = 1;
  }

  /** Quellsamples anhängen (je Kanal; fehlende Kanäle übernehmen den letzten vorhandenen) */
  push(data: readonly Float32Array[]): void {
    const n = data[0]?.length ?? 0;
    if (!n) return;
    const drop = Math.max(0, Math.min(this.len - 1, Math.floor(this.pos) - 1));
    const keep = this.len - drop;
    this.q = this.q.map((old, c) => {
      const out = new Float32Array(keep + n);
      out.set(old.subarray(drop, this.len));
      out.set(data[Math.min(c, data.length - 1)], keep);
      return out;
    });
    this.len = keep + n;
    this.pos -= drop;
  }
  /** Quellsamples überspringen (auch gebrochen), z. B. bis zum gewünschten Einstieg */
  skip(samples: number): void {
    this.pos += samples;
  }

  /** So viele Zielsamples lassen sich gerade erzeugen */
  get available(): number {
    return Math.max(0, Math.floor((this.len - 3 - this.pos) / this.step) + 1);
  }

  /** Bis zu `n` Zielsamples nach `out` schreiben; Rückgabe: tatsächlich geschriebene. `flush` nimmt auch die letzten Samples. */
  pull(out: readonly Float32Array[], n: number, flush = false): number {
    let count = Math.min(n, this.available);
    if (flush) count = Math.min(n, Math.max(0, Math.ceil((this.len - this.pos) / this.step)));
    const { step, len } = this;
    for (let c = 0; c < this.channels; c++) {
      const q = this.q[c];
      const o = out[c];
      if (step === 1 && Number.isInteger(this.pos)) {
        const part = q.subarray(this.pos, Math.min(len, this.pos + count));
        o.set(part);
        if (part.length < count) o.fill(0, part.length, count);
        continue;
      }
      for (let i = 0; i < count; i++) {
        const p = this.pos + i * step;
        const k = Math.floor(p);
        const f = p - k;
        const a = q[k - 1] ?? 0;
        const b = q[k] ?? 0;
        const d = q[k + 1] ?? 0;
        const e = q[k + 2] ?? 0;
        o[i] = b + 0.5 * f * (d - a + f * (2 * a - 5 * b + 4 * d - e + f * (3 * (b - d) + e - a)));
      }
    }
    this.pos += count * step;
    return count;
  }
}
