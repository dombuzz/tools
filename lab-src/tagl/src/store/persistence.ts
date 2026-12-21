import { useProject } from './projectStore';
import { parseProject, serializeProject } from '../model/serialize';

const KEY = 'nle-web:autosave';

/** Autosave in localStorage (nur Projektmodell; Medien müssen nach einem Neustart neu verknüpft werden). */
export function initPersistence() {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) {
      const p = parseProject(saved);
      if (Object.keys(p.clips).length > 0 || Object.keys(p.assets).length > 0) useProject.getState().replace(p);
    }
  } catch {
    /* defekter oder fehlender Autosave: ignorieren */
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  useProject.subscribe((s, prev) => {
    if (s.project === prev.project) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        localStorage.setItem(KEY, serializeProject(s.project));
      } catch {
        /* Speicher voll / nicht verfügbar */
      }
    }, 1500);
  });
}
