/**
 * Ton der Timeline während der Wiedergabe: Clips werden stückweise dekodiert und samplegenau im AudioContext eingeplant.
 *
 *  - Zeitachse: `timeOf(frame)` ordnet jedem Timeline-Frame eine Zeit der Audiouhr zu; dieselbe Uhr treibt das Bild. Bild
 *    und Ton können deshalb nicht auseinanderlaufen, und an Schnitten entstehen keine Lücken.
 *  - Ein Vorlauf (AHEAD) wird mit derselben `evaluateFrame()`-Auswertung wie im Export abgesucht: Pegel, Fades und
 *    Überblendungen laufen als Automation, je Frame-Mitte ein Punkt.
 *  - Die Pegelautomation der Spuren läuft mit demselben Vorlauf auf dem Automations-Knoten ihres Kanalzugs (gainAutomation.ts).
 *  - Ändert sich das Projekt während der Wiedergabe, wird der Vorlauf neu abgesucht; Stimmen, deren Lage gleich bleibt,
 *    spielen ohne Unterbruch weiter.
 * Nicht dekodierbare Medien meldet `handles()` mit false – sie laufen weiter über Medienelemente (playback.ts).
 * Eine verschachtelte Sequenz und ein Clip mit gehaltener Tonhöhe sind Quellen wie ein Medium: Ihr Ton kommt fertig gerechnet aus nestedMix.ts
 * und pitchHold.ts, im Export ebenso.
 */
import { effectiveTrackGain, hasAudio, isAutomated, trackGainAt } from '../model/audioMix';
import { heldSource, sequenceOfMix } from '../model/clipKinds';
import type { Project, Track } from '../model/types';
import { audioGraph } from './audio';
import { audioReaderState, readRange, reverseStream } from './audioSources';
import { makeEvaluator, type AudioSource } from './evaluate';
import { gainAtStart, gainReader, scheduleGain } from './gainAutomation';
import { sourceReader, sourceVersion } from './nestedMix';
import { StreamResampler } from './resample';

/** So weit im Voraus wird eingeplant (s) */
const AHEAD = 1.2;
/** Erster Block kurz (schneller Einsatz), danach grössere */
const FIRST_BLOCK = 2048;
const BLOCK = 12000;
/** Länge eines Scrub-Schnipsels (s) */
const SCRUB_S = 0.09;

interface Voice {
  a: AudioSource;
  /** Fassung der Quelle, die sie spielt (`sourceVersion`) */
  version: string;
  startFrame: number;
  gain: GainNode;
  nodes: Set<AudioBufferSourceNode>;
  /** erster Frame, an dem der Clip nicht mehr zu hören ist */
  endFrame: number | null;
  lastFrame: number;
  lastGain: number;
  /** Frame, für den der letzte Automationspunkt gesetzt wurde */
  pointFrame: number;
  dead: boolean;
}

/** Vorgeladener Einstieg eines Clips am Playhead: Strom samt den ersten Puffern */
interface Cue {
  src: AsyncGenerator<Float32Array[], void, unknown>;
  parts: Float32Array[][];
  ready: boolean;
  done: boolean;
}
/** So viel wird am Playhead vorgeladen (s) */
const CUE_S = 0.25;
/** So weit wird am stehenden Playhead Ton vorausgerechnet, der nicht fertig in einer Datei liegt (s) */
const PREPARE_S = 12;
const cueKey = (version: string, a: AudioSource, at: number) => `${version}|${at.toFixed(3)}|${a.reverse ? 1 : 0}`;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class AudioPlayer {
  private voices = new Map<string, Voice>();
  private run = 0;
  private active = false;
  /** In den Bus-Effekten kann noch etwas nachklingen */
  private ringing = false;
  private p: Project | null = null;
  private evalAt: ReturnType<typeof makeEvaluator> | null = null;
  private f0 = 0;
  private t0 = 0;
  private rate = 1;
  private scanned = 0;
  private live = new Set<string>();
  private scrubRun = 0;
  private scrubAt = 0;
  private cues = new Map<string, Cue>();

  /** Spielt diese Quelle über den AudioContext? undefined = wird noch geprüft (gilt vorläufig als ja) */
  handles(assetId: string): boolean {
    const { source } = heldSource(assetId) ?? { source: assetId };
    return sequenceOfMix(source) !== null || audioReaderState(source) !== null;
  }

  /** Zeit der Audiouhr, zu der ein Frame hörbar wird */
  timeOf(frame: number): number {
    return this.t0 + (frame - this.f0) / ((this.p?.fps ?? 25) * this.rate);
  }

  /**
   * Ersten Ton an diesen Frames vorladen, damit die Wiedergabe ohne Verzögerung und ohne verschluckten Anfang einsetzt.
   * Gibt null zurück, wenn schon alles bereitliegt, sonst ein Promise.
   */
  cue(p: Project, frames: readonly number[]): Promise<void> | null {
    const want = new Map<string, AudioSource>();
    const evalAt = makeEvaluator(p, 'sound');
    for (const f of frames) for (const a of evalAt(f).audio) {
      const t = p.tracks.find((x) => x.id === a.trackId);
      if (t && a.gain > 1e-4 && effectiveTrackGain(p, t) > 1e-4 && this.handles(a.assetId)) want.set(cueKey(sourceVersion(p, a.assetId), a, a.srcSeconds), a);
    }
    for (const [k, c] of this.cues) if (!want.has(k)) {
      this.cues.delete(k);
      c.done = true;
      void c.src.return?.(undefined);
    }
    const jobs: Promise<void>[] = [];
    for (const [k, a] of want) {
      if (this.cues.get(k)?.ready) continue;
      jobs.push(this.load(p, k, a));
    }
    return jobs.length ? Promise.all(jobs).then(() => {}) : null;
  }
  private async load(p: Project, key: string, a: AudioSource): Promise<void> {
    const reader = await sourceReader(p, a.assetId);
    if (!reader || this.cues.has(key)) return;
    const c: Cue = { src: a.reverse ? reverseStream(reader, a.srcSeconds) : reader.stream(a.srcSeconds), parts: [], ready: false, done: false };
    this.cues.set(key, c);
    const prepare = (s?: number) => reader.prepare?.(a.srcSeconds, a.reverse ? -a.rate : a.rate, s, () => c.done); // `done`: der Playhead ist schon woanders
    await prepare();
    for (let n = 0; n < CUE_S * reader.sampleRate * a.rate && !c.done; ) {
      const r = await c.src.next();
      if (r.done) break;
      c.parts.push(r.value);
      n += r.value[0].length;
    }
    c.ready = true;
    if (!c.done) void prepare(PREPARE_S)?.catch(() => {});
  }
  private takeCue(v: Voice, at: number): Cue | null {
    const k = cueKey(v.version, v.a, at);
    const c = this.cues.get(k);
    if (!c?.ready) return null;
    this.cues.delete(k);
    return c;
  }

  /** Ab `frame` spielen; `at` = Zeit der Audiouhr, zu der dieser Frame hörbar wird */
  start(p: Project, frame: number, rate: number, at: number): void {
    this.stop(true);
    this.active = this.ringing = true;
    this.f0 = frame;
    this.rate = rate;
    // auf das Sampleraster legen, damit aufeinander folgende Puffer exakt anschliessen
    this.t0 = Math.ceil(at * audioGraph.ctx.sampleRate) / audioGraph.ctx.sampleRate;
    this.setProject(p);
    this.scanned = this.planned = frame;
    for (const t of p.tracks) if (hasAudio(t)) {
      const g = this.autoOf(t);
      g.cancelScheduledValues(0);
      g.setValueAtTime(isAutomated(t) ? gainAtStart(gainReader(t), frame) : 1, this.t0);
    }
    this.tick(frame);
  }
  /** Anhalten; `keepTail` = Echo und Hall der Busse dürfen ausklingen (Rücksprung einer Schleife) */
  stop(keepTail = false): void {
    if (this.active) for (const t of this.p!.tracks) if (isAutomated(t)) this.autoOf(t).cancelScheduledValues(0);
    this.active = false;
    this.run++;
    for (const v of this.voices.values()) this.kill(v);
    this.voices.clear();
    if (this.ringing && !keepTail) {
      audioGraph.flushFx(); // erst wenn nichts mehr nachkommt
      this.ringing = false;
    }
  }

  /* ------------------------------------------------- Pegelautomation */

  /** bis zu diesem Frame (exklusiv) ist die Automation eingeplant */
  private planned = 0;
  /** Spuren, deren Regler gerade von Hand geführt wird: ihre Automation ruht so lange */
  private held = new Set<string>();
  private autoOf = (t: Track) => audioGraph.channelFor(t.id).auto.gain;

  private planAutomation(to: number) {
    for (const t of this.p!.tracks) if (isAutomated(t) && !this.held.has(t.id)) scheduleGain(this.autoOf(t), gainReader(t), this.planned, to, (f) => this.timeOf(f));
    this.planned = Math.max(this.planned, to);
  }
  /** Automation einer Spur ab `from` neu einplanen; der Übergang vom jetzigen Pegel dauert höchstens anderthalb Frames */
  private replan(t: Track, from: number) {
    if (this.held.has(t.id)) return;
    const g = this.autoOf(t);
    const now = audioGraph.ctx.currentTime;
    const cur = g.value;
    g.cancelScheduledValues(now);
    g.setValueAtTime(cur, now);
    if (!isAutomated(t)) return void g.linearRampToValueAtTime(1, now + 0.03);
    const read = gainReader(t);
    g.linearRampToValueAtTime(read(from), Math.max(now + 0.005, this.timeOf(from + 0.5)));
    scheduleGain(g, read, from + 1, this.planned, (f) => this.timeOf(f));
  }

  /** Regler während der Wiedergabe führen: der Pegel gilt sofort und bis `null` (danach wieder die Automation des Projekts) */
  hold(trackId: string, gain: number | null): void {
    const t = this.p?.tracks.find((x) => x.id === trackId);
    if (gain === null) {
      if (this.held.delete(trackId) && this.active && t) this.replan(t, this.frameNow() + 1);
      return;
    }
    if (!this.active || !t) return;
    this.held.add(trackId);
    const g = this.autoOf(t);
    const now = audioGraph.ctx.currentTime;
    const cur = g.value;
    g.cancelScheduledValues(now);
    g.setValueAtTime(cur, now);
    g.setTargetAtTime(gain, now, 0.015);
  }
  private frameNow = () => Math.floor(this.f0 + (audioGraph.ctx.currentTime - this.t0) * this.p!.fps * this.rate);

  private setProject(p: Project) {
    this.p = p;
    this.evalAt = makeEvaluator(p, 'sound');
    this.live = new Set(p.tracks.filter((t) => effectiveTrackGain(p, t) > 1e-4).map((t) => t.id));
  }

  /** Projekt während der Wiedergabe geändert: ab dem nächsten Frame neu absuchen */
  update(p: Project, frame: number): void {
    if (!this.active || p === this.p) return;
    const old = this.p!;
    if (old.fps !== p.fps) return this.start(p, frame, this.rate, audioGraph.ctx.currentTime + 0.05);
    this.setProject(p);
    const from = Math.floor(frame) + 1;
    const now = audioGraph.ctx.currentTime;
    for (const v of this.voices.values()) {
      const g = v.gain.gain;
      const cur = g.value;
      g.cancelScheduledValues(now);
      g.setValueAtTime(cur, now);
      if (v.endFrame !== null) for (const n of v.nodes) n.stop(now + 3600);
      v.endFrame = null;
      v.lastFrame = Math.min(v.lastFrame, from - 1);
      v.pointFrame = from - 1;
      v.lastGain = cur;
    }
    this.scanned = Math.min(this.scanned, from);
    for (const t of p.tracks) if (hasAudio(t) && old.tracks.find((x) => x.id === t.id)?.gainKeyframes !== t.gainKeyframes) this.replan(t, from);
    this.tick(frame);
  }

  /** Jeden Bildschirm-Frame aufrufen: Vorlauf ergänzen */
  tick(frame: number): void {
    if (!this.active || !this.p) return;
    const until = frame + Math.ceil(AHEAD * this.p.fps * this.rate);
    for (; this.scanned <= until; this.scanned++) this.scan(this.scanned);
    if (until >= this.planned) this.planAutomation(until + 1);
    for (const [id, v] of this.voices) if (v.dead || (v.endFrame !== null && v.endFrame < frame - 2)) {
      this.kill(v);
      this.voices.delete(id);
    }
  }

  private scan(f: number) {
    const p = this.p!;
    const seen = new Set<string>();
    for (const a of this.evalAt!(f).audio) {
      if (!this.live.has(a.trackId) || !this.handles(a.assetId)) continue;
      seen.add(a.clipId);
      let v = this.voices.get(a.clipId);
      if (v && !this.matches(v, a, f, p.fps)) {
        this.end(v, f);
        this.voices.set(`${a.clipId}|${f}|${this.run}`, v); // klingt bis zu seinem Ende weiter
        this.voices.delete(a.clipId);
        v = undefined;
      }
      if (!v) {
        if (a.gain <= 1e-4) continue;
        v = this.open(a, f);
      }
      this.automate(v, f, a.gain);
      v.lastFrame = f;
    }
    for (const [id, v] of this.voices) if (!seen.has(id) && v.endFrame === null) this.end(v, f);
  }

  /** Läuft die Stimme für diesen Frame an der richtigen Stelle der Quelle? */
  private matches(v: Voice, a: AudioSource, f: number, fps: number): boolean {
    if (v.dead || v.endFrame !== null || v.a.assetId !== a.assetId || v.version !== sourceVersion(this.p!, a.assetId) || v.a.reverse !== a.reverse || Math.abs(v.a.rate - a.rate) > 1e-6) return false;
    const want = v.a.srcSeconds + ((a.reverse ? -1 : 1) * (f - v.startFrame) * a.rate) / fps;
    if (Math.abs(want - a.srcSeconds) > 0.003) return false;
    if (v.a.trackId !== a.trackId) {
      v.gain.disconnect();
      v.gain.connect(audioGraph.channelFor(a.trackId).input);
      v.a = { ...v.a, trackId: a.trackId };
    }
    return true;
  }

  private open(a: AudioSource, f: number): Voice {
    const ctx = audioGraph.ctx;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.gain.setValueAtTime(a.gain, Math.max(ctx.currentTime, this.timeOf(f)));
    gain.connect(audioGraph.channelFor(a.trackId).input);
    const v: Voice = { a, version: sourceVersion(this.p!, a.assetId), startFrame: f, gain, nodes: new Set(), endFrame: null, lastFrame: f, lastGain: a.gain, pointFrame: f, dead: false };
    this.voices.set(a.clipId, v);
    void this.pump(v, this.run).catch(() => void (v.dead = true));
    return v;
  }

  /** Pegelverlauf: Punkt je Frame-Mitte, gleichbleibende Strecken ohne Zwischenpunkte */
  private automate(v: Voice, f: number, g: number) {
    if (g === v.lastGain) return;
    const param = v.gain.gain;
    if (v.pointFrame < f - 1) param.linearRampToValueAtTime(v.lastGain, this.timeOf(f - 0.5));
    param.linearRampToValueAtTime(g, this.timeOf(f + 0.5));
    v.lastGain = g;
    v.pointFrame = f;
  }

  private end(v: Voice, f: number) {
    v.endFrame = f;
    const t = Math.max(audioGraph.ctx.currentTime, this.timeOf(f));
    for (const n of v.nodes) n.stop(t);
  }
  private kill(v: Voice) {
    v.dead = true;
    for (const n of v.nodes) {
      try {
        n.stop();
      } catch {
        /* schon beendet */
      }
      n.disconnect();
    }
    v.nodes.clear();
    v.gain.disconnect();
  }

  private async pump(v: Voice, run: number) {
    const reader = await sourceReader(this.p!, v.a.assetId);
    const gone = () => v.dead || run !== this.run;
    if (gone()) return;
    if (!reader) return void (v.dead = true);
    const ctx = audioGraph.ctx;
    const sr = ctx.sampleRate;
    const rs = new StreamResampler((reader.sampleRate * v.a.rate * this.rate) / sr, 2);
    const t = this.timeOf(v.startFrame);
    // Einstieg: ist die Stelle schon vorbei (spätes Öffnen), gleich dort lesen, wo die Uhr jetzt ist
    const late = Math.max(0, ctx.currentTime + 0.005 - t);
    const begin = Math.round((t + late) * sr) / sr;
    const srcAt = v.a.srcSeconds + (v.a.reverse ? -1 : 1) * late * v.a.rate * this.rate;
    const cued = late === 0 ? this.takeCue(v, srcAt) : null;
    const src = cued?.src ?? (v.a.reverse ? reverseStream(reader, srcAt) : reader.stream(srcAt));
    for (const part of cued?.parts ?? []) rs.push(part);
    let made = 0;
    let eof = false;
    try {
      while (!gone()) {
        const when = begin + made / sr;
        if (v.endFrame !== null && when >= this.timeOf(v.endFrame)) break;
        if (when > ctx.currentTime + AHEAD) {
          await sleep(60);
          continue;
        }
        const want = made ? BLOCK : FIRST_BLOCK;
        while (!eof && rs.available < want) {
          const r = await src.next();
          if (r.done) eof = true;
          else rs.push(r.value);
        }
        if (gone()) break;
        const buf = ctx.createBuffer(2, want, sr);
        const n = rs.pull([buf.getChannelData(0), buf.getChannelData(1)], want, eof);
        if (!n) break;
        const node = ctx.createBufferSource();
        node.buffer = buf;
        node.connect(v.gain);
        // Verspätet: mitten im Block einsteigen, genau auf der Uhr. Ein paar Millisekunden voraus, sonst begänne der Ton erst, wenn er dran war
        const now = ctx.currentTime;
        const from = Math.max(when, Math.ceil((now + 0.005) * sr) / sr);
        if (from - when < n / sr) node.start(from, from - when, n / sr - (from - when));
        else node.disconnect();
        v.nodes.add(node);
        node.onended = () => {
          v.nodes.delete(node);
          node.disconnect();
        };
        if (v.endFrame !== null) node.stop(Math.max(now, this.timeOf(v.endFrame)));
        made += n;
        if (eof && n < want) break;
      }
    } finally {
      void src.return?.(undefined);
    }
  }

  /** Kurzer Tonschnipsel beim Ziehen des Playheads (`frame`) */
  async scrub(p: Project, sources: readonly AudioSource[], frame: number): Promise<void> {
    const now = performance.now();
    if (now - this.scrubAt < 45) return;
    this.scrubAt = now;
    const id = ++this.scrubRun;
    audioGraph.resume();
    const ctx = audioGraph.ctx;
    for (const t of p.tracks) if (hasAudio(t)) this.autoOf(t).setTargetAtTime(isAutomated(t) ? trackGainAt(t, frame) : 1, ctx.currentTime, 0.003);
    for (const a of sources) {
      const t = p.tracks.find((x) => x.id === a.trackId);
      if (!t || a.gain <= 1e-4 || effectiveTrackGain(p, t) <= 1e-4) continue;
      // Ein Schnipsel in eigenem Tempo klingt schon in der richtigen Höhe: Dafür muss nichts gerechnet werden
      const held = heldSource(a.assetId);
      const reader = await sourceReader(p, held?.source ?? a.assetId);
      if (!reader || id !== this.scrubRun) continue;
      const from = Math.max(0, a.srcSeconds * (held?.speed ?? 1) - (a.reverse ? SCRUB_S : 0));
      const pcm = await readRange(reader, from, from + SCRUB_S * a.rate);
      if (id !== this.scrubRun || !pcm[0]?.length) continue;
      const buf = ctx.createBuffer(pcm.length, pcm[0].length, reader.sampleRate);
      pcm.forEach((d, c) => buf.copyToChannel((a.reverse ? d.reverse() : d) as Float32Array<ArrayBuffer>, c));
      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.playbackRate.value = a.rate;
      const g = ctx.createGain();
      const t0 = ctx.currentTime + 0.005;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(a.gain, t0 + 0.008);
      g.gain.setValueAtTime(a.gain, t0 + SCRUB_S - 0.02);
      g.gain.linearRampToValueAtTime(0, t0 + SCRUB_S);
      node.connect(g).connect(audioGraph.channelFor(a.trackId).input);
      node.start(t0);
      node.stop(t0 + SCRUB_S);
      this.ringing = true;
      node.onended = () => g.disconnect();
    }
  }

  /** Diagnose: laufende Stimmen */
  get count() {
    return this.voices.size;
  }
}

export const audioPlayer = new AudioPlayer();
