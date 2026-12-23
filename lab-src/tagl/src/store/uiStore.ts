import { create } from 'zustand';
import type { KeyProp } from '../model/types';
import type { EdgeRef } from '../model/sequence';

/** Werkzeuge in der Reihenfolge und mit den Tasten von Premiere Pro (siehe TOOLS in store/tools.ts) */
export type Tool =
  | 'select' | 'trackFwd' | 'trackBack' | 'ripple' | 'roll' | 'stretch' | 'razor' | 'slip' | 'slide' | 'pen' | 'hand' | 'zoom' | 'text';
/** Reiter, die sich den Platz links vom Programm teilen */
export type SideTab = 'source' | 'mixer' | 'scopes';
export type PanelId = 'bin' | 'timeline' | 'program' | 'inspector' | SideTab;
export type ScopeId = 'wave' | 'parade' | 'vector';
/** Trimmart eines gewählten Schnittpunkts: normal (Lücke bleibt), Ripple (Folgendes rückt mit), Rollen (beide Seiten) */
export type TrimType = 'trim' | 'ripple' | 'roll';
export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

export interface MenuItem {
  label?: string;
  /** Kürzel zur Anzeige */
  keys?: string;
  run?: () => void;
  disabled?: boolean;
  checked?: boolean;
  /** Trennlinie */
  sep?: boolean;
}

/** Offene Dialoge (ausser Export/Hilfe/Palette) */
export type DialogState =
  | { kind: 'speed'; ids: string[] }
  | { kind: 'gain'; ids: string[] }
  | { kind: 'paste' }
  | { kind: 'marker'; id: string }
  | { kind: 'frame'; from: 'program' | 'source' }
  | { kind: 'fit'; mode: 'insert' | 'overwrite' };

interface UIState {
  selection: string[];
  /** gewählte Schnittpunkte (Klick auf eine Kante); `exact` = mit Alt gewählt, ohne verknüpfte Partner */
  edges: { refs: EdgeRef[]; type: TrimType; exact?: boolean } | null;
  /** gewählte Lücke */
  gap: { trackId: string; start: number; end: number } | null;
  /** gewählter Übergang */
  transition: { clipId: string; side: 'in' | 'out' } | null;
  tool: Tool;
  /** aktives Bedienfeld (blauer Rahmen); bestimmt, ob I/O/J/K/L … die Quelle oder die Sequenz steuern */
  focus: PanelId;
  maximized: PanelId | null;
  /** Timeline-Zoom: Pixel pro Frame */
  pxPerFrame: number;
  snapping: boolean;
  /** Verknüpfte Clips (Bild + Ton) gemeinsam auswählen und bearbeiten */
  linkSel: boolean;
  /** Quell-Zuordnung: undefined = Vorgabe (V1/A1), null = aus */
  patchV: string | null | undefined;
  patchA: string | null | undefined;
  /** Spurhöhen in px (Bild-/Untertitelspuren, Tonspuren) */
  heightV: number;
  heightA: number;
  /** Pegelautomation in der Timeline zeigen, je Spur; ohne Eintrag erscheint sie, sobald es eine gibt */
  autoLines: Record<string, boolean>;
  safeMargins: boolean;
  /** Zoomstufe des Programmmonitors; 0 = einpassen, 1 = ein Bildpixel je Bildschirmpixel */
  monitorZoom: number;
  timelineH: number;
  toasts: Toast[];
  menu: { x: number; y: number; items: MenuItem[] } | null;
  dialog: DialogState | null;
  showExport: boolean;
  showHelp: boolean;
  showPalette: boolean;
  /** sichtbarer Reiter links vom Programm */
  side: SideTab;
  /** aufgeklappte Video-Scopes, mindestens einer */
  scopes: ScopeId[];
  /** im Mixer aufgeklappt: Kompressor (für alle Spuren), Effekte (für beide Busse), Ducking */
  compOpen: boolean;
  fxOpen: boolean;
  duckOpen: boolean;
  /** zählt hoch, wenn das Suchfeld der Medien den Fokus bekommen soll */
  findMedia: number;
  /** Medium, das im Media-Bin gezeigt werden soll */
  revealAsset: string | null;
  /** Getippte Ziffer, mit der eine Timecode-Eingabe beginnt */
  tcEntry: string | null;
  relinkDismissed: boolean;
  /** Medien mit gemerktem Datei-Handle, die einen Klick für die Zugriffserlaubnis brauchen */
  pendingHandleAccess: number;
  /** Eigenschaft, deren Keyframe-Kurve im Inspector bearbeitet wird */
  curveProp: KeyProp | null;
  /** Clips wählen; Gruppen und (bei «Verknüpft») Partner kommen automatisch dazu, `exact` unterdrückt das (Alt-Klick) */
  select: (ids: string[], exact?: boolean) => void;
  toggle: (id: string, exact?: boolean) => void;
  clearSelection: () => void;
  selectEdges: (refs: EdgeRef[], type: TrimType, exact?: boolean) => void;
  prune: (exists: (id: string) => boolean) => void;
  setTool: (t: Tool) => void;
  setFocus: (p: PanelId) => void;
  setZoom: (ppf: number) => void;
  toggleSnapping: () => void;
  toggleLinkSel: () => void;
  toggleScope: (id: ScopeId) => void;
  setTimelineH: (h: number) => void;
  toast: (text: string, kind?: Toast['kind']) => void;
  set: (p: Partial<UIState>) => void;
}

let toastId = 1;
export const MIN_PPF = 0.02;
export const MAX_PPF = 48;
export const TRACK_H_MIN = 34;
export const TRACK_H_MAX = 160;

/** Erweitert eine Auswahl um Gruppe/Verknüpfung; wird von selection.ts gesetzt (vermeidet einen Importkreis). */
let expander: (ids: string[], links: boolean) => string[] = (ids) => ids;
export const setSelectionExpander = (f: typeof expander) => void (expander = f);

/* Bedien-Einstellungen, die einen Neustart überdauern (nur dieser Browser) */
const PREF_KEY = 'tagl-ui';
const PREFS = ['snapping', 'linkSel', 'heightV', 'heightA', 'safeMargins', 'timelineH', 'scopes', 'compOpen', 'fxOpen', 'duckOpen'] as const;
function loadPrefs(): Partial<UIState> {
  try {
    const raw = JSON.parse(localStorage.getItem(PREF_KEY) ?? '{}');
    const out: Record<string, unknown> = {};
    for (const k of ['snapping', 'linkSel', 'safeMargins', 'compOpen', 'fxOpen', 'duckOpen']) if (typeof raw[k] === 'boolean') out[k] = raw[k];
    for (const k of ['heightV', 'heightA']) if (typeof raw[k] === 'number') out[k] = Math.max(TRACK_H_MIN, Math.min(TRACK_H_MAX, raw[k]));
    const scopes = (['wave', 'parade', 'vector'] as const).filter((k) => Array.isArray(raw.scopes) && raw.scopes.includes(k));
    if (scopes.length) out.scopes = scopes;
    if (typeof raw.timelineH === 'number') out.timelineH = Math.max(180, Math.min(1200, raw.timelineH));
    return out as Partial<UIState>;
  } catch {
    return {};
  }
}

const NO_SUB = { edges: null, gap: null, transition: null };

export const useUI = create<UIState>()((set, get) => ({
  selection: [],
  ...NO_SUB,
  linkSel: true,
  tool: 'select',
  focus: 'timeline',
  maximized: null,
  pxPerFrame: 3,
  snapping: true,
  patchV: undefined,
  patchA: undefined,
  heightV: 60,
  heightA: 60,
  autoLines: {},
  safeMargins: false,
  monitorZoom: 0,
  timelineH: 340,
  toasts: [],
  menu: null,
  dialog: null,
  showExport: false,
  showHelp: false,
  showPalette: false,
  side: 'source',
  scopes: ['wave', 'parade', 'vector'],
  compOpen: false,
  fxOpen: false,
  duckOpen: false,
  findMedia: 0,
  revealAsset: null,
  tcEntry: null,
  relinkDismissed: false,
  pendingHandleAccess: 0,
  curveProp: null,
  ...loadPrefs(),
  select: (ids, exact = false) => set({ selection: exact ? ids : expander(ids, get().linkSel), ...NO_SUB }),
  toggle: (id, exact = false) => {
    const s = get().selection;
    const unit = exact ? [id] : expander([id], get().linkSel);
    set({ selection: s.includes(id) ? s.filter((x) => !unit.includes(x)) : [...s, ...unit.filter((x) => !s.includes(x))], ...NO_SUB });
  },
  clearSelection: () => {
    const s = get();
    if (s.selection.length || s.edges || s.gap || s.transition) set({ selection: [], ...NO_SUB });
  },
  selectEdges: (refs, type, exact = false) => set({ selection: [], gap: null, transition: null, edges: refs.length ? { refs, type, exact } : null }),
  prune: (exists) => {
    const { selection: s, edges, transition } = get();
    const n = s.filter(exists);
    const patch: Partial<UIState> = {};
    if (n.length !== s.length) patch.selection = n;
    if (edges && !edges.refs.every((e) => exists(e.id))) patch.edges = null;
    if (transition && !exists(transition.clipId)) patch.transition = null;
    if (Object.keys(patch).length) set(patch);
  },
  setTool: (tool) => set({ tool }),
  setFocus: (focus) => {
    // Quelle, Audio-Mixer und Scopes teilen sich einen Platz (Reiter): aktiv = sichtbar
    const side = focus === 'source' || focus === 'mixer' || focus === 'scopes' ? focus : get().side;
    if (get().focus !== focus || get().side !== side) set({ focus, side });
  },
  setZoom: (ppf) => set({ pxPerFrame: Math.min(MAX_PPF, Math.max(MIN_PPF, ppf)) }),
  toggleSnapping: () => set({ snapping: !get().snapping }),
  toggleLinkSel: () => set({ linkSel: !get().linkSel }),
  toggleScope: (id) => {
    const has = get().scopes;
    const next = (['wave', 'parade', 'vector'] as const).filter((k) => has.includes(k) !== (k === id));
    if (next.length) set({ scopes: next });
  },
  setTimelineH: (h) => set({ timelineH: Math.round(h) }),
  toast: (text, kind = 'info') => {
    const id = toastId++;
    // dieselbe Meldung nicht stapeln (z. B. gehaltene Taste)
    set({ toasts: [...get().toasts.filter((t) => t.text !== text).slice(-3), { id, text, kind }] });
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), kind === 'error' ? 6000 : 3500);
  },
  set: (p) => set(p),
}));

let prefTimer: ReturnType<typeof setTimeout> | undefined;
useUI.subscribe((s, prev) => {
  if (PREFS.every((k) => s[k] === prev[k])) return;
  clearTimeout(prefTimer);
  prefTimer = setTimeout(() => {
    try {
      const u = useUI.getState();
      localStorage.setItem(PREF_KEY, JSON.stringify(Object.fromEntries(PREFS.map((k) => [k, u[k]]))));
    } catch {
      /* Speicher nicht verfügbar */
    }
  }, 300);
});
