/**
 * Tempo ändern, ohne dass sich die Tonhöhe ändert. Rein rechnerisch, ohne Browser-Zugriff und ohne Importe.
 *
 * Das Ergebnis ist aus Stücken der Quelle zusammengesetzt (je `H` Samples, rund 40 ms), die selbst unverändert bleiben. Schneller heisst: Zwischen
 * ihnen fällt etwas weg; langsamer: Etwas kommt doppelt. Wo ein Stück genau beginnt, ist in einem kleinen Bereich frei. Gewählt wird unter allen
 * Wegen durch die Quelle der, dessen Nahtstellen am besten zusammenpassen (WSOLA, mit dem günstigsten Weg statt Naht für Naht). Wo einfach
 * weitergespielt wird, gibt es gar keine Naht. Schläge und Konsonanten zählen besonders: Sie sollen weder wegfallen noch doppelt kommen.
 *
 * Gerechnet wird in Abschnitten. Jeder beginnt und endet an einer festen Stelle der Quelle und hängt nur von ihr und vom Tempo ab. Eine Stelle
 * klingt darum immer gleich, egal wo die Wiedergabe beginnt, wie der Clip geschnitten ist und ob gespielt oder exportiert wird. Die Mitte eines
 * Stücks weicht nie mehr als `J·D` Samples von der Uhr ab, und die Abweichungen summieren sich nicht.
 *
 * Grenzen: Bis etwa 0,5× und 2× bleibt Sprache sauber und kein Schlag geht verloren. Darunter wird der Klang körnig, darüber fallen zwangsläufig
 * Laute weg (bei 10× sind nur noch 40 von 400 ms zu hören). Die Tonhöhe stimmt überall.
 */

/** Masse für ein Tempo bei einer Abtastrate; Positionen in Samples der Quelle */
export interface StretchGrid {
  rate: number;
  speed: number;
  /** Raster der Suche; erst am Schluss wird auf das Sample genau gesucht */
  D: number;
  /** Länge eines Stücks */
  H: number;
  /** Länge der Überblendung an einer Naht */
  V: number;
  /** Danach läuft das neue Stück allein; so weit reicht ein Abschnitt über seine Ränder hinaus */
  G: number;
  /** Spielraum für den Anfang eines Stücks nach beiden Seiten, in Rasterschritten */
  J: number;
  /** Vergleichsfenster an einer Naht, in Rasterschritten: Beginn gegenüber dem Anfang des neuen Stücks und Länge */
  W: number;
  T: number;
  /** Stücke je Abschnitt */
  K: number;
}

const MS = { piece: 40, fade: 10, slack: 15, around: 5 };
/**
 * Spielraum (ms der Quelle). Bei hohem Tempo mehr, damit kein Schlag zwischen zwei Stücke fallen muss (gespielt bleiben es höchstens 15 ms),
 * bei sehr tiefem so viel, dass ihn ein Stück ganz übernehmen kann.
 */
const slackMs = (speed: number) => Math.max(MS.slack * Math.min(2.5, Math.max(1, speed)), 28 - MS.piece * speed);
/** Raster der Suche (Hz) */
const SEARCH_RATE = 4000;
/** Länge eines Abschnitts (s), und wie viel Quelle er höchstens umfasst */
const CHUNK_S = 4;
const CHUNK_SOURCE_S = 12;
/** Kosten eines Weges: je Naht der Unterschied (0 = passt genau, 2 = nichts gemeinsam), dazu die Abweichung von der Uhr … */
const PULL = 0.2;
/** … und jeder Einsatz, der wegfiele oder doppelt käme */
const ONSET = 8;
/** Was leiser ist (−70 dBFS), gilt als Stille: Dort zählt nur noch die Uhr */
const FLOOR = 1e-7;

export function stretchGrid(rate: number, speed: number): StretchGrid {
  const D = Math.max(1, Math.round(rate / SEARCH_RATE));
  const on = (ms: number) => Math.max(1, Math.round((rate * ms) / 1000 / D));
  const G = D * Math.ceil((64 * Math.max(1, rate / 48000)) / D), V = D * on(MS.fade), H = D * on(MS.piece);
  return {
    rate, speed, D, H, V, G,
    J: on(slackMs(speed)),
    W: -(G + V) / D - on(MS.around),
    T: V / D + 2 * on(MS.around),
    K: Math.max(20, Math.floor((Math.min(CHUNK_S, CHUNK_SOURCE_S / speed) * rate) / H)),
  };
}

/** Anfang des Stücks `k` nach der Uhr, in Rasterschritten: Seine Mitte liegt dort, wo die Quelle in der Mitte seiner Spielzeit steht */
const ideal = ({ H, D, speed }: StretchGrid, k: number) => (k ? Math.max(0, Math.round((((k + 0.5) * speed - 0.5) * H) / D)) : 0);

/** Bereich der Quelle [a, b) in Samples, den Abschnitt `n` braucht. Er kann vor dem Anfang beginnen und hinter dem Ende aufhören (Stille) */
export function stretchRange(g: StretchGrid, n: number): [number, number] {
  const { D, H, G, J, W, T, K } = g;
  return [(ideal(g, n * K) - J + W - 2) * D, (ideal(g, (n + 1) * K) + J + T + 4) * D + H + G];
}

/**
 * Abschnitt `n` rechnen: K·H Samples, dazu je G davor und dahinter (für die Umrechnung auf eine andere Rate). `src` = je Kanal der Bereich
 * `stretchRange(g, n)`. Der Generator hält immer wieder an, damit die Oberfläche dazwischen zum Zug kommt; das Ergebnis kommt am Schluss.
 */
export function* stretchSteps(g: StretchGrid, n: number, src: readonly Float32Array[]): Generator<void, Float32Array[], void> {
  const { H, V, G, K } = g;
  const [base] = stretchRange(g, n);
  const at = yield* findPath(g, n, src, base);
  const fade = Float64Array.from({ length: V }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / V));
  const out = src.map(() => new Float32Array(K * H + 2 * G));
  const copy = (o: number, from: number, len: number) => src.forEach((d, c) => out[c].set(d.subarray(from - base, from - base + len), o));
  copy(0, at[0] - G, G);
  for (let k = 0; k < K; k++) {
    // Stück k, an seinem Ende die Naht zum nächsten: `b` ist dessen Anfang, zurückgerechnet auf den Anfang von k
    const o = G + k * H, a = at[k], b = at[k + 1] - H, seam = H - G - V;
    copy(o, a, seam);
    if (a === b) copy(o + seam, a + seam, V);
    else blend(src, out, a + seam - base, b + seam - base, o + seam, fade);
    copy(o + H - G, b + H - G, G);
  }
  copy(G + K * H, at[K], G);
  return out;
}
/** Dasselbe in einem Zug */
export function stretchChunk(g: StretchGrid, n: number, src: readonly Float32Array[]): Float32Array[] {
  const steps = stretchSteps(g, n, src);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** Von Stelle `i` nach `j` überblenden, gleich laut über die ganze Naht, ob sich die beiden Seiten gleichen oder nicht */
function blend(src: readonly Float32Array[], out: readonly Float32Array[], i: number, j: number, o: number, fade: Float64Array) {
  const n = fade.length;
  let ab = 0, aa = 0, bb = 0;
  for (const d of src) for (let t = 0; t < n; t++) {
    const a = d[i + t], b = d[j + t];
    ab += a * b;
    aa += a * a;
    bb += b * b;
  }
  const like = aa && bb ? Math.max(0, Math.min(1, ab / Math.sqrt(aa * bb))) : aa || bb ? 0 : 1;
  src.forEach((d, c) => {
    const q = out[c];
    for (let t = 0; t < n; t++) {
      const w = fade[t], u = 1 - w;
      q[o + t] = (u * d[i + t] + w * d[j + t]) / Math.sqrt(u * u + w * w + 2 * like * u * w);
    }
  });
}

/**
 * Einsätze: Stellen, an denen der Ton plötzlich viel lauter wird. Rückgabe: laufende Summe je Rasterschritt; ein deutlicher Einsatz zählt 1,
 * verteilt auf seine ersten Millisekunden. Die Differenz zweier Stellen sagt also, wie viele dazwischen liegen.
 */
function onsets(src: readonly Float32Array[], D: number, len: number, rate: number): Float64Array {
  const ms = (t: number) => Math.max(1, Math.round((rate * t) / 1000 / D));
  const sum = new Float64Array(len + 1);
  for (let q = 0; q < len; q++) {
    let e = 0;
    for (const d of src) for (let i = q * D, end = i + D; i < end; i++) e += d[i] * d[i];
    sum[q + 1] = sum[q] + e;
  }
  const mean = (a: number, b: number) => (sum[Math.min(len, b)] - sum[Math.max(0, a)]) / Math.max(1, Math.min(len, b) - Math.max(0, a));
  const after = ms(4), before = ms(20), gap = ms(1), attack = ms(12), lead = ms(2), floor = FLOOR * D * src.length, usual = mean(0, len) + floor;
  const out = new Float64Array(len + 1);
  let peak = 0, at = -1;
  for (let q = 0; q <= len; q++) {
    if (at >= 0 && (q === len || q - at > attack)) {
      const from = Math.max(0, at - lead), to = Math.min(len, at + attack);
      for (let i = from; i < to; i++) out[i + 1] += peak / (to - from);
      at = -1;
      peak = 0;
    }
    const now = mean(q, q + after) + floor, rise = 10 * Math.log10(now / (mean(q - gap - before, q - gap) + floor));
    if (rise < 6) continue;
    // ab 6 dB, voll ab 18 dB; was 30 dB unter dem Durchschnitt liegt, stört niemanden
    const v = Math.min(1, (rise - 6) / 12) * Math.min(1, Math.max(0, 10 * Math.log10(now / usual) + 30) / 20);
    if (v > peak) {
      peak = v;
      at = q;
    }
  }
  for (let q = 0; q < len; q++) out[q + 1] += out[q];
  return out;
}

/** Anfänge der Stücke n·K … (n+1)·K; der erste und der letzte stehen fest */
function* findPath(g: StretchGrid, n: number, src: readonly Float32Array[], base: number): Generator<void, number[], void> {
  const { D, H, J, W, T, K } = g;
  const h = H / D, wide = 2 * J + 1, first = n * K, off = base / D;
  // Grobe Fassung für die Suche: ein Wert je Rasterschritt, alle Kanäle in einem. Ungleich gewichtet, damit sich gegenphasiger Ton nicht aufhebt
  const len = Math.floor(src[0].length / D);
  const low = new Float64Array(len);
  src.forEach((d, c) => {
    const weight = (c & 1 ? 0.5 : 1) / D;
    for (let q = 0, i = 0; q < len; q++) {
      let sum = 0;
      for (const end = i + D; i < end; i++) sum += d[i];
      low[q] += sum * weight;
    }
  });
  yield;
  /** Energie im Fenster ab q */
  const energy = new Float64Array(len + 1);
  for (let q = len - 1; q >= 0; q--) energy[q] = energy[q + 1] + low[q] ** 2 - (low[q + T] ?? 0) ** 2;
  const attack = onsets(src, D, len, g.rate);
  yield;

  const pull = Float64Array.from({ length: wide }, (_, j) => PULL * ((j - J) / J) ** 2);
  const back = Array.from({ length: K + 1 }, () => new Int16Array(wide));
  /** Kosten des besten Weges bis zu jedem möglichen Anfang des jetzigen Stücks */
  let cost: Float64Array = new Float64Array(wide).fill(Infinity);
  cost[J] = 0;
  /** Fenster des frühesten möglichen Anfangs von Stück k */
  const window = (k: number) => ideal(g, first + k) - off + W - J;
  for (let k = 1; k <= K; k++) {
    cost = nextStep(cost, back[k], window(k - 1) + h, window(k), low, energy, attack, pull, T, k === K);
    yield;
  }
  const steps = new Array<number>(K + 1);
  for (let k = K, j = J; k >= 0; k--) {
    steps[k] = ideal(g, first + k) + j - J;
    j = back[k][j];
  }

  // Die Nähte auf das Sample genau legen. Der Weg läuft dafür etwas neben dem Raster (`drift`); vor dem Ende kehrt er in kleinen Schritten zurück
  const at = steps.map((q) => q * D);
  const isSeam = (k: number) => steps[k] !== steps[k - 1] + h;
  let left = 0;
  for (let k = 1; k <= K; k++) if (isSeam(k)) left++;
  for (let k = 1, drift = 0; k <= K; k++) {
    if (isSeam(k)) {
      const room = Math.min(2 * D, Math.round((--left * D) / 3));
      const near = (e: number) => Math.max(-room, Math.min(room, e));
      drift = bestShift(src, at[k - 1] + H + W * D - base, at[k] + W * D - base, T * D, near(drift - D), near(drift + D), near(drift));
      if (k % 8 === 0) yield;
    }
    at[k] += drift;
  }
  return at;
}

/**
 * Ein Stück weiter: für jeden seiner möglichen Anfänge den besten Vorgänger suchen. `u0`, `w0` = Fenster der Fortsetzung des vorigen Stücks und des
 * Anfangs des neuen, je beim frühesten Anfang. `end` = der Anfang steht fest (Mitte).
 */
function nextStep(cost: Float64Array, back: Int16Array, u0: number, w0: number, low: Float64Array, energy: Float64Array, attack: Float64Array, pull: Float64Array, T: number, end: boolean): Float64Array {
  const wide = cost.length, seam = T >> 1;
  let level = 0;
  for (let i = 0; i < wide; i++) level += energy[u0 + i] + energy[w0 + i];
  level = level / wide / 2 + FLOOR * T;
  const next = new Float64Array(wide).fill(Infinity);
  const lo = end ? wide >> 1 : 0, hi = end ? lo : wide - 1;
  // Alle Paare mit gleichem Abstand der beiden Fenster hintereinander: Das Skalarprodukt läuft mit
  for (let d = lo - (wide - 1); d <= hi; d++) {
    let i = Math.max(0, lo - d), j = i + d, dot = 0;
    for (let t = 0, u = u0 + i, w = w0 + j; t < T; t++) dot += low[u + t] * low[w + t];
    for (; i < wide && j <= hi; i++, j++) {
      const u = u0 + i, w = w0 + j;
      let c = cost[i] + pull[j];
      if (u !== w) {
        // hoch 1,5: Eine schlechte Naht wiegt schwerer als mehrere gute
        const miss = Math.max(0, energy[u] + energy[w] - 2 * dot) / level;
        c += miss * Math.sqrt(miss) + ONSET * Math.abs(attack[w + seam] - attack[u + seam]);
      }
      if (c < next[j]) {
        next[j] = c;
        back[j] = i;
      }
      dot += low[u + T] * low[w + T] - low[u] * low[w];
    }
  }
  return next;
}

/** Verschiebung von `j` zwischen `lo` und `hi`, bei der sich die beiden Stellen am ähnlichsten sind; in der Stille `rest` */
function bestShift(src: readonly Float32Array[], i: number, j: number, len: number, lo: number, hi: number, rest: number): number {
  let best = rest, top = 0;
  for (let e = lo; e <= hi; e++) {
    let ab = 0, bb = 0;
    for (const d of src) for (let t = 0; t < len; t++) {
      const b = d[j + e + t];
      ab += d[i + t] * b;
      bb += b * b;
    }
    const like = bb ? ab / Math.sqrt(bb) : 0;
    if (like > top) {
      top = like;
      best = e;
    }
  }
  return best;
}
