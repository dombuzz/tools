/**
 * Offline-Videoquellen für den Export. Pro Videoebene gibt es eine `ClipSource`, die für jeden Ausgabe-Frame
 * das passende Quellbild liefert – unabhängig von Echtzeit und Tab-Sichtbarkeit.
 *
 *  1. DecoderClipSource (schnell): mediabunny demuxt die Datei (MP4/MOV/WebM/MKV), ein WebCodecs-VideoDecoder
 *     dekodiert SEQUENTIELL. Aufeinanderfolgende Frames kosten nur einen Decoder-Schritt; ein Neustart (Seek)
 *     passiert nur bei Rückwärts- oder weiten Vorwärtssprüngen. Dieser Pfad macht den Export schneller als Echtzeit.
 *  2. ElementClipSource (Fallback): verstecktes <video> mit Seek pro Frame. Funktioniert mit allem, was der Browser
 *     abspielen kann, kostet aber ~50 ms pro Seek (Chrome flusht bei jedem Seek die Pipeline).
 * Die Auswahl erfolgt pro Clip; fällt der Decoder-Pfad mitten im Export aus, wird für diesen Clip auf (2) gewechselt.
 */
import { releaseGlCompositor } from '../engine/gl/glCompositor';
import type { FrameState } from '../engine/evaluate';
import type { ImageSource, MediaAccess, VideoSource } from '../engine/compositor';
import { getRuntime } from '../engine/mediaRegistry';
import { useProject } from '../store/projectStore';

const LOAD_TIMEOUT_MS = 20_000;
const SEEK_TIMEOUT_MS = 10_000;
/** Elemente, die so viele Ausgabe-Frames ungenutzt blieben, werden freigegeben */
const EVICT_AFTER_FRAMES = 150;
const MAX_SOURCES = 8;
/** Rückwärtslauf: so viele Frames je Dekodierdurchgang zwischenspeichern (ein Durchgang beginnt am Keyframe davor) */
const REVERSE_BANK_FRAMES = 12;
/** Vorwärtssprünge grösser als dies (Sekunden) starten den Decoder neu, statt alle Zwischenframes zu dekodieren */
const RESTART_JUMP_S = 3;

interface ClipSource {
  readonly kind: 'decoder' | 'element';
  /** Positioniert die Quelle auf Zeit `t` (Sekunden im Quellmedium) und wartet, bis das Bild bereit ist */
  seek(t: number): Promise<void>;
  view(): VideoSource | null;
  dispose(): void;
}

/* ------------------------------------------------------------- Decoder-Pfad */

type MB = typeof import('mediabunny');
type Sample = import('mediabunny').VideoSample;

class DecoderClipSource implements ClipSource {
  readonly kind = 'decoder' as const;
  private cur: Sample | null = null;
  private peek: Sample | null = null;
  private gen: AsyncGenerator<Sample, void, unknown> | null = null;
  private sink: import('mediabunny').VideoSampleSink;
  /** Rückwärts-Puffer: bereits dekodierte Frames [ts, end) als Kopien */
  private bank: { ts: number; end: number; cv: OffscreenCanvas }[] = [];
  private shown: OffscreenCanvas | null = null;

  private constructor(
    private input: import('mediabunny').Input,
    track: import('mediabunny').InputVideoTrack,
    mb: MB,
  ) {
    this.sink = new mb.VideoSampleSink(track);
  }

  /** null, wenn Format/Codec nicht gelesen oder nicht dekodiert werden kann (-> Element-Fallback) */
  static async open(file: Blob): Promise<DecoderClipSource | null> {
    if (typeof VideoDecoder === 'undefined') return null;
    const mb = await import('mediabunny');
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) {
        input.dispose();
        return null;
      }
      return new DecoderClipSource(input, track, mb);
    } catch {
      input.dispose();
      return null;
    }
  }

  private releaseSamples() {
    this.cur?.close();
    this.peek?.close();
    this.cur = this.peek = null;
  }

  private async restart(t: number) {
    this.releaseSamples();
    await this.gen?.return();
    this.gen = this.sink.samples(Math.max(0, t));
  }

  /** Zieht Frames nach, bis `cur` der letzte Frame mit Zeitstempel <= t ist (`peek` = nächster Frame). */
  private async advance(t: number) {
    const EPS = 1e-6;
    for (;;) {
      if (!this.peek) {
        const r = await this.gen!.next();
        if (r.done) return; // Ende der Quelle: letztes Bild halten
        this.peek = r.value;
      }
      if (this.peek.timestamp <= t + EPS) {
        this.cur?.close();
        this.cur = this.peek;
        this.peek = null;
      } else return;
    }
  }

  /**
   * Rückwärts springen ist bei Inter-Frame-Codecs teuer: jeder Frame verlangt Dekodieren ab dem Keyframe davor.
   * Deshalb holt ein Durchgang gleich REVERSE_BANK_FRAMES Frames (bis `t`) in den Puffer; die folgenden
   * Rückwärtsschritte kommen daraus. Das ist bei Rückwärts-Clips bis zu so viel schneller wie der Puffer gross ist.
   */
  private async fillBank(t: number, frameDur: number) {
    const EPS = 1e-6;
    this.bank = [];
    this.shown = null;
    this.releaseSamples();
    await this.gen?.return();
    this.gen = null; // spätere Vorwärtssprünge starten den Decoder neu
    const from = Math.max(0, t - (REVERSE_BANK_FRAMES - 1) * frameDur);
    const gen = this.sink.samples(from);
    try {
      for await (const s of gen) {
        if (s.timestamp > t + EPS) {
          s.close();
          break;
        }
        const w = s.displayWidth;
        const h = s.displayHeight;
        const cv = new OffscreenCanvas(w, h);
        s.draw(cv.getContext('2d') as unknown as Parameters<Sample['draw']>[0], 0, 0, w, h);
        this.bank.push({ ts: s.timestamp, end: s.timestamp + (s.duration || frameDur), cv });
        s.close();
        if (this.bank.length > REVERSE_BANK_FRAMES) this.bank.shift();
      }
    } finally {
      await gen.return();
    }
    this.shown = this.bank.find((b) => t >= b.ts - EPS && t < b.end - EPS)?.cv ?? this.bank[this.bank.length - 1]?.cv ?? null;
  }

  async seek(t: number): Promise<void> {
    const EPS = 1e-6;
    const hit = this.bank.find((b) => t >= b.ts - EPS && t < b.end - EPS);
    if (hit) {
      this.shown = hit.cv;
      return;
    }
    const first = this.bank[0];
    const backward = (this.cur && t < this.cur.timestamp - EPS) || (first && t < first.ts - EPS);
    if (backward) {
      await this.fillBank(t, this.cur?.duration || (first ? first.end - first.ts : 0) || 0.04);
      if (this.shown) return;
    }
    this.bank = [];
    this.shown = null;
    const c = this.cur;
    const covered = c && t >= c.timestamp - 1e-6 && (!this.peek || t < this.peek.timestamp - 1e-6);
    if (covered) return; // gleiches Bild (z. B. Wiederholung bei fps-Wandlung oder gehaltener Partner)
    if (!this.gen || !c || t < c.timestamp - 1e-6 || t > c.timestamp + RESTART_JUMP_S) await this.restart(t);
    await this.advance(t);
    if (!this.cur) {
      // Der Iterator begann hinter t: das Bild, das t überdeckt, gezielt holen (Zufallszugriff)
      this.cur = await this.sink.getSample(t);
    }
  }

  view(): VideoSource | null {
    const cv = this.shown;
    if (cv) return { w: cv.width, h: cv.height, ready: true, draw: (ctx, dx, dy, dw, dh) => ctx.drawImage(cv, dx, dy, dw, dh), image: cv };
    const s = this.cur;
    if (!s) return null;
    return { w: s.displayWidth, h: s.displayHeight, ready: true, draw: (ctx, dx, dy, dw, dh) => s.draw(ctx, dx, dy, dw, dh) };
  }

  dispose() {
    this.releaseSamples();
    this.bank = [];
    this.shown = null;
    void this.gen?.return();
    this.gen = null;
    this.input.dispose();
  }
}

/* ------------------------------------------------------------ Element-Pfad */

function once(el: HTMLElement, ok: string, bad: string | null, ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      clearTimeout(t);
      el.removeEventListener(ok, onOk);
      if (bad) el.removeEventListener(bad, onBad);
      signal.removeEventListener('abort', onAbort);
      resolve(v);
    };
    const onOk = () => done(true);
    const onBad = () => done(false);
    const onAbort = () => done(false);
    const t = setTimeout(() => done(false), ms);
    el.addEventListener(ok, onOk, { once: true });
    if (bad) el.addEventListener(bad, onBad, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

class ElementClipSource implements ClipSource {
  readonly kind = 'element' as const;
  private el: HTMLVideoElement;
  private loaded: Promise<boolean>;
  private ok = true;

  constructor(url: string, private signal: AbortSignal) {
    this.el = document.createElement('video');
    this.el.muted = true;
    this.el.playsInline = true;
    this.el.preload = 'auto';
    this.el.src = url;
    this.loaded = once(this.el, 'loadeddata', 'error', LOAD_TIMEOUT_MS, signal);
  }

  async seek(target: number): Promise<void> {
    const el = this.el;
    if (!(await this.loaded)) {
      this.signal.throwIfAborted();
      this.ok = false;
      throw new Error('Video konnte nicht geladen werden');
    }
    const t = Math.max(0, Number.isFinite(el.duration) ? Math.min(target, el.duration - 0.001) : target);
    if (Math.abs(el.currentTime - t) < 1e-4 && el.readyState >= 2) return; // gehaltenes/identisches Bild
    const seeked = once(el, 'seeked', null, SEEK_TIMEOUT_MS, this.signal);
    el.currentTime = t;
    if (!(await seeked)) {
      this.signal.throwIfAborted();
      this.ok = false;
      throw new Error(`Video-Seek überschritt ${SEEK_TIMEOUT_MS / 1000} s`);
    }
  }

  view(): VideoSource | null {
    const el = this.el;
    if (!this.ok || el.videoWidth === 0) return null;
    return { w: el.videoWidth, h: el.videoHeight, ready: el.readyState >= 2, draw: (ctx, dx, dy, dw, dh) => ctx.drawImage(el, dx, dy, dw, dh), image: el, version: `${el.currentTime}|${el.videoWidth}` };
  }

  dispose() {
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
  }
}

/* ----------------------------------------------------------------- Manager */

interface Entry {
  src: ClipSource;
  assetId: string;
  lastUsed: number;
}

export class ExportVideoSources implements MediaAccess {
  /** eigener WebGL-Kontext für den Export (getrennt von der Vorschau) */
  readonly glScope = 'export';
  private entries = new Map<string, Entry>();
  /** Assets, für die der Decoder-Pfad nicht möglich war (Format/Codec) */
  private noDecoder = new Set<string>();
  /** Clips, deren Quelle nicht geladen/gesucht werden konnte (offline, defekt) – erscheinen schwarz */
  readonly failed = new Set<string>();
  /** Zähler für die Diagnose: wie viele Clips laufen über welchen Pfad */
  readonly paths = { decoder: 0, element: 0 };

  constructor(
    private fps: number,
    private signal: AbortSignal,
    /** false erzwingt den Element-Pfad (Test/Diagnose) */
    private useDecoder = true,
  ) {}

  private async entryFor(clipId: string, assetId: string, tick: number): Promise<Entry | null> {
    let e = this.entries.get(clipId);
    if (e && e.assetId === assetId) {
      e.lastUsed = tick;
      return e;
    }
    const rt = getRuntime(assetId);
    if (!rt) return null;
    let src: ClipSource | null = null;
    if (this.useDecoder && !this.noDecoder.has(assetId)) {
      try {
        src = await DecoderClipSource.open(rt.file);
      } catch {
        src = null;
      }
      if (!src) this.noDecoder.add(assetId);
    }
    src ??= new ElementClipSource(rt.url, this.signal);
    this.paths[src.kind]++;
    e = { src, assetId, lastUsed: tick };
    this.entries.set(clipId, e);
    return e;
  }

  /** Positioniert alle Videoebenen des Frames auf ihre Quellzeit. */
  async prepare(state: FrameState, tick: number): Promise<void> {
    const jobs: Promise<void>[] = [];
    for (const L of state.visual) {
      if (L.kind !== 'video' || !L.assetId) continue;
      jobs.push(this.seek(L.clipId, L.assetId, L.srcSeconds + 0.5 / this.fps, tick));
    }
    await Promise.all(jobs);
    this.evict(tick);
  }

  private async seek(clipId: string, assetId: string, target: number, tick: number): Promise<void> {
    if (this.failed.has(clipId)) return;
    const e = await this.entryFor(clipId, assetId, tick);
    if (!e) {
      this.failed.add(clipId);
      return;
    }
    try {
      await e.src.seek(target);
    } catch (err) {
      this.signal.throwIfAborted();
      if (e.src.kind === 'decoder') {
        // Decoder-Pfad fiel aus (z. B. defektes Paket) -> für diesen Clip auf den Element-Pfad wechseln
        e.src.dispose();
        const rt = getRuntime(assetId);
        if (!rt) return void this.failed.add(clipId);
        e.src = new ElementClipSource(rt.url, this.signal);
        this.paths.element++;
        try {
          await e.src.seek(target);
          return;
        } catch {
          /* fällt unten in failed */
        }
      }
      this.failed.add(clipId);
      void err;
    }
  }

  private evict(tick: number) {
    const drop = (id: string, e: Entry) => {
      e.src.dispose();
      this.entries.delete(id);
    };
    for (const [id, e] of this.entries) if (tick - e.lastUsed > EVICT_AFTER_FRAMES) drop(id, e);
    while (this.entries.size > MAX_SOURCES) {
      let oldest: [string, Entry] | null = null;
      for (const kv of this.entries) if (!oldest || kv[1].lastUsed < oldest[1].lastUsed) oldest = kv;
      if (!oldest || oldest[1].lastUsed === tick) break;
      drop(...oldest);
    }
  }

  /* ---- MediaAccess (für den Compositor) ---- */
  video(clipId: string): VideoSource | null {
    return this.failed.has(clipId) ? null : (this.entries.get(clipId)?.src.view() ?? null);
  }
  image(assetId: string): ImageSource | null {
    const rt = getRuntime(assetId);
    if (!rt?.image) return null;
    const a = useProject.getState().project.assets[assetId];
    return { src: rt.image, w: a?.width || rt.image.naturalWidth || 1280, h: a?.height || rt.image.naturalHeight || 720 };
  }

  dispose() {
    releaseGlCompositor('export');
    for (const e of this.entries.values()) e.src.dispose();
    this.entries.clear();
  }
}
