// Verknüpfte Clips (Bild + Ton) werden gemeinsam gewählt, solange «Verknüpft» in der Timeline aktiv ist.
import { expandLinks } from '../model/links';
import { useProject } from './projectStore';
import { useUI } from './uiStore';

export function initLinkSelection(): () => void {
  return useUI.subscribe((s, prev) => {
    if (!s.linkSel || s.selection === prev.selection) return;
    const sel = s.selection;
    const full = expandLinks(useProject.getState().project, sel);
    if (full.length === sel.length) return;
    // Wurde ein Clip abgewählt, dessen Partner noch gewählt ist, gehört der Partner ebenfalls raus.
    const removed = prev.selection.filter((id) => !sel.includes(id));
    if (removed.length && sel.length < prev.selection.length) {
      const gone = new Set(expandLinks(useProject.getState().project, removed));
      const kept = sel.filter((id) => !gone.has(id));
      if (kept.length !== sel.length) {
        useUI.getState().select(kept);
        return;
      }
    }
    useUI.getState().select(full);
  });
}
