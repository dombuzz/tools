/**
 * Playback-Engine: Uhr, Medien-Synchronisation und Rendering.
 *
 *   Transport-Store (frame)  ──►  evaluateFrame(project, frame)  ──►  syncMedia()  +  renderFrame(canvas)
 *
 * Während der Wiedergabe läuft die Master-Uhr über die Audioausgabe (engine/clock.ts, Rückfall: performance.now()). Der Ton
 * wird samplegenau auf derselben Uhr eingeplant (audioPlayer.ts); stumme <video>-Elemente liefern das Bild und werden über
 * kleine Tempoänderungen auf der Uhr gehalten. Im Pausemodus wird beim Scrubben jedes Element per currentTime auf die
 * Soll-Position gesetzt und bei 'seeked' neu gezeichnet.
 */
import { create } from 'zustand';
import { heldSource, holdsPitch, sequenceOfMix } from '../model/clipKinds';
import { clipReverse, clipSpeed, sourceFrame } from '../model/clipTime';
import { clipsOnPath, isInner, motionOf, videosOf } from './videoUses';
import { useProject } from '../store/projectStore';
import { useTransport } from '../store/transportStore';
import { projectDuration } from '../model/ops';
import { rangeOf } from '../model/markers';
import { activeSequence } from '../model/tabs';
import { headFrames, isOverlap } from '../model/transitions';
import { evaluateFrame, makeEvaluator, type FrameState } from './evaluate';
import { lastFallback, prepareTransitions, renderFrame, type LayerBounds, type MediaAccess } from './compositor';
import { onGlRestored } from './gl/glCompositor';
import { audioGraph, mediaPool, type PoolItem } from './audio';
import { audioPlayer } from './audioPlayer';
import { readRange } from './audioSources';
import { sourceReader } from './nestedMix';
import { MasterClock, frameAt, type ClockSample } from './clock';
import { LruCache } from './frameCache';
import type { Project } from '../model/types';
import { frameIsCacheable, frameKey } from './frameKey';
import { meters } from './meters';

/** Fertig gerenderter Vorschau-Frame im Cache */
interface CachedFrame {
  bitmap: ImageBitmap;
  bounds: LayerBounds[];
}
const CACHE_BYTES = 192 * 1024 * 1024;
const CACHE_ENTRIES = 160;
import { getRuntime, imageSource, useRuntimeVersion } from './mediaRegistry';

/** Begrenzungsrahmen der gezeichneten Ebenen (für das Overlay im Preview). */
export const useBounds = create<{ bounds: LayerBounds[] }>()(() => ({ bounds: [] }));

/** Ab dieser Abweichung (s) springt ein laufendes Element; darunter gleicht ein stummes Bild-Element über sein Tempo aus. */
const DRIFT_SEEK = 0.35;
/** Dasselbe für Elemente, die (als Ausweichlösung) selbst den Ton liefern: ihr Tempo darf nicht schwanken */
const DRIFT_SOUND = 0.2;
/** Vorlauf beim Start (s): Zeit, um den ersten Tonpuffer einzuplanen; das Bild wartet mit */
const LEAD = 0.05;
/** Ist der Ton am Playhead noch nicht vorgeladen, wartet der Start höchstens so lange (ms); liegt dort eine verschachtelte Sequenz, muss er erst gerechnet werden */
const CUE_WAIT_MS = 400;
const CUE_WAIT_MADE_MS = 3000;
/** Ein laufender Sprung wird abgewartet, auch wenn das Ziel inzwischen ein anderes ist – ausser er hängt länger als dies (ms). */
const SEEK_TIMEOUT_MS = 1500;
/** Fehlt ein Videobild, bleibt das bisherige Programmbild höchstens so lange stehen (ms) */
const HOLD_MS = 4000;
/** So lange darf ein eben gestartetes Element im Rückstand sein, bevor es springt: aufholen geht schneller (ms) */
const START_MS = 700;
/** So lange läuft ein Scrub-Tonschnipsel nach der letzten Playhead-Bewegung weiter (ms). */
const SCRUB_BURST_MS = 90;
/** Mehr als dies (Faktor) wird nicht mehr hörbar abgespielt (Pitch-Matsch). */
const MAX_AUDIBLE_RATE = 2;

/** Was vom gesuchten Videobild da ist: genau dieses · ein eben angekommenes auf dem Weg dorthin · keines (bisheriges stehen lassen) */
type Shown = 'exact' | 'near' | 'missing';
const worse = (a: Shown, b: Shown): Shown => (a === 'missing' || b === 'missing' ? 'missing' : a === 'near' ? a : b);

/** Weitere Anzeige des Programmbilds: bekommt nach jedem Zeichnen das fertige Canvas */
export interface Mirror {
  /** benötigte Bildbreite in Gerätepixeln */
  width: () => number;
  draw: (src: HTMLCanvasElement) => void;
}

export class PlaybackEngine {
  /** Inhaltsbasierter Vorschau-Cache: Stillstand/Scrubben über bereits gesehene Frames zeigt sofort das fertige Bild. */
  readonly frameCache = new LruCache<CachedFrame>(CACHE_BYTES, CACHE_ENTRIES, (v) => v.bitmap.close());
  /** Hochgezählt bei Relink/Schriftladen usw., damit alte Bilder nicht wiederverwendet werden */
  private cacheEpoch = 0;
  private capturing = 0;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private raf = 0;
  private queued = false;
  private clock = new MasterClock();
  private startFrame = 0;
  private boundsKey = '';
  private missingSince = 0;
  private missingFrame = -1;
  private initialized = false;

  get playing() {
    return useTransport.getState().playing;
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;
    mediaPool.onChange = () => this.requestRender();
    onGlRestored.add(() => this.requestRender());
    audioGraph.syncMix(useProject.getState().project, false);
    useProject.subscribe((s, prev) => {
      if (s.project === prev.project) return;
      const other = activeSequence(s.project).id !== activeSequence(prev.project).id;
      if (other) this.changeSequence();
      mediaPool.gc(s.project);
      audioGraph.syncMix(s.project, !other);
      if (this.playing) audioPlayer.update(s.project, useTransport.getState().frame);
      else this.cueSoon();
      this.requestRender(); // der Playhead darf wie in Premiere hinter dem letzten Clip stehen bleiben
    });
    useRuntimeVersion.subscribe(() => {
      this.invalidateCache();
      mediaPool.refreshAssets();
      this.requestRender();
    });
    // Den Audio-Kontext schon bei der ersten Bedienung anlegen: sein Limiter blendet nach dem Start kurz ein, das soll vor dem ersten Ton vorbei sein
    for (const ev of ['pointerdown', 'keydown'] as const) window.addEventListener(ev, () => audioGraph.resume(), { once: true, capture: true });
    // Neu geladene Schriften ändern das Aussehen von Text: zwischengespeicherte Frames verwerfen
    if (typeof document !== 'undefined' && document.fonts?.addEventListener) document.fonts.addEventListener('loadingdone', () => this.invalidateCache());
    useTransport.subscribe((s, prev) => {
      if (s.masterVolume !== prev.masterVolume) audioGraph.setMasterVolume(s.masterVolume);
      if ((prev.playing && !s.playing) || (prev.scrubbing && !s.scrubbing)) this.requestRender(); // Standbild in voller Auflösung
    });
  }

  /**
   * Eine andere Sequenz ist offen: Von der bisherigen darf nichts weiterlaufen, nachklingen oder im Bild stehen bleiben. Der Bild-Cache
   * bleibt, sein Schlüssel ist der Inhalt eines Bildes; gleiche Bilder dürfen aus jeder Sequenz kommen.
   */
  private changeSequence() {
    this.pause();
    audioPlayer.stop();
    meters.resetAll();
    this.peek = null;
    this.missingSince = 0;
    this.missingFrame = this.scrubbedFrame = -1;
    this.publishBounds([]);
    if (!this.canvas || !this.ctx) return;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.globalAlpha = 1;
    this.ctx.globalCompositeOperation = 'source-over';
    this.ctx.fillStyle = '#000';
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    for (const m of this.mirrors) m.draw(this.canvas);
  }

  /** Alle zwischengespeicherten Frames verwerfen (Medien neu verknüpft, Schriften geladen …). */
  invalidateCache() {
    this.cacheEpoch++;
    this.frameCache.clear();
  }

  attach(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.requestRender();
  }
  detach() {
    this.canvas = null;
    this.ctx = null;
  }

  /* ----------------------------------------------------------- Transport */

  /** Halt-Frame (exklusiv) einer Bereichswiedergabe (In bis Out, bis Out, um den Playhead); null = Sequenzende */
  private stopAt: number | null = null;
  /** Nach dem Halt hierhin zurückspringen (Wiedergabe um den Playhead) */
  private returnTo: number | null = null;

  /**
   * Startet die Wiedergabe mit `rate` (negativ = rückwärts, Bild wird dann per Seek nachgeführt, Ton stumm).
   * `range`: ab `from` bis `to` (exklusiv) spielen; `back` = danach zum Playhead zurück.
   */
  play(rate = 1, range?: { from?: number; to?: number; back?: boolean }) {
    const p = useProject.getState().project;
    const end = projectDuration(p);
    if (end === 0) return;
    this.returnTo = range?.back ? useTransport.getState().frame : null;
    this.stopAt = range?.to !== undefined ? Math.min(end, range.to) : null;
    if (range?.from !== undefined) useTransport.getState().setFrame(Math.max(0, range.from));
    audioGraph.resume();
    audioGraph.setMasterVolume(useTransport.getState().masterVolume);
    let f = useTransport.getState().frame;
    if (rate > 0 && f >= end - 1) f = 0;
    if (rate < 0 && f <= 0) f = Math.max(0, end - 1);
    useTransport.getState().setFrame(f);
    useTransport.getState().setRate(rate);
    this.rebase(f);
    if (!this.playing) {
      useTransport.getState().setPlaying(true);
      this.raf = this.host.requestAnimationFrame(this.loop);
    }
  }

  /** Start wartet noch auf den Audio-Kontext (läuft erst nach einer Nutzeraktion) oder auf den ersten Ton; der Playhead steht so lange */
  private held: { until: number; cued: boolean } | null = null;

  /** Zeitbasis neu setzen (nach Start, Sprung oder Tempowechsel) und den Ton ab hier einplanen. `keepTail`: siehe `audioPlayer.stop` */
  private rebase(frame: number, keepTail = false) {
    this.startFrame = frame;
    const rate = useTransport.getState().rate;
    audioPlayer.stop(keepTail);
    this.held = null;
    if (rate > 0 && rate <= MAX_AUDIBLE_RATE && audioGraph.hasContext) {
      const p = useProject.getState().project;
      const made = this.evaluate(p, frame).audio.some((a) => heldSource(a.assetId) || sequenceOfMix(a.assetId) !== null);
      const h: { until: number; cued: boolean } = { until: performance.now() + (made ? CUE_WAIT_MADE_MS : CUE_WAIT_MS), cued: false };
      this.held = h;
      const job = audioPlayer.cue(p, [frame]);
      if (job) void job.catch(() => {}).then(() => void (h.cued = true));
      else h.cued = true;
      this.release();
    } else this.clock.rebase(this.sample(), this.outputLatency());
  }

  /** Ton und Bild gemeinsam loslaufen lassen, sobald beides bereit ist (oder nach CUE_WAIT_MS ohne Ton-Vorlauf) */
  private release() {
    const h = this.held;
    if (!h) return;
    const ctx = audioGraph.ctx;
    const late = performance.now() > h.until;
    if (!((h.cued && ctx.state === 'running' && audioGraph.settled) || late)) return;
    this.held = null;
    const p = useProject.getState().project;
    const { rate, loop } = useTransport.getState();
    const ready = ctx.state === 'running';
    this.clock.rebase(this.sample(), this.outputLatency() + (ready ? LEAD : 0));
    if (!ready) return;
    audioPlayer.start(p, this.startFrame, rate, ctx.currentTime + LEAD);
    // Schleife: den Anfang schon jetzt vorladen, damit der Rücksprung nahtlos klingt
    if (loop) void audioPlayer.cue(p, [this.loopStart(p)]);
  }
  private loopStart(p: Project): number {
    const mark = rangeOf(p, projectDuration(p));
    const f = useTransport.getState().frame;
    return mark && f >= mark.a && f < mark.b ? mark.a : 0;
  }

  private cueTimer = 0;
  /** Im Stillstand kurz nach dem letzten Sprung oder Schnitt: Ton am Playhead und die Übergänge vorbereiten */
  private cueSoon() {
    clearTimeout(this.cueTimer);
    this.cueTimer = window.setTimeout(() => {
      const { scrubbing, frame } = useTransport.getState();
      if (this.playing || scrubbing) return;
      const p = useProject.getState().project;
      if (audioGraph.hasContext) void audioPlayer.cue(p, [frame]);
      prepareTransitions(p);
    }, 150);
  }

  /** Messung für die Master-Uhr: Audiouhr (nur wenn der Kontext läuft) plus Systemzeit. */
  private sample(): ClockSample {
    const ctx = audioGraph.hasContext ? audioGraph.ctx : null;
    return { audio: ctx && ctx.state === 'running' ? ctx.currentTime : null, wall: performance.now() / 1000 };
  }

  private outputLatency(): number {
    const ctx = audioGraph.hasContext ? audioGraph.ctx : null;
    if (!ctx) return 0;
    const l = (ctx as AudioContext & { outputLatency?: number }).outputLatency;
    return (typeof l === 'number' && isFinite(l) ? l : 0) + audioGraph.latency;
  }

  /** Quelle der aktuellen Uhr ('audio' = Bild folgt dem Ton). */
  get clockSource() {
    return this.clock.source;
  }

  pause() {
    this.stopAt = null;
    this.returnTo = null;
    if (!this.playing) return;
    this.host.cancelAnimationFrame(this.raf);
    useTransport.getState().setPlaying(false);
    audioPlayer.stop();
    this.held = null;
    this.cueSoon();
    mediaPool.pauseAll();
    this.requestRender();
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play(1);
  }

  /**
   * J / K / L (Shuttle).  L: vorwärts, jedes weitere L 1x → 2x → 4x. J: dasselbe rückwärts.
   * Läuft die Gegenrichtung, schaltet der Tastendruck zuerst auf 1x der neuen Richtung um.
   * K: Pause.
   */
  shuttle(dir: 'J' | 'K' | 'L') {
    if (dir === 'K') return this.pause();
    const sign = dir === 'L' ? 1 : -1;
    const t = useTransport.getState();
    if (!t.playing || Math.sign(t.rate) !== sign) return this.play(sign);
    const mag = Math.abs(t.rate);
    const next = mag >= 4 ? 4 : Math.max(1, mag * 2); // aus der Zeitlupe zuerst auf 1×
    this.setRate(sign * next);
  }

  /** Langsamer Shuttle (Umschalt+J / Umschalt+L): 0,25× → 0,5×, auch rückwärts. */
  shuttleSlow(dir: 'J' | 'L') {
    const sign = dir === 'L' ? 1 : -1;
    const t = useTransport.getState();
    if (t.playing && t.rate === sign * 0.25) this.setRate(sign * 0.5);
    else if (t.playing && Math.sign(t.rate) === sign) this.setRate(sign * 0.25);
    else this.play(sign * 0.25);
  }

  setRate(rate: number) {
    if (!this.playing) return;
    useTransport.getState().setRate(rate);
    this.rebase(useTransport.getState().frame);
  }

  /** Playhead setzen – auch hinter das Sequenzende (z. B. um dort etwas einzufügen), höchstens 24 Stunden. */
  seek(frame: number) {
    const f = Math.max(0, Math.min(Math.round(frame), Math.round(86400 * useProject.getState().project.fps)));
    useTransport.getState().setFrame(f);
    this.stopAt = null;
    if (this.playing) this.rebase(f);
    else {
      this.requestRender();
      this.cueSoon();
    }
  }

  /** Frame-Schritt: aktualisiert das Bild sofort (synchron) statt erst im nächsten Animationsframe. */
  step(delta: number) {
    if (this.playing) this.pause();
    this.seek(useTransport.getState().frame + delta);
    this.renderNow();
  }

  private loop = (now: number) => {
    if (!this.playing) return;
    const p = useProject.getState().project;
    const total = projectDuration(p);
    const end = this.stopAt ?? total;
    const rate = useTransport.getState().rate;
    void now;
    const before = useTransport.getState().frame;
    if (this.held) this.release();
    if (this.held) {
      this.raf = this.host.requestAnimationFrame(this.loop);
      return;
    }
    let frame = frameAt(this.startFrame, this.clock.tick(this.sample()), p.fps, rate);
    const looping = useTransport.getState().loop && total > 0 && this.stopAt === null;
    // Schleife: zwischen In und Out, wenn der Playhead darin läuft, sonst über die ganze Sequenz
    const mark = looping ? rangeOf(p, total) : null;
    if (mark && rate > 0 && before >= mark.a && before < mark.b && frame >= mark.b) {
      frame = mark.a;
      this.rebase(frame, true);
    } else if (rate > 0 && frame >= end) {
      if (looping) {
        frame = 0;
        this.rebase(0, true);
      } else {
        const back = this.returnTo;
        useTransport.getState().setFrame(back ?? Math.max(0, end - 1));
        this.pause();
        return;
      }
    } else if (rate < 0 && frame <= 0) {
      if (looping) {
        frame = total - 1;
        this.rebase(frame);
      } else {
        useTransport.getState().setFrame(0);
        this.pause();
        this.renderNow();
        return;
      }
    }
    if (frame !== useTransport.getState().frame) useTransport.getState().setFrame(frame);
    audioPlayer.tick(frame);
    this.renderNow();
    this.raf = this.host.requestAnimationFrame(this.loop);
  };

  /* ------------------------------------------------------------ Rendering */

  requestRender() {
    if (this.queued || this.playing) return;
    this.queued = true;
    this.host.requestAnimationFrame(() => {
      this.queued = false;
      this.renderNow();
    });
  }

  /** Medienzugriff für den Compositor; `suffix` wählt einen zweiten Satz Elemente (zwei Zeitpunkte desselben Clips). */
  private mediaFor = (suffix: string): MediaAccess => ({
    video: (clipId) => {
      const el = mediaPool.get(clipId + suffix)?.el;
      if (!el || el.videoWidth === 0) return null;
      return { w: el.videoWidth, h: el.videoHeight, ready: el.readyState >= 2, draw: (ctx, dx, dy, dw, dh) => ctx.drawImage(el, dx, dy, dw, dh), image: el, version: `${el.currentTime}|${el.videoWidth}${suffix}` };
    },
    image: (assetId) => imageSource(useProject.getState().project.assets[assetId], assetId),
  });
  private media = this.mediaFor('');

  /* ------------------------------------------------------- Trimm-Ansicht */

  private peek: { project: Project; frames: number[] } | null = null;
  private scratch: HTMLCanvasElement | null = null;

  /**
   * Während eines Trimmzugs zeigt das Programmfenster die Bilder am Schnitt statt am Playhead: ein Bild (Kante) oder zwei
   * nebeneinander (Rollen: letztes Bild links, erstes rechts · Slip: erstes und letztes Bild). null = wieder normal.
   */
  setPeek(p: { project: Project; frames: number[] } | null) {
    if (!p && !this.peek) return;
    if (this.playing) return;
    if (!this.peek) mediaPool.unland();
    this.peek = p;
    this.requestRender();
  }

  /**
   * Fenster, das Bildtakt und Videoelemente stellt: das Hauptfenster. Ist es verdeckt (minimiert, anderer Tab), hält der Browser
   * dort beides an; dann übernimmt das eigene Programmfenster, solange dieses sichtbar ist.
   */
  private host = globalThis as unknown as Window;
  /** Diagnose */
  get hostTitle() {
    return this.host.document.title;
  }
  setHost(w: Window) {
    if (w === this.host) return;
    if (!this.host.closed) this.host.cancelAnimationFrame(this.raf);
    this.host = w;
    mediaPool.setDocument(w.document);
    this.queued = false;
    if (this.playing) this.raf = w.requestAnimationFrame(this.loop);
    else this.requestRender();
  }

  /** Weitere Anzeigen des Programmbilds (eigenes Fenster) */
  private mirrors = new Set<Mirror>();
  addMirror(m: Mirror): () => void {
    this.mirrors.add(m);
    if (this.canvas) m.draw(this.canvas);
    return () => void this.mirrors.delete(m);
  }
  /** Echtzeit-Aufnahme läuft: das Canvas muss die Projektgrösse behalten */
  private recording = false;

  /** Breite des Programmbilds auf dem Bildschirm in Gerätepixeln */
  private viewW = Infinity;
  setViewWidth(px: number) {
    this.viewW = px;
  }
  /**
   * Bildverkleinerung der Vorschau: Wiedergabe und Scrubben rechnen nur so viele Pixel, wie der Monitor zeigt (½ oder ¼ der
   * Projektgrösse), das stehende Bild immer die volle Auflösung.
   */
  private quality(p: Project): number {
    const t = useTransport.getState();
    if (this.recording || !(t.playing || t.scrubbing)) return 1;
    const need = Math.max(this.viewW, ...[...this.mirrors].map((m) => m.width()));
    for (const q of [0.25, 0.5]) if (p.width * q >= need && Number.isInteger(p.width * q) && Number.isInteger(p.height * q)) return q;
    return 1;
  }

  /** Grösse ändern, ohne dass das bisherige Bild kurz schwarz wird */
  private resizeCanvas(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, w: number, h: number) {
    const old = document.createElement('canvas');
    old.width = w;
    old.height = h;
    old.getContext('2d', { alpha: false })!.drawImage(canvas, 0, 0, w, h);
    canvas.width = w;
    canvas.height = h;
    ctx.drawImage(old, 0, 0);
  }

  /** Bilder am Schnitt zeichnen; false = noch nicht dekodiert, nichts gezeichnet */
  private renderPeek(ctx: CanvasRenderingContext2D): boolean {
    const { project: p, frames } = this.peek!;
    const states = frames.map((f) => evaluateFrame(p, f));
    let shown: Shown = 'exact';
    states.forEach((s, i) => {
      for (const v of videosOf(s, p.fps)) {
        const target = v.srcSeconds + 0.5 / v.fps;
        const it = mediaPool.acquire(v.clipId + (i ? '#2' : ''), v.assetId, target);
        if (!it) continue;
        mediaPool.setGain(it, 0);
        shown = worse(shown, this.still(it, target, v.fps, true));
      }
    });
    if (this.waitFor(shown)) return false;
    if (states.length === 1) {
      renderFrame(ctx, p.width, p.height, states[0], this.media);
      return true;
    }
    const cv = (this.scratch ??= document.createElement('canvas'));
    if (cv.width !== p.width || cv.height !== p.height) Object.assign(cv, { width: p.width, height: p.height });
    const c2 = cv.getContext('2d', { alpha: false })!;
    const w = Math.floor(p.width / 2) - 2;
    const h = Math.round((w * p.height) / p.width);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, p.width, p.height);
    states.slice(0, 2).forEach((s, i) => {
      renderFrame(c2, p.width, p.height, s, i ? this.mediaFor('#2') : this.media);
      ctx.drawImage(cv, i ? p.width - w : 0, Math.round((p.height - h) / 2), w, h);
    });
    return true;
  }

  /** Aktuelles Programmbild in Projektgrösse als Datei (wartet, bis das exakte Bild gezeichnet ist). */
  async captureFrame(type: 'image/png' | 'image/jpeg'): Promise<Blob> {
    if (this.playing) this.pause();
    const t0 = performance.now();
    const p = useProject.getState().project;
    const frame = useTransport.getState().frame;
    // Bis zu 3 s auf dekodierte Videobilder warten
    for (;;) {
      const shown = this.syncMedia(evaluateFrame(p, frame), frame);
      this.jump();
      if (shown === 'exact' || performance.now() - t0 > 3000) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    this.renderNow();
    const cv = document.createElement('canvas');
    cv.width = p.width;
    cv.height = p.height;
    renderFrame(cv.getContext('2d', { alpha: false })!, p.width, p.height, evaluateFrame(p, frame), this.media);
    return new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('Bild konnte nicht erzeugt werden'))), type, 0.95));
  }

  renderNow() {
    if (!this.canvas || !this.ctx) return;
    if (this.paint(this.canvas, this.ctx)) for (const m of this.mirrors) m.draw(this.canvas);
    this.jump();
  }

  /**
   * Fehlt ein Bild, das bisherige stehen lassen (sonst blitzt es schwarz) – aber nicht ewig, damit defekte Medien nicht blockieren.
   * Beim Scrubben und rückwärts zählt die Zeit ab dem letzten Framewechsel, vorwärts ab dem Ausfall.
   */
  private waitFor(shown: Shown): boolean {
    if (shown !== 'missing') {
      this.missingSince = 0;
      return false;
    }
    const now = performance.now();
    const { frame, playing, rate } = useTransport.getState();
    if (!this.missingSince || (frame !== this.missingFrame && !(playing && rate > 0))) this.missingSince = now;
    this.missingFrame = frame;
    if (now - this.missingSince > HOLD_MS) return false;
    if (!this.playing) setTimeout(() => this.requestRender(), 60);
    return true;
  }

  private evaluator: { p: Project; at: (frame: number) => FrameState } | null = null;
  /** Bild `frame` auswerten. Projekte im Store ändern sich nie, jede Änderung gibt ein neues: Der Auswerter gilt, bis eines kommt. */
  private evaluate(p: Project, frame: number): FrameState {
    if (this.evaluator?.p !== p) this.evaluator = { p, at: makeEvaluator(p) };
    return this.evaluator.at(frame);
  }

  /** Programmbild zeichnen; false = das bisherige bleibt stehen, weil Videobilder noch fehlen */
  private paint(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): boolean {
    const p = useProject.getState().project;
    const q = this.quality(p);
    if (canvas.width !== p.width * q || canvas.height !== p.height * q) this.resizeCanvas(canvas, ctx, p.width * q, p.height * q);
    if (this.peek && !this.playing) return this.renderPeek(ctx);
    const frame = useTransport.getState().frame;
    const state = this.evaluate(p, frame);
    const shown = this.syncMedia(state, frame);
    // Cache nur im Stillstand/Scrubben: bei Wiedergabe wäre das Kopieren jedes Frames teurer als das Rendern
    const useCache = !this.playing && this.cacheEnabled;
    const key = useCache ? frameKey(state, canvas.width, canvas.height, this.cacheEpoch) : '';
    if (useCache) {
      const hit = this.frameCache.get(key);
      if (hit) {
        this.missingSince = 0;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(hit.bitmap, 0, 0);
        this.publishBounds(hit.bounds);
        return true;
      }
    }
    if (this.waitFor(shown)) return false;
    const bounds = renderFrame(ctx, p.width, p.height, state, this.media, q);
    this.publishBounds(bounds);
    if (useCache && lastFallback !== 'temporary' && frameIsCacheable(state, shown === 'exact') && !this.playing) this.remember(key, canvas, bounds);
    return true;
  }

  /** Diagnose: Abstand der laufenden Medienelemente zur Soll-Position (s) */
  readonly drift = new Map<string, number>();

  /** Schalter (Diagnose/Tests): Cache aus → immer neu rendern. */
  cacheEnabled = true;

  private publishBounds(bounds: LayerBounds[]) {
    const k = JSON.stringify(bounds);
    if (k !== this.boundsKey) {
      this.boundsKey = k;
      useBounds.setState({ bounds });
    }
  }

  /** Fertiges Bild asynchron als ImageBitmap sichern (eine Kopie auf der GPU/CPU, kein Warten im Render-Pfad). */
  private remember(key: string, canvas: HTMLCanvasElement, bounds: LayerBounds[]) {
    if (this.capturing >= 2 || this.frameCache.has(key)) return;
    const epoch = this.cacheEpoch;
    this.capturing++;
    createImageBitmap(canvas)
      .then((bitmap) => {
        if (epoch !== this.cacheEpoch || !this.frameCache.set(key, { bitmap, bounds }, bitmap.width * bitmap.height * 4)) {
          if (epoch !== this.cacheEpoch) bitmap.close();
        }
      })
      .catch(() => {})
      .finally(() => void this.capturing--);
  }

  private scrubbedFrame = -1;

  /* ---------------------------------------------- Bild-Elemente führen */

  /**
   * Vorgemerkte Sprünge, ausgeführt nach dem Zeichnen: Ab dem Sprung liefert ein Element kein Bild mehr, bis das neue da ist.
   * So wird das eben angekommene Bild noch gezeigt, bevor es weitergeht (Scrubben, rückwärts).
   */
  private jumps: (() => void)[] = [];
  private jump() {
    for (const j of this.jumps.splice(0)) j();
  }
  /** Läuft schon ein Sprung, erst dessen Bild abwarten: würde er ersetzt, käme bei langsamen Dateien nie eines an. */
  private seekTo(it: PoolItem, time: number) {
    if (it.el.seeking && performance.now() - it.seekAt < SEEK_TIMEOUT_MS) return; // 'seeked' löst den nächsten Render aus
    this.jumps.push(() => {
      it.seekAt = performance.now();
      it.landed = false;
      it.el.currentTime = time;
    });
  }

  /** Stehendes Element auf ein Bild führen; `moving`: unterwegs auch die Zwischenbilder zeigen */
  private still(it: PoolItem, target: number, fps: number, moving: boolean): Shown {
    const el = it.el;
    if (!el.paused) el.pause();
    const there = Math.abs(el.currentTime - target) <= 0.25 / fps;
    if (!there) this.seekTo(it, target);
    if (el.error) return 'exact';
    if (el.seeking || el.readyState < 2) return 'missing';
    return there ? 'exact' : moving && it.landed ? 'near' : 'missing';
  }

  /** Zeitpunkt der letzten Vorschau auf kommende Bilder in verschachtelten Sequenzen */
  private lookedAt = 0;
  /** Elemente dort, die schon bereitstehen: Clip → Stelle in der Quelle */
  private ready = new Map<string, number>();
  /**
   * Videos in verschachtelten Sequenzen beginnen an deren eigenen Schnitten. Statt diese umzurechnen, wird vorausgeschaut: Was in
   * den nächsten 2 s auftaucht, steht danach schon an dem Bild, mit dem es beginnt.
   */
  private lookAhead(p: Project, frame: number, dir: 1 | -1, near: number, want: ReadonlyMap<string, unknown>) {
    const now = performance.now();
    if (now - this.lookedAt < 250 || now - this.wantedAt < 400) return;
    this.lookedAt = now;
    const inner = (f: number) => new Map(videosOf(this.evaluate(p, f), p.fps).filter((v) => isInner(v.clipId)).map((v) => [v.clipId, v]));
    for (const id of this.ready.keys()) if (want.has(id)) this.ready.delete(id);
    for (const d of [0.5, 1, 2]) {
      const f = frame + dir * Math.round(d * near);
      if (f < 0) break;
      for (const id of inner(f).keys()) {
        if (want.has(id) || (this.ready.has(id) && mediaPool.get(id))) continue;
        let [no, yes] = [frame, f]; // dazwischen taucht es auf
        while (Math.abs(yes - no) > 1) {
          const mid = Math.round((no + yes) / 2);
          if (inner(mid).has(id)) yes = mid;
          else no = mid;
        }
        const v = inner(yes).get(id)!;
        const at = v.srcSeconds + 0.5 / v.fps;
        const it = mediaPool.acquire(id, v.assetId, at);
        if (!it) continue;
        this.ready.set(id, at);
        if (!it.el.seeking && Math.abs(it.el.currentTime - at) > 0.02) this.seekTo(it, at);
      }
    }
  }

  /** Clips, die beim letzten Abgleich zu sehen oder zu hören waren, und seit wann */
  private wanted = '';
  private wantedAt = 0;

  /**
   * Gleicht die Medienelemente mit dem Frame-Zustand ab.
   *  - Vorwärts: Bild-Elemente laufen frei und stumm; Abweichungen von der Uhr gleicht ihr Tempo aus, grosse ein Sprung.
   *    Das Element des nächsten Clips steht schon 2 s vorher am richtigen Bild, am Schnitt wird nicht mehr gesucht.
   *  - Pause / Scrubbing / Rückwärts: Elemente stehen still und werden Bild für Bild geführt, höchstens ein Sprung aufs Mal.
   *    Bei 'seeked' rendert die Engine neu und schickt das Element dann zum AKTUELLSTEN Ziel.
   *  - Ton spielt audioPlayer; nur wenn der Browser ein Medium nicht stückweise dekodieren kann, liefert ihn das Element.
   *    Beim Scrubben: stumm, oder – mit scrubAudio – ein kurzer Schnipsel pro Bewegung.
   */
  private syncMedia(state: FrameState, frame: number): Shown {
    const p = useProject.getState().project;
    const tr = useTransport.getState();
    const playing = this.playing;
    const rate = tr.rate;
    const forward = playing && rate > 0;
    const audible = forward && rate <= MAX_AUDIBLE_RATE; // rückwärts / sehr schnell: stumm
    const burst = !playing && tr.scrubbing && tr.scrubAudio;
    const now = performance.now();

    const want = new Map<string, { assetId: string; time: number; fps: number; gain: number; hold: boolean; use: 'picture' | 'both' | 'sound' }>();
    for (const v of videosOf(state, p.fps)) want.set(v.clipId, { assetId: v.assetId, time: v.srcSeconds, fps: v.fps, gain: 0, hold: v.hold, use: 'picture' });
    for (const A of state.audio) {
      if (audioPlayer.handles(A.assetId)) continue;
      const w = want.get(A.clipId), { source, speed } = heldSource(A.assetId) ?? { source: A.assetId, speed: 1 };
      if (w) Object.assign(w, { gain: A.gain, use: 'both' });
      else if (!A.reverse && (forward || burst)) want.set(A.clipId, { assetId: source, time: A.srcSeconds * speed, fps: p.fps, gain: A.gain, hold: false, use: 'sound' });
    }
    if (burst && frame !== this.scrubbedFrame) void audioPlayer.scrub(p, state.audio.filter((a) => audioPlayer.handles(a.assetId)), frame);
    this.scrubbedFrame = frame;
    const ids = [...want.keys()].join();
    if (ids !== this.wanted) {
      this.wanted = ids;
      this.wantedAt = now;
    }

    let shown: Shown = 'exact';
    for (const [clipId, w] of want) {
      const { fps } = w;
      // auf die Mitte des Frame-Intervalls zielen, damit sicher dieser Frame gezeigt wird
      const target = w.time + 0.5 / fps;
      const it = mediaPool.acquire(clipId, w.assetId, target, p.clips[clipId]?.trackId, w.use);
      if (!it) continue;
      const el = it.el;
      const off = el.currentTime - target; // > 0 = zu weit
      if (playing) this.drift.set(clipId, off);
      if (it.sound) el.preservesPitch = !!p.clips[clipId] && holdsPitch(p.clips[clipId]);
      const { speed, reverse: rev } = motionOf(clipsOnPath(p, clipId) ?? []);
      const eff = Math.min(16, Math.max(0.0625, rate * speed)); // Grenzen des Browsers

      // frei laufen lassen …
      if (forward && !rev && !w.hold) {
        mediaPool.setGain(it, audible && eff <= MAX_AUDIBLE_RATE ? w.gain : 0);
        // Ein Sprung dauert selbst auch: so weit voraus zielen, wie der letzte gebraucht hat
        const ahead = target + eff * Math.min(0.5, it.seekMs / 1000);
        const slowStart = now - it.playAt < START_MS && off < 0 && -off < eff * ((now - it.playAt) / 1000 + 0.1);
        let here = !!el.error || el.readyState >= 2;
        if (el.paused) {
          // Steht das Element schon richtig (vorgewärmt), ohne Sprung anlaufen – der kostet am Schnitt sichtbar Bilder
          if (Math.abs(off) > 1.5 / fps) {
            this.seekTo(it, ahead);
            here = !!el.error;
          }
          if (el.playbackRate !== eff) el.playbackRate = eff;
          it.playAt = now;
          void el.play().catch(() => {});
        } else if (Math.abs(off) > (it.sound ? DRIFT_SOUND : DRIFT_SEEK) * Math.max(1, eff) && (it.sound || !slowStart)) this.seekTo(it, ahead);
        else {
          const nudge = it.sound || el.seeking || Math.abs(off) < 0.6 / fps ? 0 : Math.max(-0.5, Math.min(0.5, (-off / eff) * 1.5));
          const r = Math.min(16, Math.max(0.0625, eff * (1 + nudge)));
          if (Math.abs(el.playbackRate - r) > 0.02 * eff || (nudge === 0 && el.playbackRate !== eff)) el.playbackRate = r;
        }
        if (!here && w.use !== 'sound') shown = 'missing';
        continue;
      }
      // … oder Tonschnipsel beim Scrubben …
      if (it.sound && burst && w.gain > 0 && !w.hold && !rev) {
        mediaPool.setGain(it, w.gain);
        if (el.playbackRate !== 1) el.playbackRate = 1;
        if (Math.abs(off) > 0.1) this.seekTo(it, target);
        if (el.paused) void el.play().catch(() => {});
        clearTimeout(it.burstTimer);
        it.burstTimer = window.setTimeout(() => {
          mediaPool.setGain(it, 0);
          it.el.pause();
        }, SCRUB_BURST_MS);
        if (w.use !== 'sound') shown = worse(shown, el.error || el.readyState >= 2 ? 'near' : 'missing');
        continue;
      }
      // … sonst Stillstand: Pause, Scrubben, rückwärts, gehaltener Überblend-Partner
      clearTimeout(it.burstTimer);
      mediaPool.setGain(it, 0);
      const s = this.still(it, target, fps, playing || tr.scrubbing);
      if (w.use !== 'sound') shown = worse(shown, s);
    }

    // Nicht benötigte Elemente anhalten; das nächste Bild in Laufrichtung schon 2 s (bei höherem Tempo früher) vor dem Schnitt bereitstellen
    const near = p.fps * Math.max(1, Math.abs(rate));
    for (const id of mediaPool.ids()) if (isInner(id) && !want.has(id)) {
      const it = mediaPool.get(id)!;
      if (!it.el.paused) it.el.pause();
      it.landed = false;
    }
    if (!playing) this.ready.clear();
    else if (Object.values(p.clips).some((c) => c.kind === 'sequence')) this.lookAhead(p, frame, forward ? 1 : -1, near, want);
    for (const clip of Object.values(p.clips)) {
      if ((clip.kind !== 'video' && clip.kind !== 'audio') || want.has(clip.id)) continue;
      const it = mediaPool.get(clip.id);
      if (it) {
        if (!it.el.paused) it.el.pause();
        mediaPool.setGain(it, 0);
        it.landed = false;
      }
      if (!playing || clip.disabled) continue;
      const start = clip.start - (clip.transitionIn && isOverlap(clip.transitionIn.kind) ? headFrames(clip.transitionIn.duration) : 0);
      const dist = forward ? start - frame : frame - (clip.start + clip.duration - 1);
      if (dist <= 0 || dist > 2 * near) continue;
      // Nicht gerade dann laden, wenn an einem Schnitt ein anderes Element anläuft
      if (dist > near && now - this.wantedAt < 400) continue;
      const sound = !audioPlayer.handles(clip.assetId) && (clip.kind === 'audio' || clip.gain > 0);
      if (clip.kind === 'audio' && !(sound && forward)) continue;
      const first = forward ? (clipReverse(clip) ? sourceFrame(clip, 0) : Math.max(0, clip.srcIn - (clip.start - start) * clipSpeed(clip))) : sourceFrame(clip, clip.duration - 1);
      const at = (first + 0.5) / p.fps;
      const next = mediaPool.acquire(clip.id, clip.assetId, at, clip.trackId, clip.kind === 'audio' ? 'sound' : sound ? 'both' : 'picture');
      if (next && !next.el.seeking && Math.abs(next.el.currentTime - at) > 0.02) this.seekTo(next, at);
    }
    return shown;
  }

  /* -------------------------------------------------------------- Export */

  /** Vorschau aufzeichnen, in Projektgrösse; nach der Aufnahme `endCapture` aufrufen */
  captureCanvasStream(fps: number): MediaStream {
    if (!this.canvas) throw new Error('Preview-Canvas nicht verfügbar');
    this.recording = true;
    this.renderNow();
    return this.canvas.captureStream(fps);
  }
  endCapture() {
    this.recording = false;
  }
}

export const engine = new PlaybackEngine();

(globalThis as Record<string, unknown>).__nleFrameCache = {
  stats: () => ({ size: engine.frameCache.size, bytes: engine.frameCache.bytes, hits: engine.frameCache.hits, misses: engine.frameCache.misses }),
  clear: () => engine.invalidateCache(),
  enable: (on: boolean) => ((engine.cacheEnabled = on), engine.invalidateCache()),
};
(globalThis as Record<string, unknown>).__nlePlayback = {
  clockSource: () => engine.clockSource,
  graph: () => audioGraph,
  voices: () => audioPlayer.count,
  pcm: async (assetId: string, a: number, b: number) => {
    const r = await sourceReader(useProject.getState().project, assetId);
    return r ? { rate: r.sampleRate, start: r.start, data: (await readRange(r, a, b))[0] } : null;
  },
  runtime: getRuntime,
  timeOf: (frame: number) => audioPlayer.timeOf(frame),
  viewWidth: (px: number) => engine.setViewWidth(px),
  hostTitle: () => engine.hostTitle,
  pool: () => mediaPool,
  mirror: (m: Mirror) => engine.addMirror(m),
  drift: () => {
    const d = Object.fromEntries(engine.drift);
    engine.drift.clear();
    return d;
  },
};
