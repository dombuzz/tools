import type { CutTransition } from '../model/transitions';
import type { LowerThirdStyle, LowerThirdTemplateId } from '../model/types';

/** Drag&Drop-Nutzlast (dataTransfer liefert während dragover keine Daten, daher Modul-Variable). */
export type DragPayload =
  | { type: 'asset'; assetId: string }
  /** Ausschnitt aus dem Quellmonitor (Out exklusiv) */
  | { type: 'range'; assetId: string; in: number; out: number; mode: 'both' | 'video' | 'audio' }
  /** Tab einer Sequenz: wird als verschachtelter Clip eingesetzt */
  | { type: 'sequence'; sequenceId: string }
  | { type: 'text' }
  | { type: 'adjustment' }
  | { type: 'lowerThird'; template: LowerThirdTemplateId; /** eigene Vorlage: Stil überschreibt die Standardwerte */ style?: LowerThirdStyle };

/** Übergang aus den Effekten, wird auf einen Schnitt gezogen */
export type TransitionPayload = { type: 'transition'; kind: CutTransition };

export const dnd: { payload: DragPayload | null; transition: TransitionPayload | null } = { payload: null, transition: null };
export const DND_MIME = 'application/x-nle-item';
