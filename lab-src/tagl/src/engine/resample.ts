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
