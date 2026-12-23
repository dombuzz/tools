/**
 * Effekte eines Aux-Busses als Audiograph; Werte und Impulsantwort stehen in model/busFx.ts. Wiedergabe und Export bauen denselben:
 *
 *   Bus-Gain → EQ → ┬→ Original ─────────────┬→ ┬→ Original ────────────────────┬→ Ausgang
 *                   └→ [Echo-Weg] → Anteil ──┘  └→ [Hall-Weg] → Anteil ─────────┘
 *
 * - Das Echo ist eine Kette von Verzögerungen ohne Rückführung: Eine Schleife wäre in Chrome je Umlauf um einen Rechenblock länger, und
 *   der dauert bei Wiedergabe und Export nicht gleich lang.
 * - Der Hall ist eine Faltung. Beides verzögert das Original nicht, der Bus bleibt mit den Spuren deckungsgleich.
 * - Ein Weg wird nie verändert. Ändert sich etwas daran, übernimmt ein neuer, und der alte klingt aus: kein Knacken, keine Tonsprünge.
 */
import { ECHO_LEVEL, ECHO_SPREAD, REVERB_LOW_CUT, echoRepeats, mixGains, reverbImpulse } from '../model/busFx';
import type { BusFx } from '../model/types';
import { createEq, disconnectAll, gainNode, nextBlock, setEq, setParam, stereo, type EqNodes } from './audioNodes';

/** Zeitkonstante beim Wechsel von einem Weg zum nächsten (s) */
const FADE_S = 0.005;
/** So lange dauert es, bis ein ausgeblendeter Weg sicher still ist (ms) */
const SILENT_MS = 200;
/** Beim Ziehen eines Reglers entsteht höchstens so oft ein neuer Weg (ms): Einen Hall aufzusetzen kostet einige Hundertstelsekunden */
const REBUILD_MS = 150;
/** So viele alte Wege dürfen gleichzeitig ausklingen */
const MAX_RINGING = 2;

interface Wiring {
  out: AudioNode;
  nodes: AudioNode[];
  /** so lange klingt der Effekt nach (s) */
  tail: number;
}
/** Welcher Weg gebraucht wird; gleicher `key` = gleicher Klang */
interface Wanted {
  key: string;
  wire: (gate: GainNode) => Wiring;
}
/** Ein Effekt zwischen Eingang (`gate`) und Pegel (`level`) */
interface Path extends Wiring {
  key: string;
  gate: GainNode;
  level: GainNode;
  /** wird gerade ausgeblendet */
  closing: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/** Original und Effekt nebeneinander */
class Stage {
  readonly input: GainNode;
  readonly output: GainNode;
  private dry: GainNode;
  private wet: GainNode;
  private want: Wanted | null = null;
  private path: Path | null = null;
  /** alte Wege, die noch ausklingen, der älteste zuerst */
  private ringing = new Set<Path>();
  private builtAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private ctx: BaseAudioContext, private live: boolean) {
    this.input = stereo(gainNode(ctx, 1));
    this.output = gainNode(ctx, 1);
    this.dry = gainNode(ctx, 1);
    this.wet = gainNode(ctx, 0);
    this.input.connect(this.dry).connect(this.output);
    this.wet.connect(this.output);
  }

  set(mix: number, key: string, wire: Wanted['wire'], smooth: boolean, at?: number) {
    const g = mixGains(mix);
    setParam(this.ctx, this.dry.gain, g.dry, smooth, at);
    setParam(this.ctx, this.wet.gain, g.wet, smooth, at);
    this.want = mix > 0 ? { key, wire } : null;
    this.settle(smooth);
  }

  /** Den Weg aufbauen, den die Regler verlangen; ungeglättet (andere Sequenz) sofort und ohne Ausklingen */
  private settle(smooth: boolean) {
    clearTimeout(this.timer);
    if (this.path?.key === this.want?.key) return;
    const wait = smooth && this.path && this.want ? this.builtAt + REBUILD_MS - performance.now() : 0;
    if (wait > 0) this.timer = setTimeout(() => this.settle(true), wait);
    else this.swap(smooth);
  }
  /** Der neue Weg übernimmt den Eingang, der alte klingt aus (`ring`) oder verstummt mit allen früheren */
  private swap(ring: boolean) {
    const { ctx, want, ringing } = this;
    const old = this.path;
    this.path = want && this.build(want);
    this.builtAt = performance.now();
    const at = nextBlock(ctx); // erst jetzt: Das Aufbauen kann länger dauern als der Vorlauf
    // Beide folgen derselben Kurve: Was der neue noch nicht bekommt, bekommt der alte
    const fade = (g: GainNode, to: number) => setParam(ctx, g.gain, to, true, at, FADE_S);
    if (this.path && this.live) fade(this.path.gate, 1);
    if (old) {
      fade(old.gate, 0);
      old.timer = setTimeout(() => this.drop(old), old.tail * 1000 + SILENT_MS);
      ringing.add(old);
    }
    for (const p of [...ringing].slice(0, ring ? -MAX_RINGING : undefined)) if (!p.closing) {
      p.closing = true;
      fade(p.level, 0);
      clearTimeout(p.timer);
      p.timer = setTimeout(() => this.drop(p), SILENT_MS);
    }
  }
  private build({ key, wire }: Wanted): Path {
    const gate = stereo(gainNode(this.ctx, this.live ? 0 : 1));
    const level = gainNode(this.ctx, 1);
    const w = wire(gate);
    this.input.connect(gate);
    w.out.connect(level).connect(this.wet);
    return { ...w, key, gate, level, closing: false };
  }
  private drop(p: Path) {
    this.ringing.delete(p);
    disconnectAll([p.gate, p.level, ...p.nodes]);
  }

  /** Was noch nachklingt, verstummt; der Effekt beginnt leer */
  flush() {
    if (this.path || this.ringing.size) this.swap(false);
  }
}

/** Wiederholungen im Abstand `time`, abwechselnd links und rechts, jede um `feedback` leiser */
function echo(ctx: BaseAudioContext, gate: GainNode, time: number, feedback: number): Wiring {
  const step = Math.round(time * ctx.sampleRate) / ctx.sampleRate; // auf ganze Samples, sonst würde jede Wiederholung dumpfer
  const repeats = echoRepeats(feedback);
  const out = gainNode(ctx, ECHO_LEVEL);
  const sides = [-ECHO_SPREAD, ECHO_SPREAD].map((pan) => {
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    p.connect(out);
    return p;
  });
  const nodes: AudioNode[] = [out, ...sides];
  let from: AudioNode = gate;
  for (let i = 0; i < repeats; i++) {
    if (i) {
      const less = gainNode(ctx, feedback);
      from.connect(less);
      nodes.push((from = less));
    }
    const d = stereo(ctx.createDelay(step + 0.001));
    d.delayTime.value = step;
    from.connect(d);
    d.connect(sides[i % 2]);
    nodes.push((from = d));
  }
  return { out, nodes, tail: step * repeats };
}

/** Zuletzt gebrauchte Impulsantworten; ein AudioBuffer gilt für jeden Kontext mit derselben Rate */
const impulses = new Map<string, AudioBuffer>();
function impulse(ctx: BaseAudioContext, time: number, tone: number): AudioBuffer {
  const key = `${ctx.sampleRate}|${time}|${tone}`;
  let buf = impulses.get(key);
  if (!buf) {
    const [l, r] = reverbImpulse(ctx.sampleRate, time, tone);
    buf = ctx.createBuffer(2, l.length, ctx.sampleRate);
    buf.copyToChannel(l, 0);
    buf.copyToChannel(r, 1);
    if (impulses.size >= 4) impulses.delete(impulses.keys().next().value!);
  } else impulses.delete(key); // wieder zuhinterst einreihen
  impulses.set(key, buf);
  return buf;
}
function reverb(ctx: BaseAudioContext, gate: GainNode, time: number, tone: number): Wiring {
  const conv = stereo(ctx.createConvolver());
  conv.normalize = false; // die Impulsantwort ist schon auf gleiche Lautheit gebracht
  conv.buffer = impulse(ctx, time, tone);
  const cut = ctx.createBiquadFilter();
  cut.type = 'highpass';
  cut.frequency.value = REVERB_LOW_CUT;
  cut.Q.value = -3.01; // in dB: flach, ohne Überhöhung
  gate.connect(conv).connect(cut);
  return { out: cut, nodes: [conv, cut], tail: conv.buffer.duration };
}

export class BusFxChain {
  private eq: EqNodes;
  private echo: Stage;
  private reverb: Stage;

  constructor(private ctx: BaseAudioContext, live: boolean) {
    this.eq = createEq(ctx);
    this.echo = new Stage(ctx, live);
    this.reverb = new Stage(ctx, live);
    this.eq.high.connect(this.echo.input);
    this.echo.output.connect(this.reverb.input);
  }
  get input(): AudioNode {
    return this.eq.low;
  }
  get output(): AudioNode {
    return this.reverb.output;
  }

  /** Werte übernehmen, frühestens ab `at` */
  apply(fx: BusFx, smooth: boolean, at?: number) {
    const { ctx } = this;
    setEq(ctx, this.eq, fx, smooth, at);
    const { echoTime, echoFeedback, reverbTime, reverbTone } = fx;
    this.echo.set(fx.echoMix, `${echoTime}|${echoFeedback}`, (gate) => echo(ctx, gate, echoTime, echoFeedback), smooth, at);
    this.reverb.set(fx.reverbMix, `${reverbTime}|${reverbTone}`, (gate) => reverb(ctx, gate, reverbTime, reverbTone), smooth, at);
  }
  /** Nachklang abschneiden, z. B. wenn die Wiedergabe hält und an anderer Stelle weitergeht */
  flush() {
    this.echo.flush();
    this.reverb.flush();
  }
}
