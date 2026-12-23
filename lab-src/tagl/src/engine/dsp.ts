/**
 * Gemeinsame DSP-Kette für Live-Wiedergabe (AudioContext) UND Offline-Export (OfflineAudioContext).
 * Beide bauen ihren Graphen ausschliesslich mit diesen Funktionen und denselben Parametern aus
 * model/audioMix.ts – dadurch klingt der Export wie die Vorschau.
 *
 *   Quelle → Clip-Gain (pro Clip/Segment, inkl. Fades + Equal-Power-Crossfade aus evaluateFrame)
 *          → [Kanalzug] input → EQ low (lowshelf 120 Hz) → EQ mid (peaking 1 kHz) → EQ high (highshelf 8 kHz)
 *                      → StereoPanner → Automation → Spur-Gain (Mute/Solo eingerechnet) → (Meter-Abgriff)
 *          → [Master-Bus] Master-Gain → Limiter (DynamicsCompressor) → Ausgang
 *
 * Der Kanalzug-Eingang erzwingt 2 Kanäle (Mono wird dupliziert), damit der Panner live (MediaElement) und offline
 * (AudioBuffer) für Mono- und Stereo-Quellen dasselbe tut.
 */
import { type ChannelMix, normalizeEq } from '../model/audioMix';

export const EQ_BANDS = {
  low: { type: 'lowshelf' as const, frequency: 120, q: 0.707 },
  mid: { type: 'peaking' as const, frequency: 1000, q: 0.9 },
  high: { type: 'highshelf' as const, frequency: 8000, q: 0.707 },
};

/** Limiter: fängt Summenspitzen knapp unter 0 dBFS ab */
export const LIMITER = { threshold: -1, knee: 0, ratio: 20, attack: 0.001, release: 0.1 };

/** Zeitkonstante für klickfreie Parameteränderungen im Live-Betrieb (s) */
const SMOOTH_S = 0.015;

export interface MeterTap {
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  splitter: ChannelSplitterNode;
  dispose(): void;
}

/** Stereo-Pegelabgriff an einem Knoten (zwei Analyser, damit Pan sichtbar bleibt). Kein Einfluss auf das Signal. */
export function createMeterTap(ctx: BaseAudioContext, source: AudioNode): MeterTap {
  const splitter = ctx.createChannelSplitter(2);
  const analyserL = ctx.createAnalyser();
  const analyserR = ctx.createAnalyser();
  for (const a of [analyserL, analyserR]) {
    a.fftSize = 1024; // ≈ 21 ms @ 48 kHz: deckt bei 60 Hz Abfrage lückenlos ab
    a.smoothingTimeConstant = 0; // wir lesen Rohdaten (Zeitbereich), Ballistik macht die UI
  }
  source.connect(splitter);
  splitter.connect(analyserL, 0);
  splitter.connect(analyserR, 1);
  return {
    splitter,
    analyserL,
    analyserR,
    dispose() {
      try {
        source.disconnect(splitter);
        splitter.disconnect();
      } catch {
        /* schon getrennt */
      }
    },
  };
}

function stereoInput(g: GainNode) {
  g.channelCount = 2;
  g.channelCountMode = 'explicit';
  g.channelInterpretation = 'speakers';
}

export interface TrackChannel {
  /** Hier hängen die Clip-Gain-Knoten der Spur an */
  input: GainNode;
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  panner: StereoPannerNode;
  /** Pegelautomation (engine/gainAutomation.ts); ohne Keyframes unverändert 1 */
  auto: GainNode;
  /** Spur-Gain inkl. Mute/Solo (Ausgang des Kanalzugs) */
  out: GainNode;
  meter: MeterTap | null;
  dispose(): void;
}

export function createTrackChannel(ctx: BaseAudioContext, destination: AudioNode, opts: { meter?: boolean } = {}): TrackChannel {
  const input = ctx.createGain();
  stereoInput(input);
  const mk = (b: (typeof EQ_BANDS)[keyof typeof EQ_BANDS]) => {
    const f = ctx.createBiquadFilter();
    f.type = b.type;
    f.frequency.value = b.frequency;
    f.Q.value = b.q;
    f.gain.value = 0;
    return f;
  };
  const low = mk(EQ_BANDS.low);
  const mid = mk(EQ_BANDS.mid);
  const high = mk(EQ_BANDS.high);
  const panner = ctx.createStereoPanner();
  const auto = ctx.createGain();
  const out = ctx.createGain();
  input.connect(low).connect(mid).connect(high).connect(panner).connect(auto).connect(out).connect(destination);
  const meter = opts.meter ? createMeterTap(ctx, out) : null;
  return {
    input,
    low,
    mid,
    high,
    panner,
    auto,
    out,
    meter,
    dispose() {
      meter?.dispose();
      for (const n of [input, low, mid, high, panner, auto, out]) {
        try {
          n.disconnect();
        } catch {
          /* schon getrennt */
        }
      }
    },
  };
}

/**
 * Setzt die Kanalzug-Parameter. `smooth` = Live (kurze Glättung gegen Knacksen), sonst direkt (Offline).
 */
export function applyChannelMix(ch: TrackChannel, mix: ChannelMix, ctx: BaseAudioContext, smooth: boolean) {
  const eq = normalizeEq(mix.eq);
  const set = (p: AudioParam, v: number) => (smooth ? p.setTargetAtTime(v, ctx.currentTime, SMOOTH_S) : void (p.value = v));
  set(ch.low.gain, eq.lowGainDb);
  set(ch.mid.gain, eq.midGainDb);
  set(ch.high.gain, eq.highGainDb);
  set(ch.panner.pan, mix.pan);
  set(ch.out.gain, mix.gain);
}

export interface MasterBus {
  /** Eingang: Master-Fader (Gain) */
  input: GainNode;
  limiter: DynamicsCompressorNode;
  /** Ausgang nach dem Limiter */
  out: GainNode;
  /** Pegelabgriff VOR dem Limiter, damit echte Übersteuerung sichtbar bleibt */
  meter: MeterTap | null;
  dispose(): void;
}

export function createMasterBus(ctx: BaseAudioContext, destination: AudioNode, opts: { meter?: boolean } = {}): MasterBus {
  const input = ctx.createGain();
  stereoInput(input);
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = LIMITER.threshold;
  limiter.knee.value = LIMITER.knee;
  limiter.ratio.value = LIMITER.ratio;
  limiter.attack.value = LIMITER.attack;
  limiter.release.value = LIMITER.release;
  const out = ctx.createGain();
  out.gain.value = limiterMakeup();
  input.connect(limiter).connect(out).connect(destination);
  const meter = opts.meter ? createMeterTap(ctx, input) : null;
  return {
    input,
    limiter,
    out,
    meter,
    dispose() {
      meter?.dispose();
      for (const n of [input, limiter, out]) {
        try {
          n.disconnect();
        } catch {
          /* schon getrennt */
        }
      }
    },
  };
}

/**
 * Der DynamicsCompressorNode der Web-Audio-Spezifikation hebt den Pegel automatisch an («makeup gain»).
 * Hier gegengerechnet, damit Signale unterhalb der Schwelle unverändert (0 dB) durchlaufen.
 */
export function limiterMakeup(): number {
  // Spec: makeup = (1 / Verstärkung bei Vollaussteuerung)^0.6
  const outDb = LIMITER.threshold + (0 - LIMITER.threshold) / LIMITER.ratio;
  const fullRangeGain = 10 ** (outDb / 20);
  return 1 / (1 / fullRangeGain) ** 0.6;
}
