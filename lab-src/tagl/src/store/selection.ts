/** Auswahl-Logik: verknüpfte und gruppierte Clips werden gemeinsam gewählt (solange «Verknüpft» aktiv ist). */
import { expandSelection } from '../model/links';
import { useProject } from './projectStore';
import { setSelectionExpander } from './uiStore';

setSelectionExpander((ids, links) => expandSelection(useProject.getState().project, ids, links));
