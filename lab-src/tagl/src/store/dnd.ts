import type { LowerThirdStyle, LowerThirdTemplateId } from '../model/types';

/** Drag&Drop-Nutzlast (dataTransfer liefert während dragover keine Daten, daher Modul-Variable). */
export type DragPayload =
  | { type: 'asset'; assetId: string }
  /** Ausschnitt aus dem Quellmonitor (Out exklusiv) */
  | { type: 'range'; assetId: string; in: number; out: number; mode: 'both' | 'video' | 'audio' }
  | { type: 'text' }
  | { type: 'adjustment' }
  | { type: 'lowerThird'; template: LowerThirdTemplateId; /** eigene Vorlage: Stil überschreibt die Standardwerte */ style?: LowerThirdStyle };

export const dnd: { payload: DragPayload | null } = { payload: null };
export const DND_MIME = 'application/x-nle-item';
