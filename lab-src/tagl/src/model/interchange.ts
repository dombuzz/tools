/**
 * Austauschformate (rein): CMX3600-EDL und OpenTimelineIO (JSON). Nur Export.
 *
 * EDL ist spurweise (eine Datei je Spur, ein Kanalpaar): Reel-Namen sind auf 8 Zeichen gekürzte, eindeutige
 * Dateinamen; Record-Timecode beginnt bei `startHour` (Standard 01:00:00:00, Schnittplatz-Konvention).
 * Nicht übertragen: deaktivierte Clips, verschachtelte Sequenzen, Titel, Untertitel, Einstellungsebenen, Keyframes, Effekte, Blend-Modi, Lautstärke.
 * Tempo wird als M2-Zeile (negativ = rückwärts) geschrieben, Überblendungen als `D`-Ereignis.
 */
import type { Asset, Clip, MediaClip, Project, Track, Transition, TransitionKind } from './types';
import { clipEnd } from './ops';
import { clipReverse, clipSpeed } from './clipTime';
import { titleOf } from './tabs';
import { framesToTimecode } from './timecode';
import { isVisualTrack } from './tracks';
import { headFrames, isGpu, isOverlap, tailFrames } from './transitions';

export type EdlTrackKind = 'V' | 'A';

export interface EdlFile {
  trackId: string;
  trackName: string;
  kind: EdlTrackKind;
  filename: string;
  text: string;
  events: number;
  /** Clips, die nicht ausgegeben werden konnten (z. B. Grafik) */
  skipped: number;
}

/** Bildspur (Video/Grafik) oder Tonspur? Grafikspuren nehmen auch Videos auf und zählen darum mit. */
const edlKind = (t: Track): EdlTrackKind | null => (t.kind === 'audio' ? 'A' : isVisualTrack(t.kind) ? 'V' : null);
const isMediaClip = (c: Clip): c is MediaClip => c.kind === 'video' || c.kind === 'audio' || c.kind === 'image';

export function safeFileName(name: string, fallback = 'projekt'): string {
  return name.replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || fallback;
}

/** Eindeutige Reel-Namen (≤ 8 Zeichen, A–Z 0–9 _) je Medium. */
export function reelNames(assets: Record<string, Asset>): Record<string, string> {
  const used = new Set<string>();
  const out: Record<string, string> = {};
  for (const a of Object.values(assets).sort((x, y) => x.id.localeCompare(y.id))) {
    const stem = a.name.replace(/\.[^.]+$/, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'REEL';
    let r = stem.slice(0, 8);
    for (let n = 2; used.has(r); n++) {
      const suf = String(n);
      r = stem.slice(0, 8 - suf.length) + suf;
    }
    used.add(r);
    out[a.id] = r;
  }
  return out;
}

const tc = (frames: number, fps: number) => framesToTimecode(frames, fps);

/** Quellbereich [in, out) in Quellframes eines Clips (Tempo berücksichtigt; rückwärts liegt der Anfang oben). */
export function sourceRange(c: MediaClip): { in: number; out: number } {
  const span = Math.round(c.duration * clipSpeed(c));
  const a = c.kind === 'image' ? 0 : Math.round(c.srcIn);
  return { in: a, out: a + span };
}

/** Übergang zwischen zwei aufeinanderfolgenden Clips, bei dem beide laufen */
const overlapAt = (prev: Clip | null | undefined, c: Clip): Transition | null =>
  c.transitionIn && isOverlap(c.transitionIn.kind) && prev && clipEnd(prev) === c.start ? c.transitionIn : null;
/** wipeLeft → «Wipe Left» */
const effectName = (k: TransitionKind) => k.replace(/^./, (s) => s.toUpperCase()).replace(/([A-Z])/g, ' $1').trim();

/**
 * Eine EDL für eine Spur. `startHour`: Stunde des Record-Starts (0 = 00:00:00:00).
 * Nur Video-/Audio-/Bildclips sind übertragbar; Überblendungen erscheinen am Folgeclip als `D`. Auch die GPU-Übergänge: Ihre Art
 * steht als Kommentar dabei, denn für sie kennt die EDL keinen Code, den alle Programme gleich verstehen.
 */
export function exportEdlForTrack(p: Project, trackId: string, opts: { startHour?: number; title?: string } = {}): EdlFile | null {
  const track = p.tracks.find((t) => t.id === trackId);
  const kind = track && edlKind(track);
  if (!track || !kind) return null;
  const clips = Object.values(p.clips).filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
  const media = clips.filter(isMediaClip).filter((c) => !c.disabled && (kind === 'A' ? c.kind === 'audio' : c.kind !== 'audio'));
  const skipped = clips.length - media.length;
  const fps = Math.round(p.fps);
  const offset = Math.max(0, Math.round(opts.startHour ?? 1)) * 3600 * fps;
  const reels = reelNames(p.assets);
  const title = (opts.title ?? titleOf(p) ?? 'Projekt').toUpperCase().replace(/[^A-Z0-9 _-]/g, '').slice(0, 60) || 'PROJEKT';
  const lines: string[] = [`TITLE: ${title}`, 'FCM: NON-DROP FRAME', ''];
  let n = 0;
  const num = () => String(++n).padStart(3, '0');
  const chan = kind === 'A' ? 'AA' : 'V';
  const col = (s: string, w: number) => s.padEnd(w);

  media.forEach((c, i) => {
    const asset = p.assets[c.assetId];
    const reel = reels[c.assetId] ?? 'AX';
    const r = sourceRange(c);
    const recIn = offset + c.start;
    const recOut = offset + clipEnd(c);
    const prev = media[i - 1];
    const dissolve = overlapAt(prev, c);
    const speed = clipSpeed(c);
    const rev = clipReverse(c);
    if (dissolve) {
      // Ausgangsbild als Null-Länge-Ereignis (Schnittplätze erwarten «C» + «D» mit gleicher Ereignisnummer)
      const pr = sourceRange(prev);
      const k = num();
      lines.push(`${k}  ${col(reels[prev.assetId] ?? 'AX', 8)} ${col(chan, 5)} ${col('C', 4)}        ${tc(pr.out, fps)} ${tc(pr.out, fps)} ${tc(recIn, fps)} ${tc(recIn, fps)}`);
      lines.push(`${k}  ${col(reel, 8)} ${col(chan, 5)} ${col('D', 4)} ${String(dissolve.duration).padStart(3, '0')}    ${tc(r.in, fps)} ${tc(r.out, fps)} ${tc(recIn, fps)} ${tc(recOut, fps)}`);
    } else {
      lines.push(`${num()}  ${col(reel, 8)} ${col(chan, 5)} ${col('C', 4)}        ${tc(r.in, fps)} ${tc(r.out, fps)} ${tc(recIn, fps)} ${tc(recOut, fps)}`);
    }
    if (c.kind !== 'image' && (speed !== 1 || rev)) {
      lines.push(`M2   ${col(reel, 8)}       ${((rev ? -1 : 1) * speed * fps).toFixed(1).padStart(6)}            ${tc(r.in, fps)}`);
    }
    lines.push(`* FROM CLIP NAME: ${asset?.name ?? c.name}`);
    if (c.kind === 'image') lines.push('* NOTE: STANDBILD');
    if (dissolve && isGpu(dissolve.kind)) lines.push(`* EFFECT NAME: ${effectName(dissolve.kind).toUpperCase()}`);
    lines.push('');
  });
  const base = safeFileName(titleOf(p));
  return { trackId, trackName: track.name, kind, filename: `${base}_${safeFileName(track.name, kind)}.edl`, text: lines.join('\r\n'), events: n, skipped };
}

/** Eine EDL je Video-/Audio-Spur, die übertragbare Clips enthält. */
export function exportEdls(p: Project, opts: { startHour?: number } = {}): EdlFile[] {
  return p.tracks
    .filter((t) => edlKind(t) !== null)
    .map((t) => exportEdlForTrack(p, t.id, opts))
    .filter((f): f is EdlFile => !!f && f.events > 0);
}

/* ------------------------------------------------------------ OpenTimelineIO */

const rt = (value: number, rate: number) => ({ OTIO_SCHEMA: 'RationalTime.1', rate, value });
const range = (start: number, dur: number, rate: number) => ({ OTIO_SCHEMA: 'TimeRange.1', duration: rt(dur, rate), start_time: rt(start, rate) });

/**
 * OpenTimelineIO-Dokument (`.otio`, JSON). Spuren von unten nach oben (OTIO-Konvention: children[0] = unterste Spur),
 * Lücken als `Gap`, Tempo als `LinearTimeWarp` (rückwärts: negativer Faktor plus Metadatum), Überblendungen als `Transition` (GPU-Übergänge:
 * `Custom_Transition`, die Art steht in den Metadaten).
 * Medien sind relative Verweise auf den Dateinamen (der Pfad ist im Browser nicht bekannt).
 */
export function exportOtio(p: Project): { filename: string; text: string; tracks: number; clips: number; skipped: number } {
  const fps = p.fps;
  let clipCount = 0;
  let skipped = 0;
  const tracks: unknown[] = [];
  for (const t of [...p.tracks].reverse()) {
    if (!edlKind(t)) {
      skipped += Object.values(p.clips).filter((c) => c.trackId === t.id).length;
      continue;
    }
    const clips = Object.values(p.clips).filter((c) => c.trackId === t.id).sort((a, b) => a.start - b.start);
    const children: unknown[] = [];
    let cursor = 0;
    let prev: MediaClip | null = null;
    for (const c of clips) {
      if (!isMediaClip(c)) {
        skipped++;
        continue;
      }
      if (t.kind === 'audio' ? c.kind !== 'audio' : c.kind === 'audio') {
        skipped++;
        continue;
      }
      if (c.start > cursor) children.push({ OTIO_SCHEMA: 'Gap.1', name: '', source_range: range(0, c.start - cursor, fps), effects: [], markers: [], metadata: {} });
      const tr = overlapAt(prev, c);
      if (tr) {
        const own = isGpu(tr.kind);
        children.push({
          OTIO_SCHEMA: 'Transition.1',
          name: own ? effectName(tr.kind) : 'Cross Dissolve',
          transition_type: own ? 'Custom_Transition' : 'SMPTE_Dissolve',
          in_offset: rt(headFrames(tr.duration), fps),
          out_offset: rt(tailFrames(tr.duration), fps),
          metadata: own ? { tagl: { transition: tr.kind } } : {},
        });
      }
      const asset = p.assets[c.assetId];
      const r = sourceRange(c);
      const speed = clipSpeed(c);
      const rev = clipReverse(c);
      const effects = c.kind !== 'image' && (speed !== 1 || rev)
        ? [{ OTIO_SCHEMA: 'LinearTimeWarp.1', name: rev ? 'Rückwärts' : 'Tempo', effect_name: 'LinearTimeWarp', time_scalar: (rev ? -1 : 1) * speed, metadata: {} }]
        : [];
      children.push({
        OTIO_SCHEMA: 'Clip.2',
        name: c.name || asset?.name || 'Clip',
        source_range: range(r.in, r.out - r.in, fps),
        media_reference: asset
          ? {
              OTIO_SCHEMA: 'ExternalReference.1',
              name: asset.name,
              target_url: asset.name,
              available_range: asset.duration !== undefined ? range(0, Math.round(asset.duration * fps), fps) : null,
              metadata: {},
            }
          : { OTIO_SCHEMA: 'MissingReference.1', name: '', available_range: null, metadata: {} },
        effects,
        enabled: !c.disabled,
        markers: [],
        metadata: { nle: { clipId: c.id, speed, reverse: rev, timelineStart: c.start, timelineDuration: c.duration } },
      });
      clipCount++;
      cursor = clipEnd(c);
      prev = c;
    }
    if (children.length) tracks.push({ OTIO_SCHEMA: 'Track.1', name: t.name, kind: t.kind === 'audio' ? 'Audio' : 'Video', children, source_range: null, effects: [], markers: [], metadata: {} });
  }
  const doc = {
    OTIO_SCHEMA: 'Timeline.1',
    name: titleOf(p) || 'Projekt',
    global_start_time: rt(0, fps),
    tracks: {
      OTIO_SCHEMA: 'Stack.1', name: 'tracks', children: tracks, source_range: null, effects: [], metadata: {},
      markers: (p.markers ?? []).map((m) => ({ OTIO_SCHEMA: 'Marker.2', name: m.name, comment: m.note ?? '', color: (m.color ?? 'green').toUpperCase(), marked_range: range(m.frame, 1, fps), metadata: {} })),
    },
    metadata: { nle: { width: p.width, height: p.height, fps } },
  };
  return { filename: `${safeFileName(titleOf(p))}.otio`, text: JSON.stringify(doc, null, 2), tracks: tracks.length, clips: clipCount, skipped };
}
