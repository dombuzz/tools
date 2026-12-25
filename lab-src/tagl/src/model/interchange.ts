/**
 * Austauschformate (rein): CMX3600-EDL und OpenTimelineIO (JSON). Nur Export.
 *
 * Übertragen wird der Schnitt: welches Medium wann, mit welchem Tempo, und die Überblendungen. Was sonst fehlt oder nur ungefähr stimmt, steht in
 * `losses` (losses.ts), der Dialog zeigt es.
 *
 * Eine EDL gilt für eine Spur (ein Kanalpaar). Reel-Namen sind auf 8 Zeichen gekürzte, eindeutige Dateinamen; der Record-Timecode beginnt bei
 * `startHour` (Standard 01:00:00:00, Schnittplatz-Konvention). Tempo steht als M2-Zeile (negativ = rückwärts), eine Überblendung als `D`-Ereignis,
 * das wie üblich an ihrem ersten Bild beginnt. Verschachtelte Sequenzen löst sie in die Medien darin auf (cutList.ts); was nicht geht, steht als
 * Kommentar da («* FEHLT: …»). Kommentare folgen immer auf ein Ereignis, vor dem ersten verstehen sie nicht alle Programme.
 *
 * In OpenTimelineIO bleiben sie, was sie sind: ein `Stack` mit eigenen Spuren, an der Stelle eines Clips.
 */
import { clipEnd, clipsOnTrack } from './ops';
import { trackAudible } from './audioMix';
import { clipLabel, holdsPitch } from './clipKinds';
import { clipReverse, clipSpeed } from './clipTime';
import { innerOf, handle, isHeld, layersOf, type Cut, type Inner, type Join, type Layer } from './cutList';
import { clipLosses, clipSpot, isCut, Losses, sequenceLosses, sequenceSpot, TOP, trackLosses, trackSpot, wholeLoss, type Loss, type Within } from './losses';
import { activeSequence, titleOf } from './tabs';
import { framesToTimecode } from './timecode';
import { audioTracks, captionTracks, isVisualTrack, visualTracks } from './tracks';
import { headFrames, isGpu, isOverlap, tailFrames } from './transitions';
import type { Asset, Clip, MediaClip, Project, SequenceClip, Track, Transition, TransitionKind } from './types';

export type EdlTrackKind = 'V' | 'A';

export interface EdlFile {
  trackId: string;
  trackName: string;
  kind: EdlTrackKind;
  /** Ebene dieser Datei (ab 1) und wie viele es gibt: Verschachtelte Sequenzen können mehrere Spuren übereinander haben */
  layer: number;
  layers: number;
  filename: string;
  text: string;
  events: number;
  /** Was die Liste weglässt oder nur annähert */
  losses: Loss[];
}

/** Bildspur (Video/Grafik) oder Tonspur? Grafikspuren nehmen auch Videos auf und zählen darum mit. */
const edlKind = (t: Track): EdlTrackKind | null => (t.kind === 'audio' ? 'A' : isVisualTrack(t.kind) ? 'V' : null);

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

/** Übergang zwischen zwei aufeinanderfolgenden Clips, bei dem beide laufen */
const overlapAt = (prev: Clip | null | undefined, c: Clip): Transition | null =>
  c.transitionIn && isOverlap(c.transitionIn.kind) && prev && clipEnd(prev) === c.start ? c.transitionIn : null;
/** wipeLeft → «Wipe Left» */
const effectName = (k: TransitionKind) => k.replace(/^./, (s) => s.toUpperCase()).replace(/([A-Z])/g, ' $1').trim();

/* ----------------------------------------------------------------- CMX3600 */

/** Ein Ereignis: Stück mit gerundeter Quellzeit, `blend` = Überblendung vom Stück davor, sie beginnt mit dem Ereignis */
interface Event {
  cut: Cut;
  recIn: number;
  recOut: number;
  srcIn: number;
  srcOut: number;
  blend?: Pick<Join, 'kind' | 'spot'> & { length: number };
}

/** Stücke einer Ebene in Ereignisse umsetzen: Überblendungen beginnen vor dem Schnitt, das kommende Stück fängt entsprechend früher an */
function eventsOf(l: Layer, assets: Record<string, Asset>, fps: number, losses: Losses): Event[] {
  const cuts = [...l.cuts].sort((a, b) => a.start - b.start);
  const length = (c: Cut) => c.end - c.start;
  const spare = (c: Cut, before: boolean) => handle({ srcIn: c.src, duration: length(c), speed: c.speed, reverse: c.reverse }, before, c.clip.kind === 'image' ? null : (assets[c.clip.assetId]?.duration ?? Infinity) * fps);
  // Eine Überblendung braucht auf beiden Seiten ein Stück; daneben kann ein Titel liegen, der hier fehlt
  const joins = cuts.map((c, i) => (cuts[i - 1]?.end === c.start ? l.joins.find((j) => j.at === c.start) : undefined));
  for (const j of l.joins) if (!joins.includes(j)) losses.add('hard', j.spot);

  /** Beginn (Bilder vor dem Schnitt) und Länge der Überblendungen */
  const heads: number[] = [], lengths: number[] = [];
  cuts.forEach((c, i) => {
    const j = joins[i];
    heads[i] = lengths[i] = 0;
    if (!j) return;
    const prev = cuts[i - 1], head = Math.min(j.head, length(prev)), tail = Math.min(j.tail, length(c));
    lengths[i] = head + tail;
    if (lengths[i] < j.head + j.tail) losses.add('shorter', j.spot);
    // Das Ereignis davor muss mindestens so lang bleiben wie seine eigene Überblendung
    const room = length(prev) + heads[i - 1] - head >= Math.max(1, lengths[i - 1]);
    if (!head || (room && spare(c, true) >= head)) heads[i] = head;
    else {
      losses.add('late', j.spot);
      if (lengths[i] > length(c)) losses.add('shorter', j.spot);
      lengths[i] = Math.min(lengths[i], length(c));
    }
    if (j.edge === 'freeze' || spare(prev, false) < lengths[i] - heads[i]) losses.add('freeze', j.spot);
    if (j.edge === 'over') losses.add('over', j.spot);
  });
  return cuts.map((cut, i) => {
    const next = heads[i + 1] ?? 0, recIn = cut.start - heads[i], recOut = cut.end - next, still = cut.clip.kind === 'image';
    const from = still ? 0 : cut.src - (cut.reverse ? -next : heads[i]) * cut.speed, span = (recOut - recIn) * cut.speed;
    const srcIn = Math.max(0, Math.round(from)), srcOut = srcIn + Math.round(span);
    if (Math.max(Math.abs(srcIn - from), Math.abs(srcOut - srcIn - span)) > 1e-3) losses.add('round', cut.spot);
    return { cut, recIn, recOut, srcIn, srcOut, ...(joins[i] ? { blend: { kind: joins[i]!.kind, spot: joins[i]!.spot, length: lengths[i] } } : {}) };
  });
}

/** Warum ein Clip fehlt, für die Kommentarzeile */
const MISSING: Partial<Record<Loss['what'], string>> = {
  nested: 'SEQUENZ, NICHT AUFGELOEST', deep: 'SEQUENZ, ZU TIEF VERSCHACHTELT', ring: 'SEQUENZ, ENTHAELT SICH SELBST', missing: 'SEQUENZ, NICHT IM PROJEKT',
  title: 'TITEL', lowerThird: 'EINBLENDER', adjustment: 'EINSTELLUNGSEBENE', disabled: 'DEAKTIVIERTER CLIP', short: 'KUERZER ALS EIN BILD',
};

export interface EdlOptions {
  /** Stunde des Record-Starts (0 = 00:00:00:00, Standard 1) */
  startHour?: number;
  title?: string;
  /** Verschachtelte Sequenzen in die Medien darin auflösen (Standard) statt sie nur als Kommentar zu nennen */
  flat?: boolean;
  /** Ebene, ab 1 */
  layer?: number;
}

/**
 * Eine EDL für eine Spur, null = keine Bild- oder Tonspur. Nur Video-/Audio-/Bildclips sind übertragbar. GPU-Übergänge stehen als `D` darin, ihre
 * Art als Kommentar, denn für sie kennt die EDL keinen Code, den alle Programme gleich verstehen.
 */
export function exportEdlForTrack(p: Project, trackId: string, opts: EdlOptions = {}): EdlFile | null {
  const track = p.tracks.find((t) => t.id === trackId);
  const kind = track && edlKind(track);
  if (!track || !kind) return null;
  const layers = layersOf(p, track, opts.flat !== false);
  const no = Math.min(layers.length, Math.max(1, opts.layer ?? 1)), l = layers[no - 1];
  const losses = new Losses();
  for (const m of l.misses) losses.add(m.what, m.spot);
  const fps = Math.round(p.fps);
  const offset = Math.max(0, Math.round(opts.startHour ?? 1)) * 3600 * fps;
  const reels = reelNames(p.assets);
  const title = (opts.title ?? titleOf(p) ?? 'Projekt').toUpperCase().replace(/[^A-Z0-9 _-]/g, '').slice(0, 60) || 'PROJEKT';
  const chan = kind === 'A' ? 'AA' : 'V';
  const reel = (c: Cut) => (reels[c.clip.assetId] ?? 'AX').padEnd(8);
  const nameOf = (c: Cut) => p.assets[c.clip.assetId]?.name ?? c.clip.name;
  const row = (n: string, c: Cut, type: string, src: [number, number], rec: [number, number]) =>
    `${n}  ${reel(c)} ${chan.padEnd(5)} ${type.padEnd(11)} ${src.map((f) => tc(f, fps)).join(' ')} ${rec.map((f) => tc(offset + f, fps)).join(' ')}`;
  const events = eventsOf(l, p.assets, fps, losses);
  const blocks = events.map((e, i) => {
    const { cut: c, blend } = e, n = String(i + 1).padStart(3, '0'), lines: string[] = [];
    const motion = (cut: Cut, src: number) => {
      if (cut.clip.kind === 'image' || (cut.speed === 1 && !cut.reverse)) return;
      const rate = cut.speed * fps;
      if (Math.abs(rate - Number(rate.toFixed(1))) > 1e-6) losses.add('tempo', cut.spot);
      lines.push(`M2   ${reel(cut)}       ${cut.reverse ? '-' : ' '}${rate.toFixed(1).padStart(5, '0')}            ${tc(src, fps)}`);
    };
    if (blend) {
      // Beide Seiten unter derselben Nummer: das abgehende Bild ohne Länge, dann das kommende mit der Dauer der Überblendung
      const a = events[i - 1], out = a.cut.reverse ? a.srcIn : a.srcOut;
      lines.push(row(n, a.cut, 'C', [out, out], [e.recIn, e.recIn]), row(n, c, `D    ${String(blend.length).padStart(3, '0')}`, [e.srcIn, e.srcOut], [e.recIn, e.recOut]));
      motion(a.cut, out);
    } else lines.push(row(n, c, 'C', [e.srcIn, e.srcOut], [e.recIn, e.recOut]));
    motion(c, e.srcIn);
    if (blend) lines.push(`* FROM CLIP NAME: ${nameOf(events[i - 1].cut)}`);
    lines.push(`* ${blend ? 'TO' : 'FROM'} CLIP NAME: ${nameOf(c)}`);
    if (c.from.length) lines.push(`* AUS SEQUENZ: ${c.from.join(' > ')}`);
    if (c.clip.kind === 'image') lines.push('* NOTE: STANDBILD');
    if (blend && isGpu(blend.kind)) {
      losses.add('dissolve', blend.spot);
      lines.push(`* EFFECT NAME: ${effectName(blend.kind).toUpperCase()}`);
    }
    return lines;
  });
  // Ganze Clips, die fehlen, beim letzten Ereignis davor nennen
  for (const m of [...l.misses].sort((a, b) => a.start - b.start)) if (m.clip && MISSING[m.what] && blocks.length)
    blocks[Math.max(0, events.findLastIndex((e) => e.recIn <= m.start))].push(`* FEHLT: ${tc(offset + m.start, fps)} ${tc(offset + m.end, fps)} ${MISSING[m.what]}: ${[...(m.from ?? []), clipLabel(m.clip)].join(' > ')}`);
  const base = `${safeFileName(titleOf(p))}_${safeFileName(track.name, kind)}`;
  return {
    trackId, trackName: track.name, kind, layer: no, layers: layers.length, filename: `${base}${no > 1 ? `_Ebene ${no}` : ''}.edl`,
    text: [`TITLE: ${title}`, 'FCM: NON-DROP FRAME', '', ...blocks.flatMap((b) => [...b, ''])].join('\r\n'), events: events.length, losses: losses.list(),
  };
}

/** Alle EDL einer Sequenz mit übertragbaren Clips, V1, V2 …, A1, A2 …: eine je Spur und Ebene */
export function exportEdls(p: Project, opts: Omit<EdlOptions, 'layer'> = {}): EdlFile[] {
  return [...visualTracks(p), ...audioTracks(p)].flatMap((t) => {
    const first = exportEdlForTrack(p, t.id, opts);
    return first ? [first, ...Array.from({ length: first.layers - 1 }, (_, i) => exportEdlForTrack(p, t.id, { ...opts, layer: i + 2 })!)] : [];
  }).filter((f) => f.events > 0);
}

/* ------------------------------------------------------------ OpenTimelineIO */

const rt = (value: number, rate: number) => ({ OTIO_SCHEMA: 'RationalTime.1', rate, value });
const range = (start: number, dur: number, rate: number) => ({ OTIO_SCHEMA: 'TimeRange.1', duration: rt(dur, rate), start_time: rt(start, rate) });

/** Spuren einer Sequenz, Bild von unten nach oben, dann Ton ab A1; `half` = nur Bild oder nur Ton (Stapel an der Stelle eines Clips) */
function otioTracks(p: Project, at: Within, half: 'picture' | 'sound' | null, sum: { losses: Losses; clips: number; stacks: number }): unknown[] {
  const { fps } = p, { losses } = sum;
  if (half !== 'sound') for (const t of captionTracks(p)) for (const c of clipsOnTrack(p, t.id)) losses.add('caption', clipSpot(p, at, c));
  if (half !== 'picture') for (const what of sequenceLosses(p)) losses.add(what, sequenceSpot(p));

  /** Gemeinsames von Clip und Stapel: Ausschnitt, Tempo und was nur Tagl versteht. Die Länge ist die in der Spur, das Tempo ändert sie nicht */
  const item = (c: MediaClip | SequenceClip) => {
    const still = c.kind === 'image', speed = still ? 1 : clipSpeed(c), reverse = !still && clipReverse(c), src = still ? 0 : c.srcIn;
    if (Math.abs(src - Math.round(src)) > 1e-3) losses.add('round', clipSpot(p, at, c));
    return {
      name: c.name,
      source_range: range(Math.round(src), c.duration, fps),
      effects: speed !== 1 || reverse ? [{ OTIO_SCHEMA: 'LinearTimeWarp.1', name: reverse ? 'Rückwärts' : 'Tempo', effect_name: 'LinearTimeWarp', time_scalar: (reverse ? -1 : 1) * speed, metadata: {} }] : [],
      enabled: !c.disabled,
      nle: { clipId: c.id, ...(c.link ? { link: c.link } : {}), srcIn: src, speed, reverse, ...(holdsPitch(c) ? { holdPitch: true } : {}), timelineStart: c.start, timelineDuration: c.duration },
    };
  };
  const clipOf = (c: MediaClip) => {
    const a = p.assets[c.assetId], { nle, ...rest } = item(c);
    sum.clips++;
    return {
      OTIO_SCHEMA: 'Clip.2', ...rest, name: c.name || a?.name || 'Clip',
      media_references: {
        DEFAULT_MEDIA: a
          ? { OTIO_SCHEMA: 'ExternalReference.1', name: a.name, target_url: a.name, available_range: a.duration !== undefined ? range(0, Math.round(a.duration * fps), fps) : null, metadata: {} }
          : { OTIO_SCHEMA: 'MissingReference.1', name: '', available_range: null, metadata: {} },
      },
      active_media_reference_key: 'DEFAULT_MEDIA', markers: [], metadata: { nle },
    };
  };
  const stackOf = (c: SequenceClip, { view, at: within }: Inner) => {
    const { nle, ...rest } = item(c), { id, name } = activeSequence(view);
    sum.stacks++;
    return {
      OTIO_SCHEMA: 'Stack.1', ...rest, name: c.name || name, children: otioTracks(view, within, c.sound ? 'sound' : 'picture', sum), markers: markersOf(view),
      metadata: { nle: { ...nle, sequenceId: id, sequence: name, width: view.width, height: view.height, fps: view.fps } },
    };
  };
  return [...(half === 'sound' ? [] : visualTracks(p)), ...(half === 'picture' ? [] : audioTracks(p))].flatMap((t: Track) => {
    const children: unknown[] = [], clips = clipsOnTrack(p, t.id);
    let cursor = 0;
    let prev: MediaClip | SequenceClip | null = null;
    clips.forEach((c, i) => {
      const spot = clipSpot(p, at, c), tr = overlapAt(prev, c), blends = !!c.transitionIn && isOverlap(c.transitionIn.kind);
      const inner = c.kind === 'sequence' ? innerOf(p, c, at) : null;
      if (typeof inner === 'string' || !isCut(c)) {
        losses.add(typeof inner === 'string' ? inner : wholeLoss(c)!, spot);
        if (tr) losses.add('hard', spot);
        return;
      }
      if (blends && !tr) losses.add('hard', spot);
      if (c.start > cursor) children.push({ OTIO_SCHEMA: 'Gap.1', name: '', source_range: range(0, c.start - cursor, fps), effects: [], markers: [], metadata: {} });
      if (tr && prev) {
        const own = isGpu(tr.kind);
        if (own) losses.add('custom', spot);
        if (isHeld(p, prev, c, tr.duration)) losses.add('freeze', spot);
        children.push({
          OTIO_SCHEMA: 'Transition.1',
          name: own ? effectName(tr.kind) : 'Cross Dissolve',
          transition_type: own ? 'Custom_Transition' : 'SMPTE_Dissolve',
          in_offset: rt(headFrames(tr.duration), fps),
          out_offset: rt(tailFrames(tr.duration), fps),
          metadata: own ? { tagl: { transition: tr.kind } } : {},
        });
      }
      children.push(c.kind === 'sequence' ? stackOf(c, inner!) : clipOf(c));
      for (const what of clipLosses(p, c, clips[i + 1]?.start === clipEnd(c))) losses.add(what, spot);
      cursor = clipEnd(c);
      prev = c;
    });
    if (!children.length) return [];
    for (const what of trackLosses(p, t)) losses.add(what, trackSpot(p, at, t));
    const sound = t.kind === 'audio';
    return [{ OTIO_SCHEMA: 'Track.1', name: t.name, kind: sound ? 'Audio' : 'Video', children, source_range: null, enabled: sound ? trackAudible(p, t) : !t.muted, effects: [], markers: [], metadata: {} }];
  });
}
const markersOf = (p: Project) =>
  (p.markers ?? []).map((m) => ({ OTIO_SCHEMA: 'Marker.2', name: m.name, comment: m.note ?? '', color: (m.color ?? 'green').toUpperCase(), marked_range: range(m.frame, 1, p.fps), metadata: {} }));

export interface OtioFile {
  filename: string;
  text: string;
  tracks: number;
  /** Clips samt denen in verschachtelten Sequenzen */
  clips: number;
  /** verschachtelte Sequenzen (Bild und Ton je für sich) */
  stacks: number;
  losses: Loss[];
}
/**
 * OpenTimelineIO-Dokument (`.otio`, JSON). Bildspuren von unten nach oben (OTIO-Konvention: children[0] = unterste Spur), dann die Tonspuren ab
 * A1; Lücken als `Gap`, Tempo als `LinearTimeWarp` (rückwärts: negativer Faktor plus Metadatum), Überblendungen als `Transition` (GPU-Übergänge:
 * `Custom_Transition`, die Art steht in den Metadaten).
 *
 * Eine verschachtelte Sequenz ist ein `Stack` mit ihren Spuren, in ihrer Bildrate, mit ihren Marken; Ausschnitt, Tempo und Übergänge hat er wie ein
 * Clip. Bild und Ton sind auch in Tagl zwei Clips: Der auf der Bildspur enthält die Bildspuren, der auf der Tonspur die Tonspuren. Dass sie
 * zusammengehören, steht in den Metadaten (`sequenceId`, `link`).
 *
 * Medien sind relative Verweise auf den Dateinamen (der Pfad ist im Browser nicht bekannt).
 */
export function exportOtio(p: Project): OtioFile {
  const sum = { losses: new Losses(), clips: 0, stacks: 0 };
  const children = otioTracks(p, TOP, null, sum);
  const doc = {
    OTIO_SCHEMA: 'Timeline.1',
    name: titleOf(p) || 'Projekt',
    global_start_time: rt(0, p.fps),
    tracks: { OTIO_SCHEMA: 'Stack.1', name: 'tracks', children, source_range: null, effects: [], metadata: {}, markers: markersOf(p) },
    metadata: { nle: { width: p.width, height: p.height, fps: p.fps } },
  };
  return { filename: `${safeFileName(titleOf(p))}.otio`, text: JSON.stringify(doc, null, 2), tracks: children.length, clips: sum.clips, stacks: sum.stacks, losses: sum.losses.list() };
}
