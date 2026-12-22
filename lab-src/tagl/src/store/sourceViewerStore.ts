/**
 * Zustand des Quellmonitors. Bewusst getrennt vom projectStore: In/Out-Markierungen, Position und Wiedergabe
 * gehören nicht ins Projekt und erzeugen keine Undo-Schritte. Erst das Übernehmen in die Timeline (actions.ts)
 * committet einen Projekt-Snapshot.
 */
import { create } from 'zustand';
import type { RangeMode } from '../model/ops';

export interface Marks {
  inFrame: number | null;
  /** exklusiv: der Frame an dieser Position gehört nicht mehr zum Ausschnitt */
  outFrame: number | null;
}

interface SourceViewerState {
  open: boolean;
  activeAssetId: string | null;
  /** ganzzahlig bei Projekt-fps */
  currentFrame: number;
  inFrame: number | null;
  outFrame: number | null;
  isPlaying: boolean;
  /** Shuttle-Geschwindigkeit: -4…4 (negativ = rückwärts) */
  rate: number;
  /** zuletzt gesetzte Markierungen je Medium, damit ein Wechsel im Media-Bin sie nicht verliert */
  marks: Record<string, Marks>;
  mode: RangeMode;

  openAsset: (assetId: string, startFrame?: number) => void;
  /** Medium mit Position und In/Out öffnen (z. B. aus einem Timeline-Clip); die Markierungen ersetzen die gemerkten */
  openRange: (assetId: string, frame: number, inFrame: number, outFrame: number, mode?: RangeMode) => void;
  close: () => void;
  setOpen: (o: boolean) => void;
  setFrame: (f: number) => void;
  setPlaying: (p: boolean, rate?: number) => void;
  setIn: (frame: number) => void;
  /** Out ist exklusiv (Frame nach dem letzten Bild); `frames` = Länge des Mediums als Obergrenze */
  setOut: (frame: number, frames?: number | null) => void;
  clearMarks: (which?: 'in' | 'out' | 'both') => void;
  setMode: (m: RangeMode) => void;
  forgetAsset: (assetId: string) => void;
}

const NONE: Marks = { inFrame: null, outFrame: null };

export const useSourceViewer = create<SourceViewerState>()((set, get) => {
  /** Markierungen des aktiven Mediums spiegeln */
  const writeMarks = (m: Marks) => {
    const id = get().activeAssetId;
    set((s) => ({ ...m, marks: id ? { ...s.marks, [id]: m } : s.marks }));
  };
  return {
    open: false,
    activeAssetId: null,
    currentFrame: 0,
    inFrame: null,
    outFrame: null,
    isPlaying: false,
    rate: 1,
    marks: {},
    mode: 'both',

    openAsset: (assetId, startFrame) => {
      const m = get().marks[assetId] ?? NONE;
      set({ open: true, activeAssetId: assetId, ...m, isPlaying: false, rate: 1, currentFrame: startFrame ?? m.inFrame ?? 0 });
    },
    openRange: (assetId, frame, inFrame, outFrame, mode) => {
      const m: Marks = { inFrame, outFrame };
      set((s) => ({ open: true, activeAssetId: assetId, ...m, marks: { ...s.marks, [assetId]: m }, isPlaying: false, rate: 1, currentFrame: Math.max(0, Math.round(frame)), ...(mode ? { mode } : {}) }));
    },
    close: () => set({ open: false, isPlaying: false }),
    setOpen: (open) => set(open ? { open } : { open, isPlaying: false }),
    setFrame: (f) => set({ currentFrame: Math.max(0, Math.round(f)) }),
    setPlaying: (isPlaying, rate) => set({ isPlaying, ...(rate !== undefined ? { rate } : {}) }),
    // In nach Out (oder umgekehrt) macht die Gegenmarke ungültig – wie in gängigen Schnittprogrammen
    setIn: (frame) => {
      const { outFrame } = get();
      const inFrame = Math.max(0, Math.round(frame));
      writeMarks({ inFrame, outFrame: outFrame !== null && outFrame <= inFrame ? null : outFrame });
    },
    setOut: (frame, frames) => {
      const { inFrame } = get();
      const outFrame = Math.max(1, Math.min(Math.round(frame), frames ?? Infinity));
      writeMarks({ inFrame: inFrame !== null && inFrame >= outFrame ? null : inFrame, outFrame });
    },
    clearMarks: (which = 'both') => writeMarks({ inFrame: which === 'out' ? get().inFrame : null, outFrame: which === 'in' ? get().outFrame : null }),
    setMode: (mode) => set({ mode }),
    forgetAsset: (assetId) =>
      set((s) => {
        const marks = { ...s.marks };
        delete marks[assetId];
        return s.activeAssetId === assetId ? { marks, activeAssetId: null, open: s.open, inFrame: null, outFrame: null, isPlaying: false } : { marks };
      }),
  };
});
