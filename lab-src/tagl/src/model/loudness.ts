/**
 * Lautheitsmessung nach ITU-R BS.1770-4 / EBU R128 (rein, ohne DOM): K-Bewertung, Blöcke von 400 ms (75 % Überlappung)
 * mit absolutem (−70 LUFS) und relativem Gate (−10 LU), dazu Kurzzeit-Lautheit (3 s) und Lautheitsumfang (LRA).
 * Gemessen wird für 48 kHz (feste Rate des Mischens in Tagl); andere Raten werden abgelehnt.
 */

export const LOUDNESS_RATE = 48_000;
/** Zielwert für Rundfunk in Europa (EBU R128, auch SRG) */
export const TARGET_LUFS = -23;

interface Biquad { b: [number, number, number]; a: [number, number] }
/** Koeffizienten aus BS.1770-4 für 48 kHz */
const SHELF: Biquad = { b: [1.53512485958697, -2.69169618940638, 1.19839281085285], a: [-1.69065929318241, 0.73248077421585] };
const HIGHPASS: Biquad = { b: [1, -2, 1], a: [-1.99004745483398, 0.99007225036621] };

function filter(x: ArrayLike<number>, q: Biquad): Float64Array {
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const [b0, b1, b2] = q.b, [a1, a2] = q.a;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i];
    const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = xi; y2 = y1; y1 = yi;
    y[i] = yi;
  }
  return y;
}

export interface LoudnessResult {
  /** integrierte Lautheit in LUFS; −Infinity bei Stille */
  integrated: number;
  /** höchste Kurzzeit-Lautheit (3 s) in LUFS */
  shortTermMax: number;
  /** höchste Momentanlautheit (400 ms) in LUFS */
  momentaryMax: number;
  /** Lautheitsumfang in LU */
  lra: number;
  /** höchster Abtastwert in dBFS (kein True-Peak) */
  samplePeak: number;
}

const toLufs = (power: number) => (power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity);

/** Leistung (Summe der Kanal-Mittelwerte) für Fenster [start, start+len) mit Prefix-Summen */
function windows(prefix: Float64Array[], total: number, len: number, hop: number): number[] {
  const out: number[] = [];
  for (let s = 0; s + len <= total; s += hop) {
    let p = 0;
    for (const pre of prefix) p += (pre[s + len] - pre[s]) / len;
    out.push(p);
  }
  return out;
}

function percentile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Vorsummen der K-bewerteten Leistung eines Kanals */
function weighted(ch: ArrayLike<number>): Float64Array {
  const f = filter(filter(ch, SHELF), HIGHPASS);
  const pre = new Float64Array(f.length + 1);
  for (let i = 0; i < f.length; i++) pre[i + 1] = pre[i] + f[i] * f[i];
  return pre;
}

/** Misst Mehrkanal-Audio (links/rechts, Gewicht 1; Mono zählt als ein Kanal). */
export function measureLoudness(channels: Float32Array[], sampleRate = LOUDNESS_RATE): LoudnessResult {
  if (sampleRate !== LOUDNESS_RATE) throw new Error(`Lautheit wird nur bei ${LOUDNESS_RATE} Hz gemessen`);
  const n = channels[0]?.length ?? 0;
  let peak = 0;
  for (const ch of channels) for (let i = 0; i < n; i++) {
    const a = Math.abs(ch[i]);
    if (a > peak) peak = a;
  }
  const prefix = channels.map(weighted);
  const out: LoudnessResult = { integrated: -Infinity, shortTermMax: -Infinity, momentaryMax: -Infinity, lra: 0, samplePeak: peak > 0 ? 20 * Math.log10(peak) : -Infinity };
  const blockLen = Math.round(0.4 * sampleRate), hop = Math.round(0.1 * sampleRate);
  const blocks = windows(prefix, n, blockLen, hop);
  if (blocks.length) out.momentaryMax = toLufs(Math.max(...blocks));

  // integriert: absolutes Gate −70, dann relatives Gate −10 LU unter dem Mittel der übrig gebliebenen Blöcke
  const abs = blocks.filter((p) => toLufs(p) > -70);
  if (abs.length) {
    const meanAbs = abs.reduce((a, b) => a + b, 0) / abs.length;
    const rel = toLufs(meanAbs) - 10;
    const kept = abs.filter((p) => toLufs(p) > rel);
    if (kept.length) out.integrated = toLufs(kept.reduce((a, b) => a + b, 0) / kept.length);
  }

  // Kurzzeit (3 s, Schritt 1 s) und Lautheitsumfang (Gate −70, relativ −20 LU, 10.–95. Perzentil)
  const st = windows(prefix, n, Math.round(3 * sampleRate), sampleRate);
  if (st.length) {
    out.shortTermMax = toLufs(Math.max(...st));
    const sAbs = st.filter((p) => toLufs(p) > -70);
    if (sAbs.length) {
      const rel = toLufs(sAbs.reduce((a, b) => a + b, 0) / sAbs.length) - 20;
      const l = sAbs.map(toLufs).filter((v) => v > rel).sort((a, b) => a - b);
      if (l.length) out.lra = percentile(l, 0.95) - percentile(l, 0.1);
    }
  }
  return out;
}

/**
 * Integrierte Lautheit eines einzelnen Clips. Kürzere als ein Messblock (0,4 s) werden mit Stille auf dessen Länge ergänzt, sonst
 * liessen sie sich gar nicht messen.
 */
export function clipLoudness(channels: Float32Array[]): number {
  const min = Math.round(0.4 * LOUDNESS_RATE);
  const pad = (ch: Float32Array) => {
    if (ch.length >= min) return ch;
    const out = new Float32Array(min);
    out.set(ch);
    return out;
  };
  return measureLoudness(channels.map(pad)).integrated;
}

/** Pegel je Frame in LUFS, gemessen in einem kurzen Fenster um die Frame-Mitte (−Infinity bei Stille) */
export function levelPerFrame(channels: Float32Array[], fps: number, frames: number, window = 0.06): Float32Array {
  const n = channels[0]?.length ?? 0;
  const prefix = channels.map(weighted);
  const half = (window / 2) * LOUDNESS_RATE;
  return Float32Array.from({ length: frames }, (_, f) => {
    const mid = ((f + 0.5) / fps) * LOUDNESS_RATE;
    const a = Math.min(n, Math.max(0, Math.round(mid - half)));
    const b = Math.min(n, Math.max(0, Math.round(mid + half)));
    return b > a ? toLufs(prefix.reduce((s, pre) => s + (pre[b] - pre[a]) / (b - a), 0)) : -Infinity;
  });
}

/** Verstärkung in dB, die den Mix auf das Ziel bringt (null bei Stille). */
export function gainToTarget(integrated: number, target = TARGET_LUFS): number | null {
  return Number.isFinite(integrated) ? target - integrated : null;
}

export const formatLufs = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '−∞');
