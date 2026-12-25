/**
 * Frame-Auswertung: Timeline-Modell + Zeitpunkt -> was muss JETZT gezeichnet / gehört werden?
 * Reine Funktion ohne DOM-Zugriff – deshalb testbar und von Preview UND Export identisch nutzbar.
 *
 * Verschachtelte Sequenzen: Der Clip gibt eine Ebene, deren Bild (`nested`) dieselbe Auswertung der inneren Sequenz an der passenden Stelle
 * ist, und eine Tonquelle, die den fertigen Mix der inneren abspielt (engine/nestedMix.ts). Beides verhält sich nach aussen wie ein Medium.
 */
import { captionLayer, mergeCaptionStyle } from '../model/captions';
import { lowerThirdProgress } from '../model/lowerThird';
import { MADE_RATE } from './madeAudio';
import { normalizeBlend, resolveFx, type ResolvedFx } from '../model/color';
import { groupPath } from '../model/groups';
import type { BlendMode, Clip, LutAsset, LowerThirdContent, Project, TextContent, Transform } from '../model/types';
import { evalKeyframes } from '../model/keyframes';
import { holdId, holdsPitch, isSound, isTimed, mixId } from '../model/clipKinds';
import { audioStartFrame, clipReverse, clipSpeed, sourceFrame } from '../model/clipTime';
import { MAX_SEQUENCE_DEPTH } from '../model/nesting';
import { clipEnd, projectDuration } from '../model/ops';
import { viewOf } from '../model/tabs';
import {
  buildAdjacency, equalPowerIn, equalPowerOut, headFrames, isGpu, isOverlap, nextOf, overlapFrames, prevOf, tailFrames,
  type AdjacencyIndex, type GpuTransition,
} from '../model/transitions';

export interface VisualLayer {
  /** in einer verschachtelten Sequenz mit den Clips davor, die dorthin führen: `aussen/innen` */
  clipId: string;
  kind: 'video' | 'image' | 'text' | 'lowerThird' | 'adjustment' | 'sequence';
  assetId?: string;
  text?: TextContent;
  /** Untertitel links/rechts: `transform.x` gilt für diese Kante des Textblocks statt für seine Mitte */
  anchor?: 'left' | 'right';
  lowerThird?: LowerThirdContent;
  /** Transform inkl. Keyframes und Fades (opacity bereits multipliziert) */
  transform: Transform;
  localFrame: number;
  /** Position im Quellmedium in Sekunden (video) */
  srcSeconds: number;
  /** Lower-Third-Animationsfortschritt 0..1 (Einblendung / Ausblendung) */
  pin: number;
  pout: number;
  /** Überblend-Partner ausserhalb seiner eigenen Clip-Grenzen: Quellzeit ist geklemmt, Bild wird gehalten (Freeze) */
  hold?: boolean;
  /** Mischmodus gegen die darunterliegenden Ebenen */
  blend: BlendMode;
  /** innerste isolierte Gruppe, in die die Ebene zuerst gerendert wird (Schlüssel in `FrameState.groups`) */
  group?: string;
  /** Farbkorrektur & Effekte (geklemmt, vollständig) */
  fx: ResolvedFx;
  /**
   * GPU-Übergang zu dieser (kommenden) Ebene, `t` = Fortschritt 0…1. Die abgehende Seite sind die Ebenen davor mit derselben Nummer `run`.
   * Die Deckkraft enthält `t` nicht: Canvas 2D multipliziert es dazu, das ist dann die gewöhnliche Überblendung.
   */
  transition?: { kind: GpuTransition; t: number };
  run?: number;
  /**
   * Der Clip hat an einem Ende einen GPU-Übergang. Er läuft dann ganz über WebGL: Verkleinerte Bilder sind dort etwas weicher als in
   * Canvas 2D, dieser Wechsel soll nicht mitten in eine Einstellung fallen.
   */
  gpu?: boolean;
  /** verschachtelte Sequenz: ihr Bild an dieser Stelle */
  nested?: NestedFrame;
}
/** Bild einer verschachtelten Sequenz. Es wird für sich gerechnet und liegt dann wie ein Medium in der äusseren. */
export interface NestedFrame {
  width: number;
  height: number;
  /** Bildrate der inneren Sequenz */
  fps: number;
  state: FrameState;
}

export interface AudioSource {
  clipId: string;
  /** Medium, bei einer verschachtelten Sequenz `mixId`; mit gehaltener Tonhöhe `holdId` davon, dann ist `rate` 1 */
  assetId: string;
  /** Startposition des Tons in der Quelle (Sekunden); bei `reverse` das obere Ende des Frame-Intervalls */
  srcSeconds: number;
  /** Tempo des Clips (Faktor) */
  rate: number;
  /** Ton läuft rückwärts */
  reverse: boolean;
  /** Spur, deren Kanalzug (EQ → Pan → Spur-Gain) den Clip aufnimmt */
  trackId: string;
  /**
   * Clip-Lautstärke (linear) inkl. Clip-Gain, Fades und Equal-Power-Crossfade. Spur-Gain, Pan, EQ sowie
   * Mute/Solo gehören NICHT dazu – sie sitzen im Kanalzug (engine/dsp.ts, model/audioMix.ts).
   */
  gain: number;
}

export interface FrameState {
  frame: number;
  /** von unten nach oben (Zeichenreihenfolge) */
  visual: VisualLayer[];
  audio: AudioSource[];
  /** LUT-Daten des Projekts (Verweis, nicht kopiert) */
  luts?: Record<string, LutAsset>;
  /** mit Licht statt mit kodierten Werten mischen (Linear-Light) */
  linear?: boolean;
  /** isolierte Gruppen, die in `visual` vorkommen; `parentGroupId` = die nächste isolierte Gruppe darum, falls es eine gibt */
  groups?: Record<string, { blend: BlendMode; opacity: number; parentGroupId?: string }>;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export function resolveTransform(c: Clip, local: number): Transform {
  const k = c.keyframes;
  const t = c.transform;
  return {
    x: evalKeyframes(k.x, local, t.x),
    y: evalKeyframes(k.y, local, t.y),
    scale: evalKeyframes(k.scale, local, t.scale),
    rotation: evalKeyframes(k.rotation, local, t.rotation),
    opacity: evalKeyframes(k.opacity, local, t.opacity),
  };
}

/** Clip-Pegel (linear) an einer Stelle: Keyframes, sonst der feste Wert */
export const resolveGain = (c: Clip, local: number): number => Math.max(0, evalKeyframes(c.keyframes.gain, local, c.gain));

export function fadeFactor(local: number, duration: number, fadeIn: number, fadeOut: number): number {
  let f = 1;
  if (fadeIn > 0) f *= clamp01(local / fadeIn);
  if (fadeOut > 0) f *= clamp01((duration - local) / fadeOut);
  return f;
}

/** Fortschritt 0..1 einer Überblendung (Fenster beginnt `head` Frames vor dem Schnitt). Frame-Mitte, damit symmetrisch. */
export function dissolveProgress(cut: number, d: number, frame: number): number {
  return clamp01((frame - (cut - headFrames(d)) + 0.5) / d);
}

/**
 * Eigenfaktoren eines Clips aus seinen Rand-Übergängen (fade / dipToBlack). Dissolve und GPU-Übergänge wirken NICHT hier,
 * sondern über Partner-Ebenen. Rückgabe: Faktor für Bild und Ton (identisch geführt: Video dimmt, Ton fährt mit).
 */
function edgeFactor(c: Clip, local: number, idx: AdjacencyIndex): number {
  let f = 1;
  const tin = c.transitionIn;
  if (tin && !isOverlap(tin.kind)) {
    // Gepaarter dip: B blendet nur im Anteil nach dem Schnitt ein; ohne Nachbar über die volle Dauer
    const d = prevOf(idx, c) && tin.kind === 'dipToBlack' ? tailFrames(tin.duration) : tin.duration;
    f *= clamp01((local + 1) / d);
  }
  const tout = c.transitionOut;
  if (tout && !isOverlap(tout.kind)) {
    const d = nextOf(idx, c) && tout.kind === 'dipToBlack' ? headFrames(tout.duration) : tout.duration;
    if (d > 0) f *= clamp01((c.duration - local) / d);
  }
  return f;
}

/** Innere Sequenz, wie sie die Auswertung der äusseren braucht */
interface Inner {
  view: Project;
  /** Länge in ihren eigenen Frames */
  frames: number;
  /** ihr Bild; `within` = Clips davor, die hierher führen */
  picture: (frame: number, within: string) => FrameState;
}
interface Options {
  /** Kennungen der Sequenzen darum herum, äusserste zuerst: Eine davon darf nicht nochmals vorkommen */
  path?: readonly string[];
  /** nur Bild oder nur Ton auswerten; fehlt = beides */
  only?: 'picture' | 'sound';
}
/** Innere Sequenz auflösen; null = gibt es nicht, schliesst einen Ring oder liegt zu tief. Das Modell verhindert die letzten beiden, hier geht es darum, dass nie etwas endlos läuft. */
function resolveInner(p: Project, id: string, path: readonly string[], evaluate: (view: Project, o: Options) => Inner['picture']): Inner | null {
  const above = [...path, p.activeSequenceId ?? ''];
  if (above.includes(id) || above.length > MAX_SEQUENCE_DEPTH) return null;
  const view = viewOf(p, id);
  return view && { view, frames: projectDuration(view), picture: evaluate(view, { path: above, only: 'picture' }) };
}

/**
 * Auswerter für ein unverändertes Projekt (Export, Lautheitsmessung): Nachbarschaftsindex und je Spur sortierte Clips
 * werden einmal aufgebaut, jeder Frame kostet danach nur noch eine Binärsuche pro Spur statt einen Durchlauf über alle Clips.
 * Das Projekt darf sich währenddessen nicht ändern.
 */
export const makeEvaluator = (p: Project, only?: Options['only']): ((frame: number) => FrameState) => evaluator(p, { only });
function evaluator(p: Project, o: Options): (frame: number, within?: string) => FrameState {
  const idx = buildAdjacency(p);
  const byTrack = new Map<string, Clip[]>();
  for (const c of Object.values(p.clips)) {
    if (c.disabled) continue;
    const l = byTrack.get(c.trackId);
    if (l) l.push(c); else byTrack.set(c.trackId, [c]);
  }
  for (const l of byTrack.values()) l.sort((a, b) => a.start - b.start);
  const activeAt = (frame: number) => {
    const active = new Map<string, Clip>();
    for (const [tid, l] of byTrack) {
      // letzter Clip mit start <= frame (Spuren sind überlappungsfrei)
      let lo = 0, hi = l.length - 1, hit = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (l[mid].start <= frame) { hit = mid; lo = mid + 1; } else hi = mid - 1;
      }
      if (hit >= 0 && frame < clipEnd(l[hit])) active.set(tid, l[hit]);
    }
    return active;
  };
  const known = new Map<string, Inner | null>();
  const inner = (id: string) => {
    let x = known.get(id);
    if (x === undefined) known.set(id, (x = resolveInner(p, id, o.path ?? [], evaluator)));
    return x;
  };
  return (frame, within = '') => evaluateWith(p, frame, idx, activeAt(frame), inner, within, o.only);
}

export const evaluateFrame = (p: Project, frame: number, only?: Options['only']): FrameState => evaluateOnce(p, { only })(frame);
function evaluateOnce(p: Project, o: Options): (frame: number, within?: string) => FrameState {
  return (frame, within = '') => {
    const active = new Map<string, Clip>(); // trackId -> aktiver Clip (Spuren sind überlappungsfrei)
    for (const c of Object.values(p.clips)) if (!c.disabled && c.start <= frame && frame < clipEnd(c)) active.set(c.trackId, c);
    return evaluateWith(p, frame, buildAdjacency(p), active, (id) => resolveInner(p, id, o.path ?? [], evaluateOnce), within, o.only);
  };
}

function evaluateWith(p: Project, frame: number, idx: AdjacencyIndex, active: Map<string, Clip>, inner: (id: string) => Inner | null, within: string, only: Options['only']): FrameState {
  const visual: VisualLayer[] = [];
  const groups: NonNullable<FrameState['groups']> = {};
  const audio: AudioSource[] = [];

  /**
   * Eine Clip-Instanz auswerten. `local` darf ausserhalb [0, duration) liegen (Überblend-Partner);
   * `progress` = Fortschritt, wenn der Clip gerade in einem Übergang dazukommt (Bild), `audioMix` = Überblend-Gewicht des Tons.
   */
  const emit = (c: Clip, t: (typeof p.tracks)[number], local: number, progress: number | null, audioMix: number, ghost: boolean) => {
    if (c.disabled) return; // deaktivierter Überblend-Partner
    const inside = local >= 0 && local < c.duration;
    const fade = inside ? fadeFactor(local, c.duration, c.fadeIn, c.fadeOut) * edgeFactor(c, local, idx) : 1;

    if (only !== 'sound' && t.kind !== 'audio' && !t.muted && c.kind !== 'audio' && !isSound(c)) {
      const lf = Math.max(0, Math.min(local, c.duration - 1)); // Keyframes/Animation am Rand halten
      const tf = resolveTransform(c, lf);
      const kind = c.transitionIn?.kind;
      const transition = progress !== null && isGpu(kind) ? { kind, t: progress } : undefined;
      tf.opacity = Math.max(0, Math.min(1, tf.opacity)) * fade * (transition ? 1 : progress ?? 1);
      let pin = 1;
      let pout = 0;
      if (c.kind === 'lowerThird') {
        ({ pin, pout } = lowerThirdProgress(lf, c.duration, c.lowerThird.animIn, c.lowerThird.animOut));
      }
      let src = sourceFrame(c, local) / p.fps;
      let hold = false;
      if (c.kind === 'video') {
        const dur = p.assets[c.assetId]?.duration;
        const max = dur ? Math.max(0, dur - 1 / p.fps) : Infinity;
        if (src < 0 || src > max) {
          src = Math.max(0, Math.min(src, max));
          hold = ghost; // nur Partner werden gehalten; reguläre Clips laufen wie bisher
        }
      }
      let nested: NestedFrame | undefined;
      if (c.kind === 'sequence') {
        const seq = inner(c.sequenceId);
        if (!seq) return;
        const { width, height, fps } = seq.view;
        let at = Math.floor(src * fps + 1e-6); // läuft mit ihrer eigenen Bildrate
        if (ghost && (at < 0 || at >= seq.frames)) {
          at = Math.max(0, Math.min(at, seq.frames - 1));
          hold = true;
        }
        nested = { width, height, fps, state: seq.picture(at, `${within}${c.id}/`) };
      }
      let capText: TextContent | undefined;
      let anchor: VisualLayer['anchor'];
      if (c.kind === 'caption') {
        const cl = captionLayer(mergeCaptionStyle(t.caption, c.caption.style), c.caption, p.width, p.height);
        capText = cl.text;
        anchor = cl.anchor;
        tf.x += cl.x;
        tf.y += cl.y;
      }
      const around = groupPath(p.groups, t.groupId).filter((g) => p.groups![g].isolated);
      around.forEach((g, i) => {
        const { blend, opacity } = p.groups![g];
        groups[g] = { blend: normalizeBlend(blend), opacity: opacity ?? 1, ...(i ? { parentGroupId: around[i - 1] } : {}) };
      });
      visual.push({
        clipId: within + c.id,
        kind: c.kind === 'caption' ? 'text' : c.kind,
        assetId: c.kind === 'video' || c.kind === 'image' ? c.assetId : undefined,
        text: c.kind === 'text' ? c.text : capText,
        anchor,
        lowerThird: c.kind === 'lowerThird' ? c.lowerThird : undefined,
        transform: tf,
        localFrame: local,
        srcSeconds: src,
        pin,
        pout,
        hold: hold || undefined,
        blend: normalizeBlend(c.blend),
        group: around.at(-1),
        fx: resolveFx(c.fx),
        transition,
        gpu: isGpu(kind) || isGpu(c.transitionOut?.kind) || undefined,
        ...(nested ? { nested } : {}),
      });
    }
    if (only === 'picture') return;

    // Reine Bild-Clips (Pegel 0, Ton liegt als eigener Clip auf der Tonspur) tragen nichts zum Ton bei
    if (isTimed(c) && (isSound(c) || (c.kind === 'video' && (c.gain > 0 || c.keyframes.gain)))) {
      const pos = sourceFrame(c, local) / p.fps; // Quellposition des Frames (Bildzeit)
      const seq = c.kind === 'sequence' ? inner(c.sequenceId) : null;
      if (c.kind === 'sequence' && !seq?.frames) return;
      const dur = c.kind === 'sequence' ? seq!.frames / seq!.view.fps : p.assets[c.assetId]?.duration;
      const hasMaterial = pos >= 0 && (!dur || pos < dur); // Partner ohne Quellmaterial bleiben stumm
      const src = audioStartFrame(c, local) / p.fps; // Rückwärts beginnt der Ton am oberen Frame-Ende
      const source = c.kind === 'sequence' ? mixId(c.sequenceId) : c.assetId, speed = clipSpeed(c);
      if (hasMaterial) {
        audio.push({
          clipId: c.id,
          // Mit gehaltener Tonhöhe ist die Quelle schon im Tempo des Clips. Ihre Zeit fällt auf ganze Samples, damit niemand dazwischen liest
          ...(holdsPitch(c) ? { assetId: holdId(source, speed), srcSeconds: Math.round((src / speed) * MADE_RATE) / MADE_RATE, rate: 1 } : { assetId: source, srcSeconds: src, rate: speed }),
          trackId: t.id,
          reverse: clipReverse(c),
          gain: resolveGain(c, Math.max(0, Math.min(local, c.duration - 1))) * fade * audioMix,
        });
      }
    }
  };

  let runs = 0;
  for (let i = p.tracks.length - 1; i >= 0; i--) {
    const t = p.tracks[i];
    const c = active.get(t.id);
    if (!c) continue;
    const local = frame - c.start;
    const from = visual.length;

    // Eingehende Überblendung oder GPU-Übergang (c = B): Partner A läuft hinter dem Schnitt weiter
    const prev = prevOf(idx, c);
    const dIn = overlapFrames(c, prev);
    const inWin = dIn > 0 && frame < c.start + tailFrames(dIn);
    const pIn = inWin ? dissolveProgress(c.start, dIn, frame) : 1;
    if (inWin && prev) emit(prev, t, frame - prev.start, null, equalPowerOut(pIn), true);

    // Ausgehend (c = A): Partner B beginnt vor dem Schnitt
    const next = nextOf(idx, c);
    const dOut = overlapFrames(next ?? c, c);
    const outWin = !!next && dOut > 0 && frame >= clipEnd(c) - headFrames(dOut);
    const pOut = outWin ? dissolveProgress(clipEnd(c), dOut, frame) : 0;

    emit(c, t, local, inWin ? pIn : null, inWin ? equalPowerIn(pIn) : outWin ? equalPowerOut(pOut) : 1, false);
    if (outWin && next) emit(next, t, frame - next.start, pOut, equalPowerIn(pOut), true);

    const mine = visual.slice(from);
    if (mine.some((L) => L.transition)) {
      // Aus beiden Seiten wird ein Bild, das als Ganzes auf dem Rest liegt. Das geht nur mit eigenen Pixeln und einem gemeinsamen Mischmodus
      if (mine.every((L) => L.kind !== 'adjustment' && L.blend === mine[0].blend)) {
        for (const L of mine) L.run = runs;
        runs++;
      } else for (const L of mine) if (L.transition) {
        L.transform.opacity *= L.transition.t;
        L.transition = undefined;
      }
    }
  }
  return { frame, visual, audio, luts: p.luts, linear: p.colorSpace === 'linear' || undefined, groups: Object.keys(groups).length ? groups : undefined };
}
