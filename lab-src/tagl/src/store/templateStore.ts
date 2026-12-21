/**
 * Eigene Einblender-Vorlagen: liegen in localStorage, unabhängig vom Projekt (und damit auch nicht im Undo-Stack).
 * Die reine Logik steckt in model/lowerThird.ts.
 */
import { create } from 'zustand';
import type { CustomLowerThirdTemplate, LowerThirdContent } from '../model/types';
import { TEMPLATE_STORAGE_KEY, createTemplate, deleteTemplate, duplicateTemplate, loadTemplates, renameTemplate, saveTemplates } from '../model/lowerThird';

const storage = (): Storage | undefined => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined; // Zugriff gesperrt
  }
};

interface TemplateState {
  templates: CustomLowerThirdTemplate[];
  /** false, wenn das letzte Speichern fehlschlug (Speicher voll/gesperrt) */
  persisted: boolean;
  add: (name: string, from: LowerThirdContent) => string;
  rename: (id: string, name: string) => void;
  duplicate: (id: string) => void;
  remove: (id: string) => void;
}

export const useTemplates = create<TemplateState>()((set, get) => {
  const commit = (templates: CustomLowerThirdTemplate[]) => set({ templates, persisted: saveTemplates(storage(), templates) });
  return {
    templates: loadTemplates(storage()),
    persisted: true,
    add: (name, from) => {
      const list = createTemplate(get().templates, name, from);
      commit(list);
      return list[list.length - 1].id;
    },
    rename: (id, name) => commit(renameTemplate(get().templates, id, name)),
    duplicate: (id) => commit(duplicateTemplate(get().templates, id)),
    remove: (id) => commit(deleteTemplate(get().templates, id)),
  };
});

// Änderungen aus einem anderen Tab übernehmen
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === TEMPLATE_STORAGE_KEY) useTemplates.setState({ templates: loadTemplates(storage()) });
  });
}
