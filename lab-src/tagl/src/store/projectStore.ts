import { create } from 'zustand';
import { normalizeGroups } from '../model/groups';
import { pruneTransitions } from '../model/transitions';
import { pruneLinks } from '../model/links';
import { produce } from 'immer';
import type { Project } from '../model/types';
import { createProject } from '../model/defaults';
import { useUI } from './uiStore';

/**
 * Projektzustand + Undo/Redo.
 * Jede Änderung läuft durch commit(): Immer erzeugt ein neues unveränderliches Projekt mit
 * struktureller Teilung, der History-Stack hält nur Referenzen (kein Deep-Copy).
 * `coalesce` fasst schnelle Folge-Änderungen derselben Quelle (Slider, Drag im Preview) zu EINEM Undo-Schritt zusammen.
 * `amend` ergänzt den letzten Schritt um etwas, das erst noch gerechnet werden musste: Es gilt nur, wenn das Projekt seither dasselbe ist.
 */
const MAX_HISTORY = 200;
const COALESCE_MS = 1000;

interface Entry {
  project: Project;
  label: string;
}

interface ProjectState {
  project: Project;
  past: Entry[];
  future: Entry[];
  dirty: boolean;
  coalesceKey: string | null;
  coalesceAt: number;
  commit: (label: string, recipe: (draft: Project) => void, opts?: { coalesce?: string; amend?: Project }) => boolean;
  /** Nächste Änderung beginnt einen eigenen Undo-Schritt, auch bei gleichem `coalesce` (z. B. «Zurücksetzen» nach Schieben) */
  breakCoalesce: () => void;
  undo: () => void;
  redo: () => void;
  replace: (p: Project) => void;
  markSaved: () => void;
}

function pruneSelection(p: Project) {
  useUI.getState().prune((id) => id in p.clips);
}

export const useProject = create<ProjectState>()((set, get) => ({
  project: createProject(),
  past: [],
  future: [],
  dirty: false,
  coalesceKey: null,
  coalesceAt: 0,

  commit: (label, recipe, opts) => {
    const s = get();
    const next = produce(s.project, (d) => {
      recipe(d);
      normalizeGroups(d); // Spurgruppen konsistent halten
      pruneLinks(d);
      pruneTransitions(d); // Übergänge nach jeder Änderung auf Gültigkeit prüfen (Nachbarn, Dauer)
    });
    if (next === s.project) return false;
    const now = Date.now();
    // Mauszüge («drag:…») bleiben ein Schritt, auch wenn zwischendurch kurz angehalten wird
    const merge = opts?.amend ? opts.amend === s.project && s.past.length > 0 : !!opts?.coalesce && opts.coalesce === s.coalesceKey && (opts.coalesce.startsWith('drag:') || now - s.coalesceAt < COALESCE_MS);
    set({
      project: next,
      past: merge ? s.past : [...s.past.slice(-(MAX_HISTORY - 1)), { project: s.project, label }],
      future: [],
      dirty: true,
      coalesceKey: opts?.coalesce ?? null,
      coalesceAt: now,
    });
    pruneSelection(next);
    return true;
  },

  breakCoalesce: () => set({ coalesceKey: null }),

  undo: () => {
    const s = get();
    const e = s.past[s.past.length - 1];
    if (!e) return;
    set({
      project: e.project,
      past: s.past.slice(0, -1),
      future: [...s.future, { project: s.project, label: e.label }],
      dirty: true,
      coalesceKey: null,
    });
    pruneSelection(e.project);
  },

  redo: () => {
    const s = get();
    const e = s.future[s.future.length - 1];
    if (!e) return;
    set({
      project: e.project,
      future: s.future.slice(0, -1),
      past: [...s.past, { project: s.project, label: e.label }],
      dirty: true,
      coalesceKey: null,
    });
    pruneSelection(e.project);
  },

  replace: (project) => {
    set({ project, past: [], future: [], dirty: false, coalesceKey: null });
    pruneSelection(project);
  },

  markSaved: () => set({ dirty: false }),
}));
