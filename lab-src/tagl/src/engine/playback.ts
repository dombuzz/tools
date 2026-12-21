/**
 * Playback-Engine: Uhr, Medien-Synchronisation und Rendering.
 *
 *   Transport-Store (frame)  ──►  evaluateFrame(project, frame)  ──►  syncMedia()  +  renderFrame(canvas)
 *
 * Während der Wiedergabe läuft die Master-Uhr über die Audioausgabe (engine/clock.ts, Rückfall: performance.now()); <video>-Elemente laufen frei und
 * werden nur nachgeführt, wenn sie mehr als 250 ms abdriften. Im Pausemodus wird beim Scrubben jedes
 * Element per currentTime auf die Soll-Position gesetzt und bei 'seeked' neu gezeichnet.
 */
import { create } from 'zustand';
import { clipReverse, clipSpeed, sourceFrame } from '../model/clipTime';
import { useProject } from '../store/projectStore';
import { useTransport } from '../store/transportStore';
import { projectDuration } from '../model/ops';
import { clipEnd } from '../model/ops';
import { evaluateFrame, type FrameState } from './evaluate';
import { renderFrame, type LayerBounds, type MediaAccess } from './compositor';
import { audioGraph, mediaPool } from './audio';
import { MasterClock, frameAt, type ClockSample } from './clock';
import { LruCache } from './frameCache';
import { frameIsCacheable, frameKey } from './frameKey';

/** Fertig gerenderter Vorschau-Frame im Cache */
interface CachedFrame {
  bitmap: ImageBitmap;
  bounds: LayerBounds[];
}
const CACHE_BYTES = 192 * 1024 * 1024;
const CACHE_ENTRIES = 160;
import { getRuntime, useRuntimeVersion } from './mediaRegistry';

/** Begrenzungsrahmen der gezeichneten Ebenen (für das Overlay im Preview). */
export const useBounds = create<{ bounds: LayerBounds[] }>()(() => ({ bounds: [] }));

const DRIFT_PLAYING = 0.25;
/** Solange ein Seek läuft, wird kein neues angefordert – ausser er hängt länger als dies (ms). */
const SEEK_TIMEOUT_MS = 180;
/** So lange läuft ein Scrub-Tonschnipsel nach der letzten Playhead-Bewegung weiter (ms). */
const SCRUB_BURST_MS = 90;
/** Mehr als dies (Faktor) wird nicht mehr hörbar abgespielt (Pitch-Matsch). */
const MAX_AUDIBLE_RATE = 2;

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
  private pendingSince = 0;
  private initialized = false;

  get playing() {
    return useTransport.getState().playing;
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;
    mediaPool.onChange = () => this.requestRender();
    audioGraph.syncMix(useProject.getState().project, false);
    useProject.subscribe((s, prev) => {
      if (s.project === prev.project) return;
      mediaPool.gc(s.project);
      audioGraph.syncMix(s.project);
      const end = projectDuration(s.project);
      if (useTransport.getState().frame > end) useTransport.getState().setFrame(end);
      this.requestRender();
    });
    useRuntimeVersion.subscribe(() => {
      this.invalidateCache();
      mediaPool.refreshAssets();
      this.requestRender();
    });
    // Neu geladene Schriften ändern das Aussehen von Text: zwischengespeicherte Frames verwerfen
    if (typeof document !== 'undefined' && document.fonts?.addEventListener) document.fonts.addEventListener('loadingdone', () => this.invalidateCache());
    useTransport.subscribe((s, prev) => {
      if (s.masterVolume !== prev.masterVolume) audioGraph.setMasterVolume(s.masterVolume);
    });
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

  /** Startet die Wiedergabe mit `rate` (negativ = rückwärts, Bild wird dann per Seek nachgeführt, Ton stumm). */
  play(rate = 1) {
    const p = useProject.getState().project;
    const end = projectDuration(p);
    if (end === 0) return;
    audioGraph.resume();
    audioGraph.setMasterVolume(useTransport.getState().masterVolume);
    let f = useTransport.getState().frame;
    if (rate > 0 && f >= end - 1) f = 0;
    if (rate < 0 && f <= 0) f = Math.max(0, end - 1);
    useTransport.getState().setFrame(f);
    this.rebase(f);
    useTransport.getState().setRate(rate);
    if (!this.playing) {
      useTransport.getState().setPlaying(true);
      this.raf = requestAnimationFrame(this.loop);
    }
  }

  /** Zeitbasis neu setzen (nach Seek oder Tempowechsel), damit die Uhr keinen Sprung macht. */
  private rebase(frame: number) {
    this.startFrame = frame;
    this.clock.rebase(this.sample(), this.outputLatency());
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
    return typeof l === 'number' && isFinite(l) ? l : 0;
  }

  /** Quelle der aktuellen Uhr ('audio' = Bild folgt dem Ton). */
  get clockSource() {
    return this.clock.source;
  }

  pause() {
    if (!this.playing) return;
    cancelAnimationFrame(this.raf);
    useTransport.getState().setPlaying(false);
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
    const next = mag >= 4 ? 4 : mag * 2;
    this.setRate(sign * next);
  }

  setRate(rate: number) {
    if (!this.playing) return;
    this.rebase(useTransport.getState().frame);
    useTransport.getState().setRate(rate);
  }

  seek(frame: number) {
    const end = projectDuration(useProject.getState().project);
    const f = Math.max(0, Math.min(Math.round(frame), Math.max(0, end)));
    useTransport.getState().setFrame(f);
    if (this.playing) this.rebase(f);
    else this.requestRender();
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
    const end = projectDuration(p);
    const rate = useTransport.getState().rate;
    void now;
    let frame = frameAt(this.startFrame, this.clock.tick(this.sample()), p.fps, rate);
    const looping = useTransport.getState().loop && end > 0;
    if (rate > 0 && frame >= end) {
      if (looping) {
        frame = 0;
        this.rebase(0);
      } else {
        useTransport.getState().setFrame(Math.max(0, end - 1));
        this.pause();
        return;
      }
    } else if (rate < 0 && frame <= 0) {
      if (looping) {
        frame = end - 1;
        this.rebase(frame);
      } else {
        useTransport.getState().setFrame(0);
        this.pause();
        this.renderNow();
        return;
      }
    }
    if (frame !== useTransport.getState().frame) useTransport.getState().setFrame(frame);
    this.renderNow();
    this.raf = requestAnimationFrame(this.loop);
  };

  /* ------------------------------------------------------------ Rendering */

  requestRender() {
    if (this.queued || this.playing) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.renderNow();
    });
  }

  private media: MediaAccess = {
    video: (clipId) => {
      const el = mediaPool.get(clipId)?.el;
      if (!el || el.videoWidth === 0) return null;
      return { w: el.videoWidth, h: el.videoHeight, ready: el.readyState >= 2, draw: (ctx, dx, dy, dw, dh) => ctx.drawImage(el, dx, dy, dw, dh), image: el, version: `${el.currentTime}|${el.videoWidth}` };
    },
    image: (assetId) => {
      const rt = getRuntime(assetId);
      if (!rt?.image) return null;
      const a = useProject.getState().project.assets[assetId];
      return { src: rt.image, w: a?.width || rt.image.naturalWidth || 1280, h: a?.height || rt.image.naturalHeight || 720 };
    },
  };

  renderNow() {
    const canvas = this.canvas;
    const ctx = this.ctx;
    if (!canvas || !ctx) return;
    const p = useProject.getState().project;
    if (canvas.width !== p.width || canvas.height !== p.height) {
      canvas.width = p.width;
      canvas.height = p.height;
    }
    const frame = useTransport.getState().frame;
    const state = evaluateFrame(p, frame);
    const ready = this.syncMedia(state, frame);
    // Cache nur im Stillstand/Scrubben: bei Wiedergabe wäre das Kopieren jedes Frames teurer als das Rendern
    const useCache = !this.playing && this.cacheEnabled;
    const key = useCache ? frameKey(state, p.width, p.height, this.cacheEpoch) : '';
    if (useCache) {
      const hit = this.frameCache.get(key);
      if (hit) {
        this.pendingSince = 0;
        ctx.drawImage(hit.bitmap, 0, 0);
        this.publishBounds(hit.bounds);
        return;
      }
    }
    // Beim Scrubben das alte Bild stehen lassen, bis alle benötigten Videoframes dekodiert sind
    // (verhindert Schwarz-Flackern); nach 500 ms wird trotzdem gezeichnet, damit defekte Medien nicht blockieren.
    if (!ready && !this.playing) {
      const now = performance.now();
      this.pendingSince ||= now;
      if (now - this.pendingSince < 500) {
        setTimeout(() => this.requestRender(), 60);
        return;
      }
    } else this.pendingSince = 0;
    const bounds = renderFrame(ctx, p.width, p.height, state, this.media);
    this.publishBounds(bounds);
    if (useCache && frameIsCacheable(state, ready) && !this.playing) this.remember(key, canvas, bounds);
  }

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

  /**
   * Gleicht die <video>-Elemente mit dem Frame-Zustand ab.
   *  - Vorwärts (rate > 0): Elemente laufen frei (playbackRate = rate), Drift > 250 ms wird korrigiert.
   *  - Pause / Scrubbing / Rückwärts: Elemente stehen still und werden per Seek positioniert. Seeks sind
   *    GEBÜNDELT: solange ein Seek läuft, wird kein weiterer abgeschickt (aufgestaute Requests würden den
   *    Dekoder blockieren und das Bild erst nach dem Loslassen nachziehen). Bei 'seeked' rendert die Engine
   *    neu und schickt dann das AKTUELLSTE Ziel. Hängt ein Seek länger als SEEK_TIMEOUT_MS, wird er ersetzt.
   *  - Ton beim Scrubben: stumm, oder – mit scrubAudio – ein kurzer Schnipsel (SCRUB_BURST_MS) pro Bewegung.
   * Rückgabe: false, solange für ein sichtbares Video noch kein dekodierter Frame vorliegt.
   */
  private syncMedia(state: FrameState, frame: number): boolean {
    const p = useProject.getState().project;
    const tr = useTransport.getState();
    const playing = this.playing;
    const rate = tr.rate;
    const forward = playing && rate > 0;
    const audible = forward && rate <= MAX_AUDIBLE_RATE; // rückwärts / sehr schnell: stumm
    const burst = !playing && tr.scrubbing && tr.scrubAudio;
    const now = performance.now();

    const want = new Map<string, { assetId: string; time: number; gain: number; hold: boolean }>();
    for (const L of state.visual) {
      if (L.kind === 'video' && L.assetId) want.set(L.clipId, { assetId: L.assetId, time: L.srcSeconds, gain: 0, hold: !!L.hold });
    }
    for (const A of state.audio) {
      const w = want.get(A.clipId);
      if (w) w.gain = A.gain;
      else if (A.reverse) continue; // rückwärts: Vorschau stumm, nichts zu positionieren (Export rendert den Ton)
      else want.set(A.clipId, { assetId: A.assetId, time: A.srcSeconds, gain: A.gain, hold: false });
    }

    let ready = true;
    const visualVideo = new Set(state.visual.filter((l) => l.kind === 'video').map((l) => l.clipId));
    for (const [clipId, w] of want) {
      // Im Stillstand auf die Mitte des Frame-Intervalls zielen, damit der Dekoder sicher diesen Frame liefert
      const target = forward ? w.time : w.time + 0.5 / p.fps;
      const it = mediaPool.acquire(clipId, w.assetId, target, p.clips[clipId]?.trackId);
      if (!it) continue;
      const el = it.el;
      const drift = Math.abs(el.currentTime - target);
      const mc = p.clips[clipId];
      const speed = mc ? clipSpeed(mc) : 1;
      const rev = !!mc && clipReverse(mc);
      const eff = rate * speed; // tatsächliche Abspielrate des Elements
      const run = forward && !rev && !w.hold; // frei laufen lassen; sonst Stillstand + Seek je Frame

      /** Gebündelter Seek: nur wenn kein Seek läuft (oder er hängt) */
      const seekTo = (t: number) => {
        if (el.seeking && now - (it.seekAt ?? 0) < SEEK_TIMEOUT_MS) return; // 'seeked' löst den nächsten Render aus
        el.currentTime = t;
        it.seekAt = now;
      };

      if (run) {
        mediaPool.setGain(it, audible && eff <= MAX_AUDIBLE_RATE ? w.gain : 0);
        if (el.playbackRate !== eff) el.playbackRate = eff;
        if (el.paused) {
          el.currentTime = target;
          it.seekAt = now;
          void el.play().catch(() => {});
        } else if (drift > DRIFT_PLAYING * Math.max(1, eff)) seekTo(target);
      } else {
        // Stillstand, Rückwärts-Wiedergabe, Scrubbing oder gehaltener Überblend-Partner
        if (burst && w.gain > 0 && !w.hold && !rev) {
          mediaPool.setGain(it, w.gain);
          if (el.playbackRate !== 1) el.playbackRate = 1;
          if (drift > 0.1) seekTo(target);
          if (el.paused) void el.play().catch(() => {});
          clearTimeout(it.burstTimer);
          it.burstTimer = window.setTimeout(() => {
            mediaPool.setGain(it, 0);
            it.el.pause();
          }, SCRUB_BURST_MS);
        } else {
          if (it.burstTimer) {
            clearTimeout(it.burstTimer);
            it.burstTimer = undefined;
          }
          mediaPool.setGain(it, 0);
          if (!el.paused) el.pause();
          if (drift > 0.25 / p.fps) seekTo(target);
        }
        if (!playing && visualVideo.has(clipId) && !el.error && (el.seeking || el.readyState < 2)) ready = false;
      }
    }

    // Nicht benötigte Elemente anhalten und stummschalten
    for (const clip of Object.values(p.clips)) {
      if (clip.kind !== 'video' && clip.kind !== 'audio') continue;
      if (want.has(clip.id)) continue;
      const it = mediaPool.get(clip.id);
      if (it) {
        if (!it.el.paused) it.el.pause();
        mediaPool.setGain(it, 0);
      } else if (forward && clip.start > frame && clip.start - frame <= 2 * p.fps * rate && clipEnd(clip) > frame) {
        // Vorwärmen: Element 2 s (bei höherem Tempo entsprechend früher) vor Clip-Beginn anlegen
        mediaPool.acquire(clip.id, clip.assetId, sourceFrame(clip, 0) / p.fps, clip.trackId);
      }
    }
    return ready;
  }

  /* -------------------------------------------------------------- Export */

  captureCanvasStream(fps: number): MediaStream {
    if (!this.canvas) throw new Error('Preview-Canvas nicht verfügbar');
    return this.canvas.captureStream(fps);
  }
}

export const engine = new PlaybackEngine();

(globalThis as Record<string, unknown>).__nleFrameCache = {
  stats: () => ({ size: engine.frameCache.size, bytes: engine.frameCache.bytes, hits: engine.frameCache.hits, misses: engine.frameCache.misses }),
  clear: () => engine.invalidateCache(),
  enable: (on: boolean) => ((engine.cacheEnabled = on), engine.invalidateCache()),
};
(globalThis as Record<string, unknown>).__nlePlayback = { clockSource: () => engine.clockSource };
