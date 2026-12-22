/**
 * Übergänge (Transitions) – reine Modell-Logik, ohne DOM.
 *
 * Semantik
 * --------
 * Zwei Clips A | B liegen direkt aneinander (A.ende == B.start, gleiche Spur). Der Schnitt liegt bei `cut`.
 *
 *  dissolve (Dauer d, h = floor(d/2)):  Überblendung im Fenster [cut-h, cut+(d-h)).
 *      Vor dem Schnitt läuft B "vorab" (Material VOR B.srcIn), nach dem Schnitt läuft A weiter (Material NACH A.out).
 *      Gibt es dort kein Material (Anfang/Ende der Quelldatei, Bild/Text), wird das erste bzw. letzte Bild gehalten
 *      (Freeze-Frame) und der Ton bleibt in diesem Bereich stumm.
 *      Video: A liegt voll darunter, B darüber mit Deckkraft p (echter Cross-Dissolve, keine Helligkeitsdelle).
 *      Audio: Equal-Power-Crossfade (A: cos, B: sin).
 *  dipToBlack (Dauer d): A fährt in den letzten h Frames nach Schwarz, B kommt in den ersten d-h Frames aus Schwarz.
 *  fade (Dauer d): Clip blendet an seinem Rand ein/aus; wirkt immer nur auf den eigenen Clip.
 *
 * Ohne direkten Nachbarn werden dipToBlack wie ein Rand-Fade über die volle Dauer behandelt;
 * dissolve ohne Nachbarn ist ungültig und wird entfernt (pruneTransitions).
 *
 * Randfälle / Obergrenzen
 *  - dissolve und dipToBlack am Schnitt: d <= 2 * min(A.dauer, B.dauer) (jede Seite braucht ihren Anteil im eigenen Clip bzw. Freeze)
 *  - fade und Rand-dip ohne Nachbarn: d <= Clip-Dauer
 *  - Ein- und Ausblendung desselben Clips dürfen sich überlappen; die Faktoren werden multipliziert.
 *  - Beide Seiten eines Schnitts speichern dieselbe Übergangs-Instanz (A.transitionOut / B.transitionIn); die Auswertung
 *    liest bei dissolve nur B.transitionIn.
 */
import type { Clip, Project, Transition, TransitionKind } from './types';

export const TRANSITION_LABELS: Record<TransitionKind, string> = {
  fade: 'Ein-/Ausblenden (Fade)',
  dissolve: 'Cross-Dissolve / Crossfade',
  dipToBlack: 'Über Schwarz',
};

/** Standardlänge eines Übergangs: 1 Sekunde (wie in Premiere) */
export const defaultTransitionFrames = (fps: number) => Math.max(1, Math.round(fps));

/** Kinds, die zwei Clips am Schnitt verbinden. */
export const isPaired = (k: TransitionKind) => k === 'dissolve' || k === 'dipToBlack';

export const equalPowerOut = (p: number) => Math.cos(Math.min(1, Math.max(0, p)) * Math.PI * 0.5);
export const equalPowerIn = (p: number) => Math.sin(Math.min(1, Math.max(0, p)) * Math.PI * 0.5);

const end = (c: Clip) => c.start + c.duration;
const key = (trackId: string, frame: number) => `${trackId}:${frame}`;

export interface AdjacencyIndex {
  endAt: Map<string, Clip>;
  startAt: Map<string, Clip>;
}

export function buildAdjacency(p: Project): AdjacencyIndex {
  const endAt = new Map<string, Clip>();
  const startAt = new Map<string, Clip>();
  for (const c of Object.values(p.clips)) {
    endAt.set(key(c.trackId, end(c)), c);
    startAt.set(key(c.trackId, c.start), c);
  }
  return { endAt, startAt };
}

export const prevOf = (idx: AdjacencyIndex, c: Clip): Clip | undefined => idx.endAt.get(key(c.trackId, c.start));
export const nextOf = (idx: AdjacencyIndex, c: Clip): Clip | undefined => idx.startAt.get(key(c.trackId, end(c)));

export function neighbors(p: Project, c: Clip): { prev?: Clip; next?: Clip } {
  const idx = buildAdjacency(p);
  return { prev: prevOf(idx, c), next: nextOf(idx, c) };
}

/** Größte zulässige Dauer eines Übergangs. `neighbor` = Clip auf der anderen Seite des Schnitts (falls vorhanden). */
export function maxTransitionFrames(c: Clip, kind: TransitionKind, neighbor?: Clip): number {
  if (isPaired(kind) && neighbor) return Math.max(1, 2 * Math.min(c.duration, neighbor.duration));
  return Math.max(1, c.duration);
}

/** Länge des Anteils, der INNERHALB von B liegt (Einblendung), bzw. von A (Ausblendung). */
export const headFrames = (d: number) => Math.floor(d / 2); // Anteil vor dem Schnitt (A-Seite)
export const tailFrames = (d: number) => d - Math.floor(d / 2); // Anteil nach dem Schnitt (B-Seite)

/**
 * Entfernt/korrigiert ungültige Übergänge (nach Trim, Verschieben, Löschen, Teilen …).
 * Schreibt nur bei tatsächlicher Änderung (Immer-freundlich). Wird von commit() nach jeder Änderung aufgerufen.
 */
export function pruneTransitions(p: Project): void {
  const idx = buildAdjacency(p);
  const clips = Object.values(p.clips);
  for (const c of clips) {
    const tin = c.transitionIn;
    if (tin) {
      if (!Number.isFinite(tin.duration) || tin.duration < 1) delete c.transitionIn;
      else if (isPaired(tin.kind)) {
        const prev = prevOf(idx, c);
        const out = prev?.transitionOut;
        if (!prev || !out || out.kind !== tin.kind || out.duration !== tin.duration) {
          if (tin.kind === 'dissolve' || prev) delete c.transitionIn; // dip ohne Gegenstück an vorhandenem Nachbarn: verwerfen
          else if (tin.duration > c.duration) tin.duration = c.duration; // dip am Spurrand = Rand-Fade
        } else {
          const m = maxTransitionFrames(c, tin.kind, prev);
          if (tin.duration > m) {
            tin.duration = m;
            out.duration = m;
          }
        }
      } else if (tin.duration > c.duration) tin.duration = c.duration;
    }
    const tout = c.transitionOut;
    if (tout) {
      if (!Number.isFinite(tout.duration) || tout.duration < 1) delete c.transitionOut;
      else if (isPaired(tout.kind)) {
        const next = nextOf(idx, c);
        const inn = next?.transitionIn;
        if (!next || !inn || inn.kind !== tout.kind || inn.duration !== tout.duration) {
          if (tout.kind === 'dissolve' || next) delete c.transitionOut;
          else if (tout.duration > c.duration) tout.duration = c.duration;
        } else {
          const m = maxTransitionFrames(c, tout.kind, next);
          if (tout.duration > m) {
            tout.duration = m;
            inn.duration = m;
          }
        }
      } else if (tout.duration > c.duration) tout.duration = c.duration;
    }
  }
}

/** Gültige Übergangsdauer für die Auswertung (defensiv, falls ein Projekt ohne prune ankommt). */
export function effectiveDissolve(b: Clip, a: Clip | undefined): number {
  const t = b.transitionIn;
  if (!a || !t || t.kind !== 'dissolve') return 0;
  return Math.max(0, Math.min(Math.round(t.duration), 2 * a.duration, 2 * b.duration));
}

export type { Transition };
