/**
 * Ducking, rein rechnerisch: Aus dem Pegelverlauf der Dialoge entstehen Keyframes in der Pegelautomation der Musik- und SFX-Spuren.
 * Wiedergabe, Export und Lautheitsmessung lesen diese Automation ohnehin, das Ducking tönt darum überall gleich.
 *
 *     Pegel der Spur ──╮                         ╭──
 *                       ╲                       ╱
 *                        ╰── um «Absenkung» ───╯
 *                 Attack │ Dialog über Schwelle │ Release
 *
 * Unten ist die Musik schon, wenn das erste Wort kommt. Ist eine Pause so kurz, dass sie kaum hochkäme, bleibt sie unten.
 * Neu erzeugen ersetzt die alten Absenkungen: Was vorher von Hand gesetzt war, steckt in den Keyframes (`duck.was`) und bleibt erhalten;
 * was nachträglich in eine Absenkung gesetzt wurde, fällt mit ihr weg.
 */
import { clampTrackGain, hasAudio } from './audioMix';
import { curveAt, tidy } from './automation';
import { evalKeyframes } from './keyframes';
import { paramSet, type Range } from './params';
import { hasSound, roleOf } from './sound';
import type { AudioRole, Ducking, Keyframe, Project, Track } from './types';

export const DUCK_RANGE = { threshold: [-60, -20], reduction: [0, 40], attack: [0.04, 2], release: [0.1, 5] } as const satisfies Record<keyof Ducking, Range>;
export const DEFAULT_DUCKING: Readonly<Ducking> = { threshold: -40, reduction: 12, attack: 0.3, release: 0.8 };
export const { normalize: normalizeDucking, compact: compactDucking, patch: patchDucking } = paramSet<Ducking>(DUCK_RANGE, DEFAULT_DUCKING);

/** Rollen, die dem Dialog Platz machen */
const DUCKED: readonly AudioRole[] = ['music', 'sfx'];
/** Kürzere Ausschläge (s) sind Geräusche, keine Sprache */
const MIN_SPEECH_S = 0.12;
/** So lange (s) muss die Musik zwischen zwei Sätzen wieder ganz oben sein, sonst lohnt sich das Hochfahren nicht */
const MIN_UP_S = 0.5;

/* ---------------------------------------------------------------- Sprache finden */

/** Bereich in Frames, `end` exklusiv */
export interface Region {
  start: number;
  end: number;
}
/** Stellen mit Dialog; `levels` = Pegel je Frame (dB). Kurze Pausen gehören dazu. */
export function speechRegions(levels: ArrayLike<number>, fps: number, d: Ducking): Region[] {
  const min = Math.max(1, Math.round(MIN_SPEECH_S * fps));
  const bridge = Math.ceil((d.attack + d.release + MIN_UP_S) * fps);
  const out: Region[] = [];
  let start = -1;
  for (let f = 0; f <= levels.length; f++) {
    const on = f < levels.length && levels[f] >= d.threshold;
    if (on && start < 0) start = f;
    if (on || start < 0) continue;
    if (f - start >= min) {
      const last = out[out.length - 1];
      if (last && start - last.end < bridge) last.end = f;
      else out.push({ start, end: f });
    }
    start = -1;
  }
  return out;
}

/* ---------------------------------------------------------------- Keyframes */

/** Automation einer Spur ohne die Absenkungen; undefined = keine */
export function unduckKeys(list: readonly Keyframe[] | undefined): Keyframe[] | undefined {
  if (!list?.some((k) => k.duck)) return list as Keyframe[] | undefined;
  const out: Keyframe[] = [];
  list.forEach((k, i) => {
    if (k.duck) return void (k.duck.was && out.push({ t: k.t, ...k.duck.was }));
    const [a, b] = [list.findLast((x, j) => j < i && !!x.duck), list.find((x, j) => j > i && !!x.duck)];
    if (a && b && (a.duck!.low || b.duck!.low)) return; // von Hand in die Absenkung gesetzt
    out.push(k);
  });
  return out.length ? out : undefined;
}

/** Automation einer Spur mit neuen Absenkungen an den Stellen mit Dialog */
export function duckKeys(t: Pick<Track, 'gain' | 'gainKeyframes'>, regions: readonly Region[], fps: number, d: Ducking): Keyframe[] | undefined {
  const base = unduckKeys(t.gainKeyframes);
  if (!regions.length || !d.reduction) return base;
  const low = 10 ** (-d.reduction / 20);
  const frames = (s: number) => Math.max(1, Math.round(s * fps));
  // Verlauf der Absenkung: Faktor an den Eckpunkten, dazwischen linear
  const env = regions.flatMap(({ start, end }): [number, number][] => [
    ...(start > 0 ? [[Math.max(0, start - frames(d.attack)), 1] as [number, number]] : []),
    [start, low],
    [end, low],
    [end + frames(d.release), 1],
  ]);
  const times = [...new Set([...env.map(([f]) => f), ...(base ?? []).map((k) => k.t)])].sort((a, b) => a - b);
  let i = -1;
  return times.map((f) => {
    while (i + 1 < env.length && env[i + 1][0] <= f) i++;
    const [from, a] = env[i] ?? [f, 1];
    const [to, b] = env[i + 1] ?? [f + 1, a];
    const moving = i >= 0 && a !== b;
    const factor = moving ? a + ((b - a) * (f - from)) / (to - from) : a;
    const own = base?.find((k) => k.t === f);
    if (own && factor === 1 && !moving) return own;
    const was = own && tidy({ ...own, t: undefined as never, duck: undefined });
    return tidy({ t: f, v: clampTrackGain(evalKeyframes(base, f, t.gain) * factor), ...(moving ? { ease: 'linear' as const } : curveAt(base, f)), duck: { low: factor < 1, ...(was ? { was } : {}) } });
  });
}

/* ---------------------------------------------------------------- Projekt */

/** Trägt die Spur Absenkungen? */
export const isDucked = (t: Pick<Track, 'gainKeyframes'>): boolean => !!t.gainKeyframes?.some((k) => k.duck);

/** Spuren, die dem Dialog Platz machen. `mixed` = solche, die es sollten, aber selbst Dialog tragen: Die Automation träfe auch ihn. */
export function duckTargets(p: Project): { targets: Track[]; mixed: Track[] } {
  const out = { targets: [] as Track[], mixed: [] as Track[] };
  for (const t of p.tracks) {
    if (!hasAudio(t) || t.locked) continue;
    const roles = new Set(Object.values(p.clips).filter((c) => c.trackId === t.id && hasSound(c)).map((c) => roleOf(p, c)));
    if (!roles.size) roles.add(t.role);
    if (DUCKED.some((r) => roles.has(r))) out[roles.has('dialogue') ? 'mixed' : 'targets'].push(t);
  }
  return out;
}

/** Absenkungen neu setzen (Immer-Entwurf). `levels` = Dialogpegel je Frame. Rückgabe: Zahl der Absenkungen und Spuren */
export function applyDucking(p: Project, levels: ArrayLike<number>): { dips: number; tracks: number } {
  const d = normalizeDucking(p.ducking);
  const regions = speechRegions(levels, p.fps, d);
  const { targets } = duckTargets(p);
  for (const t of p.tracks) if (!t.locked) setKeys(t, targets.includes(t) ? duckKeys(t, regions, p.fps, d) : unduckKeys(t.gainKeyframes));
  return { dips: regions.length, tracks: targets.length };
}
export function removeDucking(p: Project) {
  for (const t of p.tracks) if (!t.locked) setKeys(t, unduckKeys(t.gainKeyframes));
}
function setKeys(t: Track, list: Keyframe[] | undefined) {
  if (list) t.gainKeyframes = list;
  else delete t.gainKeyframes;
}
