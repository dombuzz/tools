/**
 * Wiedergabe des Quellmonitors. Eigenes <video>-Element (ohne WebAudio-Kette der Timeline; Ton direkt über das
 * Element), gebündelte Seeks wie beim Scrubbing der Timeline: ein laufender Seek wird nicht gestapelt, sondern
 * der letzte Zielwert nachgezogen. Zeitbasis sind ganze Frames bei Projekt-fps.
 */
import { useProject } from '../store/projectStore';
import { useTransport } from '../store/transportStore';
import { useSourceViewer } from '../store/sourceViewerStore';
import { assetDurationFrames } from '../model/ops';
import { engine } from './playback';
import { getRuntime } from './mediaRegistry';

const SEEK_TIMEOUT_MS = 1500;
export const SOURCE_RATES = [1, 2, 4];

class SourcePlayer {
  private el: HTMLVideoElement | null = null;
  private raf = 0;
  private seekAt = 0;
  private pending: number | null = null;
  private lastWall = 0;
  private loadedAsset: string | null = null;
  private initialized = false;

  private get fps() {
    return useProject.getState().project.fps;
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;
    // Läuft die Timeline los, verstummt der Quellmonitor (nie beides gleichzeitig)
    useTransport.subscribe((s, prev) => {
      if (s.playing && !prev.playing) this.pause();
    });
    // Medium aus dem Projekt entfernt → Anzeige und Markierungen verwerfen
    useProject.subscribe((s) => {
      const id = useSourceViewer.getState().activeAssetId;
      if (id && !s.project.assets[id]) {
        this.pause();
        useSourceViewer.getState().forgetAsset(id);
      }
    });
    // Quellmonitor geschlossen → Wiedergabe anhalten
    useSourceViewer.subscribe((s, prev) => {
      if (!s.open && prev.open) this.pause();
    });
    // Medium gewechselt → laden
    useSourceViewer.subscribe((s, prev) => {
      if (s.activeAssetId !== prev.activeAssetId) this.load();
    });
  }

  /** Das <video>-Element der UI übernehmen (oder null beim Schliessen). */
  bind(el: HTMLVideoElement | null) {
    if (this.el === el) return;
    if (this.el) this.teardown(this.el);
    this.el = el;
    this.loadedAsset = null;
    if (el) {
      el.addEventListener('seeked', this.onSeeked);
      el.preload = 'auto';
      this.load();
    }
  }
  private teardown(el: HTMLVideoElement) {
    el.removeEventListener('seeked', this.onSeeked);
    el.pause();
    cancelAnimationFrame(this.raf);
  }

  /** Anzahl Frames des aktiven Mediums (null bei Bildern / unbekannt) */
  frames(): number | null {
    const id = useSourceViewer.getState().activeAssetId;
    const a = id ? useProject.getState().project.assets[id] : undefined;
    if (!a || a.kind === 'image') return null;
    return assetDurationFrames(a, this.fps) ?? (this.el && Number.isFinite(this.el.duration) ? Math.max(1, Math.round(this.el.duration * this.fps)) : null);
  }

  private load() {
    const st = useSourceViewer.getState();
    const el = this.el;
    this.pause();
    if (!el || !st.activeAssetId || this.loadedAsset === st.activeAssetId) return;
    const a = useProject.getState().project.assets[st.activeAssetId];
    const rt = a ? getRuntime(a.id) : undefined;
    this.loadedAsset = st.activeAssetId;
    if (!a || !rt || a.kind === 'image') {
      el.removeAttribute('src');
      el.load();
      return;
    }
    el.src = rt.url;
    el.currentTime = (st.currentFrame + 0.5) / this.fps;
  }

  private onSeeked = () => {
    const el = this.el;
    if (el && this.pending !== null) {
      const t = this.pending;
      this.pending = null;
      this.seekAt = performance.now();
      el.currentTime = t;
    }
  };

  /** Auf einen Frame springen (gebündelt, zielt auf die Frame-Mitte). */
  seekFrame(frame: number) {
    const total = this.frames();
    const f = Math.max(0, Math.min(Math.round(frame), total !== null ? total - 1 : Math.round(frame)));
    useSourceViewer.getState().setFrame(f);
    const el = this.el;
    if (!el || total === null) return;
    const t = (f + 0.5) / this.fps;
    const now = performance.now();
    if (el.seeking && now - this.seekAt < SEEK_TIMEOUT_MS) this.pending = t;
    else {
      this.pending = null;
      this.seekAt = now;
      el.currentTime = t;
    }
  }

  step(delta: number) {
    this.pause();
    this.seekFrame(useSourceViewer.getState().currentFrame + delta);
  }

  play(rate = 1) {
    const el = this.el;
    const total = this.frames();
    if (!el || total === null) return;
    engine.pause();
    let f = useSourceViewer.getState().currentFrame;
    if (rate > 0 && f >= total - 1) f = 0;
    if (rate < 0 && f <= 0) f = total - 1;
    this.seekFrame(f);
    useSourceViewer.getState().setPlaying(true, rate);
    this.lastWall = performance.now();
    if (rate > 0) {
      el.playbackRate = rate;
      void el.play().catch(() => this.pause());
    } else el.pause(); // rückwärts: Bild per Seek nachführen, Ton stumm
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.loop);
  }

  /** Halt-Frame (exklusiv) für «In bis Out»; null = Medienende */
  private stopAt: number | null = null;

  /** Markierten Bereich abspielen (Strg+Umschalt+Leertaste) */
  playRange() {
    const { inFrame, outFrame } = useSourceViewer.getState();
    this.seekFrame(inFrame ?? 0);
    this.play(1);
    this.stopAt = outFrame;
  }

  pause() {
    this.stopAt = null;
    cancelAnimationFrame(this.raf);
    this.el?.pause();
    if (useSourceViewer.getState().isPlaying) useSourceViewer.getState().setPlaying(false, 1);
  }

  toggle() {
    if (useSourceViewer.getState().isPlaying) this.pause();
    else this.play(1);
  }

  /** J / K / L wie in der Timeline: Gegenrichtung schaltet zuerst auf 1x um, gleiche Richtung 1x → 2x → 4x. */
  shuttle(dir: 'J' | 'K' | 'L') {
    if (dir === 'K') return this.pause();
    const sign = dir === 'L' ? 1 : -1;
    const { isPlaying, rate } = useSourceViewer.getState();
    if (!isPlaying || Math.sign(rate) !== sign) return this.play(sign);
    const next = Math.min(4, Math.max(1, Math.abs(rate) * 2));
    this.play(sign * next);
  }

  /** Position der Rückwärts-Wiedergabe in Frames */
  private pos = 0;

  private loop = (now: number) => {
    const st = useSourceViewer.getState();
    const el = this.el;
    const total = this.frames();
    if (!st.isPlaying || !el || total === null) return;
    const dt = now - this.lastWall;
    this.lastWall = now;
    if (st.rate > 0) {
      const f = Math.min(total - 1, Math.floor(el.currentTime * this.fps));
      if (f !== st.currentFrame) st.setFrame(f);
      if (this.stopAt !== null && f >= this.stopAt - 1) {
        const at = this.stopAt - 1;
        this.pause();
        return this.seekFrame(at);
      }
      if (el.ended || f >= total - 1) return this.pause();
    } else {
      // Mit Nachkommastellen weiterzählen: pro Bildtakt vergeht oft weniger als ein halber Frame
      if (Math.round(this.pos) !== st.currentFrame) this.pos = st.currentFrame;
      const f = (this.pos -= (dt / 1000) * this.fps * Math.abs(st.rate));
      this.seekFrame(Math.round(f));
      if (f <= 0) return this.pause();
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  /** Aktuelles Quellbild in Originalgrösse (Video) als Datei */
  async captureFrame(type: 'image/png' | 'image/jpeg'): Promise<Blob> {
    this.pause();
    const st = useSourceViewer.getState();
    const id = st.activeAssetId;
    const rt = id ? getRuntime(id) : undefined;
    const src: CanvasImageSource | null = rt?.image ?? this.el;
    const [w, h] = rt?.image ? [rt.image.naturalWidth, rt.image.naturalHeight] : [this.el?.videoWidth ?? 0, this.el?.videoHeight ?? 0];
    if (!src || !w || !h) throw new Error('Im Quellmonitor ist kein Bild geöffnet');
    const t0 = performance.now();
    while (this.el && !rt?.image && (this.el.seeking || this.el.readyState < 2) && performance.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 30));
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    cv.getContext('2d')!.drawImage(src, 0, 0, w, h);
    return new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('Bild konnte nicht erzeugt werden'))), type, 0.95));
  }
}

export const sourcePlayer = new SourcePlayer();
