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
    useUI.getState().select(full);
  });
}

/** Umschalt-Klick: ein verknüpftes Paar wird gemeinsam gewählt bzw. abgewählt. */
export function toggleWithLinks(id: string) {
  const ui = useUI.getState();
  if (!ui.linkSel) return ui.toggle(id);
  const group = expandLinks(useProject.getState().project, [id]);
  const on = ui.selection.includes(id);
  ui.select(on ? ui.selection.filter((x) => !group.includes(x)) : [...ui.selection, ...group.filter((x) => !ui.selection.includes(x))]);
}
