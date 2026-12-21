/**
 * Audio-Graph + Medienpool.
 * Jeder Video-/Audio-Clip bekommt EIN verstecktes <video>-Element (ein Element pro Clip, damit
 * mehrere Clips derselben Quelle parallel an unterschiedlichen Positionen laufen können). Das Element
 * geht über MediaElementSource -> GainNode -> Master. Der Master hat zwei Abgriffe:
 *   - Monitor (Lautsprecher, abschaltbar während des Exports)
 *   - MediaStreamDestination (für den MediaRecorder-Export)
 */
import type { Project } from '../model/types';
import { channelMixOf, hasAudio, masterGainOf } from '../model/audioMix';
import { getRuntime } from './mediaRegistry';
import { applyChannelMix, createMasterBus, createTrackChannel, type MasterBus, type MeterTap, type TrackChannel } from './dsp';

/**
 * Live-Graph:
 *   Clip (<video> → MediaElementSource → Clip-Gain) → Kanalzug der Spur (EQ → Pan → Spur-Gain, engine/dsp.ts)
 *   → Master-Bus (Master-Gain → Limiter) → Monitor-Pegel → Lautsprecher
 *                                         └→ MediaStreamDestination (MediaRecorder-Export)
 * Derselbe Kanalzug-/Master-Aufbau wird im Offline-Export verwendet (export/audioRender.ts).
 */
class AudioGraph {
  private _ctx: AudioContext | null = null;
  bus!: MasterBus;
  /** Monitor-Lautstärke (Regler in der Transportleiste) – wirkt NICHT auf den Export */
  private monitorVol!: GainNode;
  monitor!: GainNode;
  exportDest!: MediaStreamAudioDestinationNode;
  private channels = new Map<string, TrackChannel>();
  private project: Project | null = null;

  get ctx(): AudioContext {
    if (!this._ctx) {
      const AC: typeof AudioContext = window.AudioContext ?? (window as any).webkitAudioContext;
      const ctx = new AC();
      this.monitorVol = ctx.createGain();
      this.monitor = ctx.createGain();
      this.exportDest = ctx.createMediaStreamDestination();
      this.bus = createMasterBus(ctx, this.monitorVol, { meter: true });
      this.monitorVol.connect(this.monitor);
      this.monitor.connect(ctx.destination);
      this.bus.out.connect(this.exportDest);
      this._ctx = ctx;
      if (this.project) this.syncMix(this.project, false);
    }
    return this._ctx;
  }

  get hasContext() {
    return !!this._ctx;
  }

  resume() {
    const c = this.ctx;
    if (c.state === 'suspended') void c.resume();
  }
  /** Monitor-Lautstärke (nur Lautsprecher) */
  setMasterVolume(v: number) {
    void this.ctx;
    this.monitorVol.gain.value = v;
  }
  setMonitor(on: boolean) {
    void this.ctx;
    this.monitor.gain.value = on ? 1 : 0;
  }
  get exportStream(): MediaStream {
    void this.ctx;
    return this.exportDest.stream;
  }

  /** Kanalzug einer Spur (wird bei Bedarf angelegt). */
  channelFor(trackId: string): TrackChannel {
    const ctx = this.ctx;
    let ch = this.channels.get(trackId);
    if (!ch) {
      ch = createTrackChannel(ctx, this.bus.input, { meter: true });
      this.channels.set(trackId, ch);
      const t = this.project?.tracks.find((x) => x.id === trackId);
      if (t && this.project) applyChannelMix(ch, channelMixOf(this.project, t), ctx, false);
    }
    return ch;
  }

  /** Gleicht Kanalzüge und Master mit dem Projekt ab (Pan, EQ, Spur-Gain inkl. Mute/Solo, Master-Pegel). */
  syncMix(p: Project, smooth = true) {
    this.project = p;
    if (!this._ctx) return;
    const ctx = this._ctx;
    const ids = new Set<string>();
    for (const t of p.tracks) {
      if (!hasAudio(t)) continue;
      ids.add(t.id);
      applyChannelMix(this.channelFor(t.id), channelMixOf(p, t), ctx, smooth);
    }
    for (const [id, ch] of [...this.channels]) {
      if (ids.has(id)) continue;
      ch.dispose();
      this.channels.delete(id);
    }
    const g = masterGainOf(p);
    if (smooth) this.bus.input.gain.setTargetAtTime(g, ctx.currentTime, 0.015);
    else this.bus.input.gain.value = g;
  }

  /** Pegelabgriff einer Spur oder des Masters ('master'); null, solange der Kanal nicht existiert. */
  meterTap(id: string): MeterTap | null {
    if (!this._ctx) return null;
    return id === 'master' ? this.bus.meter : (this.channels.get(id)?.meter ?? null);
  }
}

export const audioGraph = new AudioGraph();

export interface PoolItem {
  /** Zeitpunkt (performance.now) der letzten angeforderten Seek-Operation – für Coalescing */
  seekAt?: number;
  /** Timer, der den Scrub-Tonschnipsel wieder anhält */
  burstTimer?: number;
  clipId: string;
  assetId: string;
  url: string;
  el: HTMLVideoElement;
  gain: GainNode | null;
  source: MediaElementAudioSourceNode | null;
  /** Kanalzug, in den der Clip-Gain gerade speist */
  channel: TrackChannel | null;
  routed?: boolean;
}

class MediaPool {
  private items = new Map<string, PoolItem>();
  onChange: () => void = () => {};

  get(clipId: string): PoolItem | undefined {
    return this.items.get(clipId);
  }

  /** Liefert (und erzeugt bei Bedarf) das Element eines Clips; null, wenn das Asset offline ist. */
  acquire(clipId: string, assetId: string, initialTime = 0, trackId?: string): PoolItem | null {
    const rt = getRuntime(assetId);
    const existing = this.items.get(clipId);
    if (existing && existing.assetId === assetId && existing.url === rt?.url) {
      if (trackId) this.route(existing, trackId);
      return existing;
    }
    if (existing) this.dispose(clipId);
    if (!rt) return null;

    const el = document.createElement('video');
    el.preservesPitch = false; // Tonhöhe folgt dem Tempo – wie im Export (playbackRate des AudioBufferSource)
    el.preload = 'auto';
    el.playsInline = true;
    el.src = rt.url;
    el.currentTime = initialTime;
    const notify = () => this.onChange();
    el.addEventListener('seeked', notify);
    el.addEventListener('loadeddata', notify);

    let gain: GainNode | null = null;
    let source: MediaElementAudioSourceNode | null = null;
    try {
      const ctx = audioGraph.ctx;
      source = ctx.createMediaElementSource(el);
      gain = ctx.createGain();
      gain.gain.value = 0;
      source.connect(gain);
    } catch {
      /* Fallback: el.volume */
    }
    const item: PoolItem = { clipId, assetId, url: rt.url, el, gain, source, channel: null };
    this.items.set(clipId, item);
    this.route(item, trackId);
    return item;
  }

  /** Hängt den Clip-Gain in den Kanalzug seiner (aktuellen) Spur; ohne Spur direkt in den Master-Bus. */
  route(it: PoolItem, trackId?: string) {
    if (!it.gain) return;
    const target = trackId ? audioGraph.channelFor(trackId) : null;
    if (target === it.channel && it.channel !== null) return;
    if (!target && it.channel === null && it.routed) return;
    try {
      it.gain.disconnect();
    } catch {
      /* noch nicht verbunden */
    }
    it.gain.connect(target ? target.input : audioGraph.bus.input);
    it.channel = target;
    it.routed = true;
  }

  setGain(it: PoolItem, g: number) {
    if (it.gain) it.gain.gain.setTargetAtTime(g, audioGraph.ctx.currentTime, 0.008);
    else it.el.volume = Math.max(0, Math.min(1, g));
  }

  dispose(clipId: string) {
    const it = this.items.get(clipId);
    if (!it) return;
    it.el.pause();
    it.el.removeAttribute('src');
    it.el.load();
    try {
      it.source?.disconnect();
      it.gain?.disconnect();
    } catch {
      /* bereits getrennt */
    }
    this.items.delete(clipId);
  }

  pauseAll() {
    for (const it of this.items.values()) if (!it.el.paused) it.el.pause();
  }

  /** Entfernt Elemente gelöschter Clips. */
  gc(p: Project) {
    for (const id of [...this.items.keys()]) {
      const c = p.clips[id];
      if (!c || (c.kind !== 'video' && c.kind !== 'audio')) this.dispose(id);
    }
  }

  /** Nach Relink: Elemente verwerfen, deren URL nicht mehr zur Registry passt. */
  refreshAssets() {
    for (const [id, it] of [...this.items]) if (getRuntime(it.assetId)?.url !== it.url) this.dispose(id);
  }

  disposeAll() {
    for (const id of [...this.items.keys()]) this.dispose(id);
  }
}

export const mediaPool = new MediaPool();
