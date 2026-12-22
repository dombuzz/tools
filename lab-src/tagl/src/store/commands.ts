/**
 * Die Befehle des Editors. Jede Aktion hat eine ID, ein Parameter-Schema und (optional) ein Kürzel; Tastatur,
 * Tests und die Steuerschnittstelle `globalThis.__nleCommands` laufen alle über `commands.run/exec`.
 * Die Befehle rufen die Funktionen aus `actions.ts` auf – dort bleibt die Fachlogik.
 */
import { engine } from '../engine/playback';
import { editPoints, projectDuration } from '../model/ops';
import { timelineApi } from '../ui/timeline/Timeline';
import {
  addDefaultTransition, addTrack, newProject, addCaptionAtPlayhead, exportCaptionsFile, deleteSelection, duplicateSelection, linkSelection, unlinkSelection, nudgeSelected, rollEditAction, saveProjectFile, slideAction, slipAction,
  splitAtPlayhead, threePointFromSource, trimClip,
} from './actions';
import { CommandRegistry } from './commandCore';
import { useProject } from './projectStore';
import { useTransport } from './transportStore';
import { useUI } from './uiStore';

export const commands = new CommandRegistry();
const reg = commands.register.bind(commands);

const fps = () => useProject.getState().project.fps;
const hasSelection = () => useUI.getState().selection.length > 0;
const DELTA = { delta: { type: 'integer', min: -100000, max: 100000, doc: 'Frames; negativ = nach links' } } as const;

/* ---- Oberfläche ---- */
reg({ id: 'ui.palette', label: 'Befehlspalette öffnen', group: 'Ansicht', key: 'Strg+K', run: () => useUI.getState().set({ showPalette: true }) });
reg({ id: 'ui.help', label: 'Tastaturkürzel anzeigen', group: 'Ansicht', key: '?', run: () => useUI.getState().set({ showHelp: true }) });

reg({ id: 'ui.mixer', label: 'Mixer ein-/ausblenden', group: 'Ansicht', run: () => useUI.getState().set({ showMixer: !useUI.getState().showMixer }) });
reg({ id: 'track.addVideo', label: 'Videospur hinzufügen', group: 'Spur', run: () => addTrack('video') });
reg({ id: 'track.addAudio', label: 'Audiospur hinzufügen', group: 'Spur', run: () => addTrack('audio') });
reg({ id: 'track.addGraphic', label: 'Grafikspur hinzufügen', group: 'Spur', run: () => addTrack('graphic') });
reg({ id: 'track.addCaption', label: 'Untertitelspur hinzufügen', group: 'Spur', run: () => addTrack('caption') });
reg({ id: 'caption.addAtPlayhead', label: 'Untertitel am Playhead einfügen', group: 'Untertitel', run: () => addCaptionAtPlayhead() });
reg({ id: 'caption.exportSrt', label: 'Untertitel als SRT exportieren', group: 'Untertitel', run: () => exportCaptionsFile('srt') });
reg({ id: 'caption.exportVtt', label: 'Untertitel als WebVTT exportieren', group: 'Untertitel', run: () => exportCaptionsFile('vtt') });
reg({ id: 'project.new', label: 'Neues Projekt', group: 'Projekt', run: () => newProject() });

/* ---- Transport ---- */
reg({ id: 'transport.toggle', label: 'Wiedergabe / Pause', group: 'Transport', key: 'Leertaste', run: () => engine.toggle() });
reg({ id: 'transport.step', label: 'Frames vor/zurück', group: 'Transport', params: { frames: { type: 'integer', min: -100000, max: 100000 } }, run: (p: { frames: number }) => engine.step(p.frames) });
reg({ id: 'transport.seek', label: 'Zu Frame springen', group: 'Transport', params: { frame: { type: 'integer', min: 0 } }, run: (p: { frame: number }) => engine.seek(p.frame) });
reg({ id: 'transport.frameBack', label: 'Ein Frame zurück', group: 'Transport', key: 'ArrowLeft', run: () => engine.step(-1) });
reg({ id: 'transport.frameForward', label: 'Ein Frame vor', group: 'Transport', key: 'ArrowRight', run: () => engine.step(1) });
reg({ id: 'transport.back10', label: '10 Frames zurück', group: 'Transport', key: 'Umschalt+ArrowLeft', run: () => engine.step(-10) });
reg({ id: 'transport.forward10', label: '10 Frames vor', group: 'Transport', key: 'Umschalt+ArrowRight', run: () => engine.step(10) });
reg({ id: 'transport.shuttleL', label: 'Vorwärts (1x → 2x → 4x)', group: 'Transport', key: 'l', run: () => engine.shuttle('L') });
reg({ id: 'transport.shuttleJ', label: 'Rückwärts (1x → 2x → 4x)', group: 'Transport', key: 'j', run: () => engine.shuttle('J') });
reg({ id: 'transport.shuttleK', label: 'Pause', group: 'Transport', key: 'k', run: () => engine.shuttle('K') });
reg({
  id: 'transport.prevEdit', label: 'Zum vorigen Schnittpunkt', group: 'Transport', key: 'ArrowUp',
  run: () => {
    const f = useTransport.getState().frame;
    const t = [...editPoints(useProject.getState().project)].reverse().find((x) => x < f);
    if (t !== undefined) engine.seek(t);
  },
});
reg({
  id: 'transport.nextEdit', label: 'Zum nächsten Schnittpunkt', group: 'Transport', key: 'ArrowDown',
  run: () => {
    const f = useTransport.getState().frame;
    const t = editPoints(useProject.getState().project).find((x) => x > f);
    if (t !== undefined) engine.seek(t);
  },
});
reg({ id: 'transport.home', label: 'Zum Anfang', group: 'Transport', key: 'Home', run: () => engine.seek(0) });
reg({ id: 'transport.end', label: 'Zum Ende', group: 'Transport', key: 'End', run: () => engine.seek(projectDuration(useProject.getState().project)) });
reg({ id: 'transport.loop', label: 'Schleife an/aus', group: 'Transport', key: 'Umschalt+l', run: () => useTransport.getState().toggleLoop() });
reg({ id: 'transport.follow', label: 'Timeline folgt dem Playhead', group: 'Transport', key: 'f', run: () => useTransport.getState().toggleFollow() });

/* ---- Bearbeiten ---- */
reg({ id: 'edit.undo', label: 'Rückgängig', group: 'Bearbeiten', key: 'Strg+z', run: () => useProject.getState().undo() });
reg({ id: 'edit.redo', label: 'Wiederholen', group: 'Bearbeiten', key: 'Strg+Umschalt+z', alias: ['Strg+y'], run: () => useProject.getState().redo() });
reg({ id: 'edit.split', label: 'Clips am Playhead teilen', group: 'Bearbeiten', key: 's', run: () => splitAtPlayhead() });
reg({ id: 'edit.delete', label: 'Auswahl löschen', group: 'Bearbeiten', key: 'Delete', alias: ['Backspace'], run: () => deleteSelection(false) });
reg({ id: 'edit.rippleDelete', label: 'Ripple-Löschen (Lücke schliesst sich)', group: 'Bearbeiten', key: 'Umschalt+Delete', alias: ['Umschalt+Backspace'], run: () => deleteSelection(true) });
reg({ id: 'edit.duplicate', label: 'Auswahl duplizieren', group: 'Bearbeiten', key: 'Strg+d', enabled: hasSelection, run: () => duplicateSelection() });
reg({ id: 'edit.selectAll', label: 'Alle Clips auswählen', group: 'Bearbeiten', key: 'Strg+a', run: () => useUI.getState().select(Object.keys(useProject.getState().project.clips)) });
reg({ id: 'edit.clearSelection', label: 'Auswahl aufheben', group: 'Bearbeiten', key: 'Escape', run: () => useUI.getState().clearSelection() });
reg({ id: 'edit.transition', label: 'Standard-Übergang (Cross-Dissolve)', group: 'Bearbeiten', key: 't', run: () => addDefaultTransition() });
reg({
  id: 'clip.trim', label: 'Clip trimmen', group: 'Bearbeiten',
  params: { id: { type: 'string' }, start: { type: 'integer', optional: true, min: 0 }, end: { type: 'integer', optional: true, min: 1 } },
  run: (p: { id: string; start?: number; end?: number }) => trimClip(p.id, { start: p.start, end: p.end }),
});

/* ---- Erweiterte Schnittarten ---- */
reg({ id: 'edit.rollEdit', label: 'Roll: Schnitt verschieben', group: 'Schnittarten', params: { leftId: { type: 'string' }, rightId: { type: 'string' }, ...DELTA }, run: (p: { leftId: string; rightId: string; delta: number }) => rollEditAction(p.leftId, p.rightId, p.delta) });
reg({ id: 'edit.slipClip', label: 'Slip: Ausschnitt verschieben', group: 'Schnittarten', params: { id: { type: 'string' }, ...DELTA }, run: (p: { id: string; delta: number }) => slipAction(p.id, p.delta) });
reg({ id: 'edit.slideClip', label: 'Slide: Clip zwischen Nachbarn verschieben', group: 'Schnittarten', params: { id: { type: 'string' }, ...DELTA }, run: (p: { id: string; delta: number }) => slideAction(p.id, p.delta) });
reg({ id: 'edit.rollNext', label: 'Roll am Ende der Auswahl (±Frames)', group: 'Schnittarten', params: DELTA, run: (p: { delta: number }) => nudgeSelected('roll', p.delta) });
reg({ id: 'edit.slipSelected', label: 'Slip der Auswahl (±Frames)', group: 'Schnittarten', params: DELTA, run: (p: { delta: number }) => nudgeSelected('slip', p.delta) });
reg({ id: 'edit.slideSelected', label: 'Slide der Auswahl (±Frames)', group: 'Schnittarten', params: DELTA, run: (p: { delta: number }) => nudgeSelected('slide', p.delta) });
reg({ id: 'edit.rollLeft', label: 'Roll −1 Frame', group: 'Schnittarten', key: 'Strg+ArrowLeft', run: () => nudgeSelected('roll', -1) });
reg({ id: 'edit.rollRight', label: 'Roll +1 Frame', group: 'Schnittarten', key: 'Strg+ArrowRight', run: () => nudgeSelected('roll', 1) });
reg({ id: 'edit.slipLeft', label: 'Slip −1 Frame', group: 'Schnittarten', key: 'Strg+Umschalt+ArrowLeft', run: () => nudgeSelected('slip', -1) });
reg({ id: 'edit.slipRight', label: 'Slip +1 Frame', group: 'Schnittarten', key: 'Strg+Umschalt+ArrowRight', run: () => nudgeSelected('slip', 1) });
reg({ id: 'edit.slideLeft', label: 'Slide −1 Frame', group: 'Schnittarten', key: 'Alt+Umschalt+ArrowLeft', run: () => nudgeSelected('slide', -1) });
reg({ id: 'edit.slideRight', label: 'Slide +1 Frame', group: 'Schnittarten', key: 'Alt+Umschalt+ArrowRight', run: () => nudgeSelected('slide', 1) });
reg({
  id: 'source.threePoint', label: 'Drei-Punkt-Schnitt aus dem Quellmonitor', group: 'Schnittarten',
  params: { anchor: { type: 'string', oneOf: ['in', 'out', 'selection'] }, placement: { type: 'string', oneOf: ['free', 'insert', 'overwrite'], optional: true } },
  run: (p: { anchor: 'in' | 'out' | 'selection'; placement?: 'free' | 'insert' | 'overwrite' }) => threePointFromSource(p.anchor, p.placement),
});
reg({ id: 'source.threePointOut', label: 'Drei-Punkt: Playhead = Timeline-Out (überschreiben)', group: 'Schnittarten', key: 'Strg+,', run: () => threePointFromSource('out', 'overwrite') });
reg({ id: 'source.replaceSelection', label: 'Drei-Punkt: ausgewählten Clip ersetzen', group: 'Schnittarten', key: 'Strg+.', run: () => threePointFromSource('selection') });

/* ---- Werkzeuge & Ansicht ---- */
reg({ id: 'tool.select', label: 'Auswahlwerkzeug', group: 'Werkzeuge', key: 'v', run: () => useUI.getState().setTool('select') });
reg({ id: 'tool.razor', label: 'Rasierklinge', group: 'Werkzeuge', key: 'c', run: () => useUI.getState().setTool('razor') });
reg({ id: 'tool.roll', label: 'Roll-Werkzeug', group: 'Werkzeuge', key: 'r', run: () => useUI.getState().setTool('roll') });
reg({ id: 'tool.slip', label: 'Slip-Werkzeug', group: 'Werkzeuge', key: 'y', run: () => useUI.getState().setTool('slip') });
reg({ id: 'tool.slide', label: 'Slide-Werkzeug', group: 'Werkzeuge', key: 'u', run: () => useUI.getState().setTool('slide') });
reg({ id: 'view.zoomIn', label: 'Timeline vergrössern', group: 'Ansicht', key: '+', alias: ['='], run: () => timelineApi.zoomBy(1.4) });
reg({ id: 'view.zoomOut', label: 'Timeline verkleinern', group: 'Ansicht', key: '-', alias: ['_'], run: () => timelineApi.zoomBy(1 / 1.4) });
reg({ id: 'view.zoomFit', label: 'Alles anzeigen', group: 'Ansicht', key: '\\', run: () => timelineApi.zoomFit() });
reg({ id: 'view.linkSel', label: 'Verknüpfte Auswahl an/aus', group: 'Ansicht', run: () => useUI.getState().toggleLinkSel() });
reg({ id: 'edit.unlink', label: 'Verknüpfung lösen', group: 'Bearbeiten', key: 'Strg+Umschalt+l', enabled: hasSelection, run: () => void unlinkSelection() });
reg({ id: 'edit.link', label: 'Gewählte Clips verknüpfen', group: 'Bearbeiten', enabled: hasSelection, run: () => void linkSelection() });
reg({ id: 'view.snapping', label: 'Magnetisches Einrasten an/aus', group: 'Ansicht', key: 'n', run: () => useUI.getState().toggleSnapping() });

/* ---- Projekt ---- */
reg({ id: 'project.save', label: 'Projekt speichern', group: 'Projekt', key: 'Strg+s', run: () => saveProjectFile() });
reg({ id: 'project.export', label: 'Export-Dialog öffnen', group: 'Projekt', key: 'Strg+e', run: () => useUI.getState().set({ showExport: true }) });

void fps;

/** Steuerschnittstelle für Tests und Automatisierung: `__nleCommands.exec('edit.split')`, `.list()`. */
(globalThis as Record<string, unknown>).__nleCommands = {
  list: () => commands.list(),
  exec: (id: string, params?: unknown) => commands.exec(id, params),
  /** nur lesend: aktuelles Projekt (für Tests) */
  project: () => useProject.getState().project,
};
