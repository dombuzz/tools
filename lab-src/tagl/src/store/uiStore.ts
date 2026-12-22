import { create } from 'zustand';

export type Tool = 'select' | 'razor' | 'roll' | 'slip' | 'slide';
export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

interface UIState {
  selection: string[];
  tool: Tool;
  /** Timeline-Zoom: Pixel pro Frame */
  pxPerFrame: number;
  snapping: boolean;
  /** Verknüpfte Clips (Bild + Ton) gemeinsam auswählen und bearbeiten */
  linkSel: boolean;
  timelineH: number;
  toasts: Toast[];
  showExport: boolean;
  showHelp: boolean;
  showPalette: boolean;
  showMixer: boolean;
  relinkDismissed: boolean;
  /** Medien mit gemerktem Datei-Handle, die einen Klick für die Zugriffserlaubnis brauchen */
  pendingHandleAccess: number;
  /** Eigenschaft, deren Keyframe-Kurve im Inspector bearbeitet wird */
  curveProp: import('../model/types').AnimProp | null;
  select: (ids: string[]) => void;
  toggle: (id: string) => void;
  clearSelection: () => void;
  prune: (exists: (id: string) => boolean) => void;
  setTool: (t: Tool) => void;
  setZoom: (ppf: number) => void;
  toggleSnapping: () => void;
  toggleLinkSel: () => void;
  setTimelineH: (h: number) => void;
  toast: (text: string, kind?: Toast['kind']) => void;
  set: (p: Partial<UIState>) => void;
}

let toastId = 1;
export const MIN_PPF = 0.02;
export const MAX_PPF = 48;

export const useUI = create<UIState>()((set, get) => ({
  selection: [],
  linkSel: true,
  tool: 'select',
  pxPerFrame: 3,
  snapping: true,
  timelineH: 340,
  toasts: [],
  showExport: false,
  showHelp: false,
  showPalette: false,
  showMixer: false,
  relinkDismissed: false,
  pendingHandleAccess: 0,
  curveProp: null,
  select: (ids) => set({ selection: ids }),
  toggle: (id) => {
    const s = get().selection;
    set({ selection: s.includes(id) ? s.filter((x) => x !== id) : [...s, id] });
  },
  clearSelection: () => set({ selection: [] }),
  prune: (exists) => {
    const s = get().selection;
    const n = s.filter(exists);
    if (n.length !== s.length) set({ selection: n });
  },
  setTool: (tool) => set({ tool }),
  setZoom: (ppf) => set({ pxPerFrame: Math.min(MAX_PPF, Math.max(MIN_PPF, ppf)) }),
  toggleSnapping: () => set({ snapping: !get().snapping }),
  toggleLinkSel: () => set({ linkSel: !get().linkSel }),
  setTimelineH: (h) => set({ timelineH: Math.round(h) }),
  toast: (text, kind = 'info') => {
    const id = toastId++;
    set({ toasts: [...get().toasts, { id, text, kind }] });
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), kind === 'error' ? 6000 : 3000);
  },
  set: (p) => set(p),
}));
