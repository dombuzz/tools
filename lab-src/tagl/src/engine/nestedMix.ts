/**
 * Ton verschachtelter Sequenzen. Eine innere Sequenz wird so gemischt, wie ihr eigener Export klingt (Clips, Kanalzüge, Automation, Busse,
 * Master mit Limiter), und dient der äusseren dann als Quelle wie ein Medium. Wiedergabe und Export lesen denselben `NestedMix`:
 * Beide spielen also dieselben Samples, mit Tempo, Rückwärtslauf, Blenden und Kanalzug der äusseren darüber.
 *
 * Die 12 ms, um die eine Mischkette verzögert (Kompressor-Platz und Limiter), schneidet `renderAudioMix` auf jeder Stufe weg. Bild und Ton
 * bleiben darum auch mehrfach verschachtelt auf das Sample beieinander.
 *
 * Gerechnet wird in Stücken fester Länge (madeAudio.ts). Jedes beginnt so weit vorher, dass Echo, Hall und Kompressoren wie bei durchgehendem
 * Rechnen klingen. Fertige Stücke bleiben liegen, bis sich am Ton der Sequenz etwas ändert; ein neuer Titel darin rechnet nichts neu.
 */
import { AUDIO_CHANNELS, planAudioMix, renderAudioMix } from '../export/audioRender';
import { hasAudio } from '../model/audioMix';
import { heldSource, holdId, sequenceOfMix } from '../model/clipKinds';
import { isCompressing } from '../model/compressor';
import { projectDuration } from '../model/ops';
import { hasSound } from '../model/sound';
import { viewOf } from '../model/tabs';
import type { Project } from '../model/types';
import { create } from 'zustand';
import { audioReader, type AudioReader } from './audioSources';
import { MadeAudio } from './madeAudio';
import { ensurePeaks, getRuntime, useRuntimeVersion } from './mediaRegistry';
import { pitchHold } from './pitchHold';
import type { Peaks } from './waveform';

/** Länge eines Stücks in Sekunden: kurz genug, dass die Wiedergabe nicht lange auf das erste wartet */
const CHUNK_S = 5;
/** So viele Rückstellzeiten eines Kompressors vorher beginnen; danach ist vom Anfang nichts mehr zu merken */
const RELEASES = 8;
/** Auflösung der Wellenform */
const PEAKS_PER_S = 100;

export class NestedMix extends MadeAudio {
  readonly channels = AUDIO_CHANNELS;
  readonly warnings = new Set<string>();
  /** Länge der Sequenz in Bildern */
  private readonly frames: number;
  private readonly perChunk: number;
  /** Vorlauf in Sekunden, damit Kompressoren und Limiter eingeschwungen sind */
  private readonly settle: number;

  constructor(readonly view: Project, readonly key: string) {
    super();
    this.frames = projectDuration(view);
    this.perChunk = Math.max(1, Math.round(CHUNK_S * view.fps));
    this.settle = Math.max(1, ...view.tracks.map((t) => (hasAudio(t) && isCompressing(t.compressor) ? RELEASES * t.compressor!.release : 0)));
  }

  /** Sample, auf dem ein Bild beginnt */
  private at = (frame: number) => Math.round((Math.min(frame, this.frames) / this.view.fps) * this.sampleRate);
  /** Länge in Samples */
  get length() {
    return this.at(this.frames);
  }

  protected first = (n: number) => this.at(n * this.perChunk);
  protected async make(n: number): Promise<Float32Array[]> {
    const from = n * this.perChunk;
    const size = this.first(n + 1) - this.first(n);
    // Ein Bild mehr als nötig: Die Pegel laufen von Bildmitte zu Bildmitte, der letzte halbe Schritt braucht das nächste
    const plan = planAudioMix(this.view, Math.min(this.perChunk + 1, this.frames - from), undefined, from, this.settle);
    const mix = await renderAudioMix(this.view, plan, new AbortController().signal, undefined, { ranges: true, shift: from / this.view.fps - this.at(from) / this.sampleRate });
    for (const w of mix.warnings) this.warnings.add(w);
    return Array.from({ length: this.channels }, (_, c) => mix.channels?.[c].slice(0, size) ?? new Float32Array(size)); // ohne den Vorlauf ablegen
  }

  /** Spitzenwerte für die Wellenform, sobald sie gerechnet sind */
  peaks: Peaks | null = null;
  private drawing = false;
  /** Wellenform im Hintergrund rechnen; hört auf, wenn es inzwischen eine neuere Fassung gibt */
  async ensurePeaks(): Promise<void> {
    if (this.peaks || this.drawing) return;
    this.drawing = true;
    const bucket = this.sampleRate / PEAKS_PER_S;
    const data = new Float32Array(Math.ceil(this.length / bucket));
    let i = 0;
    for await (const part of this.stream(0)) {
      if (![...recent.values()].some((list) => list[0] === this)) return void (this.drawing = false);
      for (const d of part) for (let k = 0; k < d.length; k++) {
        const v = Math.abs(d[k]);
        const b = ((i + k) / bucket) | 0;
        if (v > data[b]) data[b] = v;
      }
      i += part[0].length;
      await new Promise((r) => setTimeout(r, 0)); // Oberfläche nicht blockieren
    }
    this.peaks = { data, perSec: PEAKS_PER_S };
    useMixPeaks.setState((s) => ({ v: s.v + 1 }));
  }

  protected chunkOf(i: number): number {
    let n = Math.floor(((i / this.sampleRate) * this.view.fps) / this.perChunk);
    while (n > 0 && i < this.first(n)) n--;
    while (i >= this.first(n + 1) && (n + 1) * this.perChunk < this.frames) n++;
    return n;
  }
}

/** Alles, woran der Ton einer Sequenz hängt, samt dem, was in ihr steckt */
function soundOf(view: Project): unknown[] {
  const tracks = view.tracks.filter(hasAudio).map(({ id, kind, muted, solo, gain, gainKeyframes, pan, eq, compressor, sends }) => ({ id, kind, muted, solo, gain, gainKeyframes, pan, eq, compressor, sends }));
  const clips = Object.values(view.clips).filter(hasSound);
  const inner = new Set(clips.flatMap((c) => (c.kind === 'sequence' ? [c.sequenceId] : [])));
  return [
    view.fps, projectDuration(view), view.master, view.buses, tracks,
    clips.map((c) => ({ ...c, name: undefined, role: undefined, link: undefined, group: undefined, transform: undefined })),
    [...new Set(clips.flatMap((c) => ('assetId' in c ? [c.assetId] : [])))].map((id) => [id, getRuntime(id)?.url, view.assets[id]?.duration]),
    [...inner].map((id) => {
      const v = viewOf(view, id);
      return v && soundOf(v);
    }),
  ];
}

/** Zuletzt gebrauchte Fassungen je Sequenz, die neueste zuerst: Nach Undo und Redo ist der Ton gleich wieder da */
const recent = new Map<string, NestedMix[]>();
const MAX_RECENT = 5;
/** Solange die übrigen Sequenzen und die Medien dieselben sind, nicht neu vergleichen: Beim Schneiden in der äusseren ändert sich hier nichts */
const known = new WeakMap<object, { assets: Project['assets']; media: number; mixes: Map<string, NestedMix | null> }>();

/** Fertiger Mix einer Sequenz, wie sie im Projekt `p` steht; null, wenn es sie nicht gibt */
export function nestedMix(p: Project, sequenceId: string): NestedMix | null {
  if (!p.sequences) return null;
  const media = useRuntimeVersion.getState().v;
  let memo = known.get(p.sequences);
  if (memo?.media !== media || memo.assets !== p.assets) known.set(p.sequences, (memo = { assets: p.assets, media, mixes: new Map() }));
  const have = memo.mixes.get(sequenceId);
  if (have !== undefined) return have;
  const view = viewOf(p, sequenceId);
  const key = view && JSON.stringify(soundOf(view));
  const list = recent.get(sequenceId) ?? [];
  const mix = view && (list.find((x) => x.key === key) ?? new NestedMix(view, key!));
  if (mix) recent.set(sequenceId, [mix, ...list.filter((x) => x !== mix)].slice(0, MAX_RECENT));
  memo.mixes.set(sequenceId, mix);
  return mix;
}

/** Zählt hoch, wenn die Wellenform einer verschachtelten Sequenz fertig ist */
export const useMixPeaks = create<{ v: number }>()(() => ({ v: 0 }));
/** Wellenform einer Tonquelle, soweit sie schon da ist */
export function peaksFor(p: Project, assetId: string): Peaks | null {
  const id = sequenceOfMix(assetId);
  return (id === null ? getRuntime(assetId)?.peaks : nestedMix(p, id)?.peaks) ?? null;
}
/** … und dafür sorgen, dass sie entsteht */
export function makePeaks(p: Project, assetId: string): void {
  const id = sequenceOfMix(assetId);
  void (id === null ? ensurePeaks(assetId) : nestedMix(p, id)?.ensurePeaks().catch(() => {}));
}

/** Leser für eine Tonquelle: Medium, verschachtelte Sequenz (`mixId`) oder eines davon mit gehaltener Tonhöhe (`holdId`) */
export async function sourceReader(p: Project, assetId: string): Promise<AudioReader | null> {
  const held = heldSource(assetId);
  if (held) {
    const inner = await sourceReader(p, held.source);
    return inner && pitchHold(inner, held.speed);
  }
  const id = sequenceOfMix(assetId);
  return id === null ? audioReader(assetId) : nestedMix(p, id);
}
/** Kennung des Inhalts einer Tonquelle: ändert sich, wenn sich der Mix einer verschachtelten Sequenz ändert */
export function sourceVersion(p: Project, assetId: string): string {
  const { source, speed } = heldSource(assetId) ?? { source: assetId, speed: 0 };
  const id = sequenceOfMix(source);
  const version = id === null ? source : (nestedMix(p, id)?.id ?? source);
  return speed ? holdId(version, speed) : version;
}
