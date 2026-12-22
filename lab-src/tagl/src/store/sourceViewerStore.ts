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
  /** Panel hat den Tastaturfokus – nur dann gelten I/O/J/K/L … im Quellmonitor */
  focused: boolean;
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
  setFocused: (f: boolean) => void;
  setFrame: (f: number) => void;
  setPlaying: (p: boolean, rate?: number) => void;
  /** `frames` = Länge des Mediums, für die Out-Grenze am Dateiende */
  setIn: (frame: number) => void;
  setOut: (frame: number, frames?: number | null) => void;
  clearMarks: () => void;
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
    focused: false,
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
    close: () => set({ open: false, focused: false, isPlaying: false }),
    setOpen: (open) => set(open ? { open } : { open, focused: false, isPlaying: false }),
    setFocused: (focused) => set({ focused }),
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
      let outFrame = Math.max(0, Math.round(frame));
      if (frames && outFrame >= frames - 1) outFrame = frames; // letzter Frame → Ende des Mediums
      writeMarks({ inFrame: inFrame !== null && inFrame >= outFrame ? null : inFrame, outFrame });
    },
    clearMarks: () => writeMarks(NONE),
    setMode: (mode) => set({ mode }),
    forgetAsset: (assetId) =>
      set((s) => {
        const marks = { ...s.marks };
        delete marks[assetId];
        return s.activeAssetId === assetId ? { marks, activeAssetId: null, open: s.open, inFrame: null, outFrame: null, isPlaying: false } : { marks };
      }),
  };
});
