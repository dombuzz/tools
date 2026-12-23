/**
 * Gemeinsame DSP-Kette für Live-Wiedergabe (AudioContext) UND Offline-Export (OfflineAudioContext).
 * Beide bauen ihren Graphen ausschliesslich mit `MixGraph` und denselben Parametern aus
 * model/audioMix.ts – dadurch klingt der Export wie die Vorschau.
 *
 *   Quelle → Clip-Gain (pro Clip/Segment, inkl. Fades + Equal-Power-Crossfade aus evaluateFrame)
 *          → [Kanalzug] input → EQ low (lowshelf 120 Hz) → EQ mid (peaking 1 kHz) → EQ high (highshelf 8 kHz)
 *                      → StereoPanner → Automation ┬→ Kompressor ┬→ Makeup → Spur-Gain (Mute/Solo eingerechnet) → (Meter-Abgriff)
 *                                                  └→ Verzögerung ┘                   ├→ [Master-Bus]
 *                                                                                     └→ Send A/B → [Aux-Bus] Bus-Gain (Mute eingerechnet)
 *                                                                                                     → EQ → Echo → Hall (busFx.ts) → [Master-Bus]
 *          → [Master-Bus] Master-Gain → Limiter (DynamicsCompressor) → Ausgang
 *
 * Der Kanalzug-Eingang erzwingt 2 Kanäle (Mono wird dupliziert), damit der Panner live (MediaElement) und offline
 * (AudioBuffer) für Mono- und Stereo-Quellen dasselbe tut.
 *
 * Ein DynamicsCompressorNode verzögert um 6 ms. Spuren ohne Kompressor laufen deshalb über eine gleich lange Verzögerung: Alle Wege
 * zum Master sind gleich lang, nichts löscht sich gegenseitig aus, und der Kompressor lässt sich während der Wiedergabe zuschalten.
 * Die Bus-Effekte verzögern das Original nicht. Ein Bus ohne Effekte geht direkt auf den Master, sein Signal bleibt Bit für Bit gleich.
 */
import { BUS_IDS, type ChannelMix, busAudible, busOf, channelMixOf, effectiveBusGain, hasAudio, masterGainOf } from '../model/audioMix';
import { DEFAULT_BUS_FX, isBusFxActive } from '../model/busFx';
import { COMP_KNEE_DB, autoMakeup, isCompressing } from '../model/compressor';
import type { BusId, Project, TrackCompressor } from '../model/types';
import { createEq, disconnectAll, gainNode, nextBlock, setEq, setParam, stereo, type EqNodes } from './audioNodes';
import { BusFxChain } from './busFx';

/** Limiter: fängt Summenspitzen knapp unter 0 dBFS ab */
export const LIMITER = { threshold: -1, knee: 0, ratio: 20, attack: 0.001, release: 0.1 };

/** Vorlauf eines DynamicsCompressorNode in ganzen Samples; in allen Browsern fest 6 ms */
const lookaheadFrames = (rate: number) => Math.trunc(0.006 * rate);
/** Verzögerung der ganzen Kette in Samples: Kompressor-Platz der Spur und Limiter */
export const chainLatencyFrames = (rate: number) => 2 * lookaheadFrames(rate);
/** So lange nach dem Anlegen ist ein DynamicsCompressorNode sicher eingeschwungen (s) */
const SETTLE_S = 0.25;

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

interface CompNodes {
  node: DynamicsCompressorNode;
  /** nimmt die Anhebung zurück, die der Browser von sich aus zugibt */
  undo: GainNode;
  /** 1 = der Weg über den Kompressor ist zu hören */
  wet: GainNode;
  /** ab dieser Zeit (AudioContext) ist er eingeschwungen */
  readyAt: number;
}

export interface TrackChannel {
  /** Hier hängen die Clip-Gain-Knoten der Spur an */
  input: GainNode;
  eq: EqNodes;
  panner: StereoPannerNode;
  /** Pegelautomation (engine/gainAutomation.ts); ohne Keyframes unverändert 1 */
  auto: GainNode;
  /** Kompressor; entsteht erst, wenn er zum ersten Mal eingreifen soll */
  comp: CompNodes | null;
  /** Greift er gerade ein? Sonst läuft das Signal über `dry` */
  compOn: boolean;
  /** Weg am Kompressor vorbei, gleich verzögert */
  dry: GainNode;
  makeup: GainNode;
  /** Spur-Gain inkl. Mute/Solo (Ausgang des Kanalzugs) */
  out: GainNode;
  /** Abgriffe nach `out`; entstehen mit dem ersten Pegel über 0 */
  sends: Partial<Record<BusId, GainNode>>;
  buses: Record<BusId, AudioNode>;
  meter: MeterTap | null;
  dispose(): void;
}

function createTrackChannel(ctx: BaseAudioContext, destination: AudioNode, buses: Record<BusId, AudioNode>, meter: boolean): TrackChannel {
  const input = stereo(ctx.createGain());
  const eq = createEq(ctx);
  const panner = ctx.createStereoPanner();
  const auto = ctx.createGain();
  const delay = stereo(ctx.createDelay(0.05)); // sonst wird er am Clip-Ende mono und verliert die letzten 6 ms
  delay.delayTime.value = lookaheadFrames(ctx.sampleRate) / ctx.sampleRate;
  const dry = ctx.createGain();
  const makeup = ctx.createGain();
  const out = ctx.createGain();
  input.connect(eq.low);
  eq.high.connect(panner).connect(auto).connect(delay).connect(dry).connect(makeup).connect(out).connect(destination);
  const ch: TrackChannel = {
    input, eq, panner, auto, comp: null, compOn: false, dry, makeup, out, sends: {}, buses,
    meter: meter ? createMeterTap(ctx, out) : null,
    dispose() {
      ch.meter?.dispose();
      disconnectAll([input, eq.low, eq.mid, eq.high, panner, auto, delay, ch.comp?.node, ch.comp?.undo, ch.comp?.wet, dry, makeup, out, ...Object.values(ch.sends)]);
    },
  };
  return ch;
}

/**
 * Kompressor anlegen. Der Knoten beginnt mit zugezogener Verstärkung und öffnet erst mit seiner Rückstellzeit, bei 1 s also über eine
 * Sekunde lang. Darum läuft er mit träger Ansprech- und kurzer Rückstellzeit an und bekommt die gewünschten Zeiten erst danach.
 * Ohne Signal rechnet der Browser ihn live gar nicht; ein unhörbarer Gleichanteil (−240 dB) hält ihn so lange wach.
 */
function addCompressor(ctx: BaseAudioContext, ch: TrackChannel, c: TrackCompressor, live: boolean): CompNodes {
  const node = ctx.createDynamicsCompressor();
  const undo = ctx.createGain();
  const wet = ctx.createGain();
  const now = ctx.currentTime;
  node.knee.value = COMP_KNEE_DB;
  node.threshold.value = c.threshold;
  node.ratio.value = c.ratio;
  undo.gain.value = 1 / autoMakeup(c.threshold, c.ratio);
  wet.gain.value = 0;
  node.attack.setValueAtTime(1, now);
  node.release.setValueAtTime(0.01, now);
  node.attack.setValueAtTime(c.attack, now + SETTLE_S);
  node.release.setValueAtTime(c.release, now + SETTLE_S);
  if (live) {
    const awake = ctx.createConstantSource();
    awake.offset.value = 1e-12;
    awake.connect(node);
    awake.start(now);
    awake.stop(now + SETTLE_S * 2);
  }
  ch.auto.connect(node).connect(undo).connect(wet).connect(ch.makeup);
  return { node, undo, wet, readyAt: live ? now + SETTLE_S : 0 }; // bis dahin läuft das Signal live über `dry`
}

/**
 * Setzt die Kanalzug-Parameter. `smooth` = kurze Glättung gegen Knacksen (Wiedergabe), sonst direkt.
 */
function applyChannelMix(ch: TrackChannel, mix: ChannelMix, ctx: BaseAudioContext, smooth: boolean, live: boolean) {
  const set = (p: AudioParam, v: number, at?: number) => setParam(ctx, p, v, smooth, at);
  setEq(ctx, ch.eq, mix.eq, smooth);
  set(ch.panner.pan, mix.pan);
  set(ch.out.gain, mix.gain);

  const c = mix.compressor;
  ch.compOn = isCompressing(c);
  if (c && ch.compOn && !ch.comp) ch.comp = addCompressor(ctx, ch, c, live);
  else if (ch.comp) {
    // Schwelle und Verhältnis springen im selben Rechenblock wie der Ausgleich der Anhebung, sonst hüpft der Pegel. Ruht der
    // Kompressor, steht er neutral und lässt sich jederzeit bruchlos wieder zuschalten.
    const { node, undo, readyAt } = ch.comp;
    const at = smooth ? nextBlock(ctx) : ctx.currentTime;
    const threshold = c && ch.compOn ? c.threshold : 0;
    const ratio = c?.ratio ?? node.ratio.value;
    node.threshold.setValueAtTime(threshold, at);
    node.ratio.setValueAtTime(ratio, at);
    undo.gain.setValueAtTime(1 / autoMakeup(threshold, ratio), at);
    if (c) {
      set(node.attack, c.attack, Math.max(at, readyAt));
      set(node.release, c.release, Math.max(at, readyAt));
    }
  }
  if (ch.comp) {
    const at = ch.compOn ? Math.max(ctx.currentTime, ch.comp.readyAt) : undefined;
    set(ch.comp.wet.gain, ch.compOn ? 1 : 0, at);
    set(ch.dry.gain, ch.compOn ? 0 : 1, at);
  }
  set(ch.makeup.gain, 10 ** ((c?.makeup ?? 0) / 20));

  for (const id of BUS_IDS) {
    const g = mix.sends?.[id] ?? 0;
    let s = ch.sends[id];
    if (!s) {
      if (!g) continue;
      s = ch.sends[id] = ctx.createGain();
      s.gain.value = 0;
      ch.out.connect(s).connect(ch.buses[id]);
    }
    set(s.gain, g);
  }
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
  const input = stereo(ctx.createGain());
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
      disconnectAll([input, limiter, out]);
    },
  };
}

export interface AuxBusNodes {
  /** Summe der Sends und zugleich Bus-Gain inkl. Mute */
  gain: GainNode;
  /** Weg ohne Effekte; schliesst, sobald es welche gibt */
  direct: GainNode;
  /** Effekte; entstehen erst, wenn sie zum ersten Mal zu hören sein sollen */
  fx: BusFxChain | null;
  /** Ausgang auf den Master */
  out: GainNode;
  meter: MeterTap | null;
}
function createAuxBus(ctx: BaseAudioContext, destination: AudioNode, meter: boolean): AuxBusNodes {
  const gain = stereo(ctx.createGain());
  const direct = ctx.createGain();
  const out = ctx.createGain();
  gain.connect(direct).connect(out).connect(destination);
  return { gain, direct, fx: null, out, meter: meter ? createMeterTap(ctx, out) : null };
}
function applyBus(bus: AuxBusNodes, p: Project, id: BusId, ctx: BaseAudioContext, smooth: boolean, live: boolean) {
  setParam(ctx, bus.gain.gain, effectiveBusGain(p, id), smooth);
  const { fx } = busOf(p, id);
  if (bus.fx) return bus.fx.apply(fx ?? DEFAULT_BUS_FX, smooth);
  if (!fx || !isBusFxActive(fx) || !(live || busAudible(p, id))) return;
  bus.fx = new BusFxChain(ctx, live);
  // Neutral einschleifen und erst danach einstellen: Beide Wege führen dasselbe Signal und wechseln im selben Sample, das ist nicht zu hören
  const at = live ? nextBlock(ctx) : ctx.currentTime;
  const open = gainNode(ctx, live ? 0 : 1);
  bus.gain.connect(bus.fx.input);
  bus.fx.output.connect(open).connect(bus.out);
  if (live) {
    bus.direct.gain.setValueAtTime(0, at);
    open.gain.setValueAtTime(1, at);
  } else bus.direct.disconnect();
  bus.fx.apply(fx, smooth, at);
}

/**
 * Mischgraph eines Projekts: Kanalzüge, Aux-Busse und Master. `live` = Wiedergabe: Pegelabgriffe, und Kompressoren schwingen ein, bevor
 * sie zu hören sind. Der Export rechnet stattdessen Stille vorweg (export/audioRender.ts).
 */
export class MixGraph {
  readonly master: MasterBus;
  readonly buses: Record<BusId, AuxBusNodes>;
  private channels = new Map<string, TrackChannel>();
  private project: Project | null = null;
  /** Ab dieser Zeit (AudioContext) sind Limiter und Kompressoren eingeschwungen */
  readyAt: number;

  constructor(readonly ctx: BaseAudioContext, destination: AudioNode, private live = false) {
    this.master = createMasterBus(ctx, destination, { meter: live });
    this.buses = { A: createAuxBus(ctx, this.master.input, live), B: createAuxBus(ctx, this.master.input, live) };
    this.readyAt = ctx.currentTime + SETTLE_S;
  }

  /** Kanalzug einer Spur; beim ersten Mal angelegt und nach dem Projekt eingestellt */
  channel(trackId: string): TrackChannel {
    let ch = this.channels.get(trackId);
    if (!ch) {
      ch = createTrackChannel(this.ctx, this.master.input, { A: this.buses.A.gain, B: this.buses.B.gain }, this.live);
      this.channels.set(trackId, ch);
      this.apply(ch, trackId, false);
    }
    return ch;
  }
  private apply(ch: TrackChannel, trackId: string, smooth: boolean) {
    const t = this.project?.tracks.find((x) => x.id === trackId);
    if (!t) return;
    applyChannelMix(ch, channelMixOf(this.project!, t), this.ctx, smooth, this.live);
    if (ch.comp) this.readyAt = Math.max(this.readyAt, ch.comp.readyAt);
  }

  /** Alle Werte aus dem Projekt übernehmen; Kanalzüge gelöschter Spuren verschwinden. Live entstehen auch die noch fehlenden. */
  sync(p: Project, smooth: boolean) {
    this.project = p;
    const ids = new Set(p.tracks.filter(hasAudio).map((t) => t.id));
    for (const [id, ch] of [...this.channels]) {
      if (ids.has(id)) this.apply(ch, id, smooth);
      else {
        ch.dispose();
        this.channels.delete(id);
      }
    }
    if (this.live) for (const id of ids) this.channel(id);
    setParam(this.ctx, this.master.input.gain, masterGainOf(p), smooth);
    for (const id of BUS_IDS) applyBus(this.buses[id], p, id, this.ctx, smooth, this.live);
  }
  /** Echo und Hall verstummen lassen */
  flushFx() {
    for (const id of BUS_IDS) this.buses[id].fx?.flush();
  }

  /** Pegelabgriff: Spur-ID, 'bus:A', 'bus:B' oder 'master' */
  meterTap(id: string): MeterTap | null {
    if (id === 'master') return this.master.meter;
    for (const b of BUS_IDS) if (id === `bus:${b}`) return this.buses[b].meter;
    return this.channels.get(id)?.meter ?? null;
  }
  /** Pegelminderung des Spur-Kompressors in dB (≤ 0); null, wenn er nicht eingreift */
  reduction(trackId: string): number | null {
    const ch = this.channels.get(trackId);
    if (!ch?.comp || !ch.compOn) return null;
    const r = ch.comp.node.reduction as number | { value: number }; // ältere Safari: AudioParam
    return typeof r === 'number' ? r : r.value;
  }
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
