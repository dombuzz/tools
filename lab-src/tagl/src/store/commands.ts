/**
 * Die Befehle des Editors. Jede Aktion hat eine ID, ein Parameter-Schema und (optional) ein Kürzel; Tastatur, Kontextmenüs,
 * Befehlssuche, Hilfe, Tests und die Steuerschnittstelle `globalThis.__nleCommands` laufen alle über `commands.run/exec`.
 * Kürzel: Standardbelegung von Adobe Premiere Pro (Windows). Abweichungen gibt es nur, wo der Browser eine Kombination
 * nicht hergibt (Strg+N/T/W, Strg+Umschalt+T/N), die Funktion hier nicht existiert, bei der Richtung von ↑ und ↓ (`AHEAD`, `BACK`)
 * und bei Strg+← / Strg+→, die auch gewählte Clips schieben (in Premiere nur Schnittpunkte).
 */
import { engine } from '../engine/playback';
import { sourcePlayer } from '../engine/sourcePlayer';
import { FADER_MIN_DB, dbToLin, hasAudio } from '../model/audioMix';
import { BUS_FX_RANGE } from '../model/busFx';
import { COMP_RANGE } from '../model/compressor';
import { DUCK_RANGE, isDucked } from '../model/ducking';
import { EASE_PRESETS } from '../model/keyframes';
import { rangeOf } from '../model/markers';
import { clipEnd, projectDuration } from '../model/ops';
import type { Range } from '../model/params';
import { ROLES, cleanRole, hasSound } from '../model/sound';
import { sequencesOf } from '../model/tabs';
import { trackLabel } from '../model/tracks';
import { CUT_TRANSITIONS, TRANSITION_LABELS } from '../model/transitions';
import type { BusFx, BusId, Ducking, TrackCompressor } from '../model/types';
import * as A from './actions';
import * as E from './editing';
import * as Q from './sequences';
import * as S from './sound';
import { CommandRegistry } from './commandCore';
import { captionsFromText, hasTranscript } from './handoff';
import { toggleProgramFullscreen, toggleProgramWindow } from './programWindow';
import { useProject } from './projectStore';
import { useSourceViewer } from './sourceViewerStore';
import { timelineApi } from './timelineApi';
import { TOOLS } from './tools';
import { useTransport } from './transportStore';
import { TRACK_H_MAX, TRACK_H_MIN, useUI, type PanelId } from './uiStore';

export const commands = new CommandRegistry();
const reg = commands.register.bind(commands);

/** Pfeiltasten entlang der Zeit: ↑ vorwärts, ↓ zurück, gleich wie in Tun (Wunsch der Redaktion). Premiere hat es umgekehrt: dafür nur diese zwei Werte tauschen */
const AHEAD = 'ArrowUp', BACK = 'ArrowDown';

const P = () => useProject.getState().project;
const UI = () => useUI.getState();
const T = () => useTransport.getState();
const hasSelection = () => UI().selection.length > 0;
/** Gewählte Clips mit Ton */
const soundClips = () => UI().selection.map((id) => useProject.getState().project.clips[id]).filter((c) => !!c && hasSound(c));
const DELTA = { delta: { type: 'integer', min: -100000, max: 100000, doc: 'Frames; negativ = nach links' } } as const;
const src = E.sourceActive;

/* ---- Projekt ---- */
reg({ id: 'project.new', label: 'Neues Projekt', group: 'Projekt', key: 'Strg+Alt+n', run: () => A.newProject() });
reg({ id: 'project.open', label: 'Projekt öffnen …', group: 'Projekt', key: 'Strg+o', run: () => A.pickProjectFile() });
reg({ id: 'project.save', label: 'Projekt speichern', group: 'Projekt', key: 'Strg+s', run: () => A.saveProjectFile() });
reg({ id: 'project.import', label: 'Medien importieren …', group: 'Projekt', key: 'Strg+i', run: () => void A.pickAndImport() });
reg({ id: 'project.export', label: 'Medien exportieren …', group: 'Projekt', key: 'Strg+m', alias: ['Strg+e'], run: () => UI().set({ showExport: true }) });
reg({ id: 'project.exportFrame', label: 'Frame exportieren …', group: 'Projekt', key: 'Strg+Umschalt+e', run: () => UI().set({ dialog: { kind: 'frame', from: src() ? 'source' : 'program' } }) });

/* ---- Bearbeiten ---- */
reg({ id: 'edit.undo', label: 'Rückgängig', group: 'Bearbeiten', key: 'Strg+z', run: () => useProject.getState().undo() });
reg({ id: 'edit.redo', label: 'Wiederholen', group: 'Bearbeiten', key: 'Strg+Umschalt+z', alias: ['Strg+y'], run: () => useProject.getState().redo() });
reg({ id: 'edit.cut', label: 'Ausschneiden', group: 'Bearbeiten', key: 'Strg+x', enabled: hasSelection, run: () => E.cutSelection() });
reg({ id: 'edit.copy', label: 'Kopieren', group: 'Bearbeiten', key: 'Strg+c', enabled: hasSelection, run: () => void E.copySelection() });
reg({ id: 'edit.paste', label: 'Einfügen am Playhead (überschreibt)', group: 'Bearbeiten', key: 'Strg+v', run: () => E.pasteClips(false) });
reg({ id: 'edit.pasteInsert', label: 'Einfügen mit Verschieben', group: 'Bearbeiten', key: 'Strg+Umschalt+v', run: () => E.pasteClips(true) });
reg({ id: 'edit.pasteAttributes', label: 'Attribute einfügen …', group: 'Bearbeiten', key: 'Strg+Alt+v', enabled: () => hasSelection() && E.hasClipboard(), run: () => UI().set({ dialog: { kind: 'paste' } }) });
reg({ id: 'edit.delete', label: 'Löschen (Lücke bleibt)', group: 'Bearbeiten', key: 'Delete', alias: ['Backspace'], run: () => E.deleteSelection(false) });
reg({ id: 'edit.rippleDelete', label: 'Löschen und Lücke schliessen (Ripple)', group: 'Bearbeiten', key: 'Umschalt+Delete', alias: ['Alt+Backspace', 'Umschalt+Backspace'], run: () => E.deleteSelection(true) });
reg({ id: 'edit.duplicate', label: 'Auswahl duplizieren', group: 'Bearbeiten', key: 'Strg+Umschalt+/', alias: ['Strg+/', 'Strg+?', 'Strg+>'], enabled: hasSelection, run: () => E.duplicateSelection() });
reg({ id: 'edit.selectAll', label: 'Alles auswählen', group: 'Bearbeiten', key: 'Strg+a', run: () => E.selectAll() });
reg({ id: 'edit.clearSelection', label: 'Auswahl aufheben', group: 'Bearbeiten', key: 'Strg+Umschalt+a', alias: ['Escape'], run: () => UI().clearSelection() });

/* ---- Clip ---- */
reg({ id: 'clip.speed', label: 'Geschwindigkeit/Dauer …', group: 'Clip', key: 'Strg+r', enabled: hasSelection, run: () => UI().set({ dialog: { kind: 'speed', ids: UI().selection } }) });
reg({
  id: 'clip.holdPitch', label: 'Tonhöhe halten (bei anderem Tempo)', group: 'Clip', enabled: () => soundClips().length > 0,
  run: () => A.setHoldPitch(soundClips().map((c) => c.id), !soundClips().every((c) => c.holdPitch)),
});
reg({ id: 'clip.gain', label: 'Audioverstärkung …', group: 'Clip', key: 'g', enabled: hasSelection, run: () => UI().set({ dialog: { kind: 'gain', ids: UI().selection } }) });
for (const [id, key, alias, d] of [
  ['volDown', '[', ['Strg+Alt+[', 'Alt+['], -1], ['volUp', ']', ['Strg+Alt+]', 'Alt+]'], 1],
  ['volDownMany', '{', ['Strg+Alt+{', 'Alt+{'], -6], ['volUpMany', '}', ['Strg+Alt+}', 'Alt+}'], 6],
] as const) reg({ id: `clip.${id}`, label: `Clip-Lautstärke ${d > 0 ? '+' : '−'}${Math.abs(d)} dB`, group: 'Clip', key, alias: [...alias], enabled: hasSelection, run: () => E.changeGain(UI().selection, (g) => Math.max(g, 1e-3) * 10 ** (d / 20), 'Clip-Lautstärke', 'clipvol') });
reg({ id: 'source.insert', label: 'Quelle einfügen (Folgendes rückt nach hinten)', group: 'Clip', key: ',', run: () => void E.editFromSource('insert') });
reg({ id: 'source.overwrite', label: 'Quelle überschreiben', group: 'Clip', key: '.', run: () => void E.editFromSource('overwrite') });
reg({ id: 'clip.enable', label: 'Clip aktivieren/deaktivieren', group: 'Clip', key: 'Umschalt+e', enabled: hasSelection, run: () => E.toggleEnabled() });
reg({ id: 'clip.link', label: 'Verknüpfung lösen/herstellen', group: 'Clip', key: 'Strg+l', enabled: hasSelection, run: () => E.toggleLink() });
reg({ id: 'clip.group', label: 'Gruppieren', group: 'Clip', key: 'Strg+g', enabled: hasSelection, run: () => E.groupSelection() });
reg({ id: 'clip.ungroup', label: 'Gruppierung aufheben', group: 'Clip', key: 'Strg+Umschalt+g', enabled: hasSelection, run: () => E.ungroupSelection() });
reg({ id: 'clip.join', label: 'Durchgehende Schnitte verbinden', group: 'Clip', run: () => E.joinThrough() });
reg({ id: 'clip.detachAudio', label: 'Eingebetteten Ton auf eigene Spuren legen', group: 'Clip', enabled: () => E.canDetachAudio(), run: () => void E.detachAudio() });
reg({ id: 'clip.resetAttributes', label: 'Attribute zurücksetzen', group: 'Clip', enabled: hasSelection, run: () => A.resetAttributes(UI().selection) });

/* ---- Sequenz ---- */
reg({ id: 'seq.addEdit', label: 'Schnitt am Playhead', group: 'Sequenz', key: 'Strg+k', run: () => void E.addEdit(false) });
reg({ id: 'seq.addEditAll', label: 'Schnitt am Playhead auf allen Spuren', group: 'Sequenz', key: 'Strg+Umschalt+k', run: () => void E.addEdit(true) });
reg({ id: 'seq.lift', label: 'Heben (In bis Out leeren)', group: 'Sequenz', key: ';', alias: ['ö'], run: () => E.liftOrExtract('lift') });
reg({ id: 'seq.extract', label: 'Extrahieren (In bis Out entfernen, Lücke schliessen)', group: 'Sequenz', key: "'", alias: ['ä'], run: () => E.liftOrExtract('extract') });
reg({ id: 'seq.rippleTrimPrev', label: 'Vom vorigen Schnitt bis Playhead entfernen (Ripple)', group: 'Sequenz', key: 'q', run: () => E.rippleTrimToPlayhead('prev') });
reg({ id: 'seq.rippleTrimNext', label: 'Vom Playhead bis zum nächsten Schnitt entfernen (Ripple)', group: 'Sequenz', key: 'w', run: () => E.rippleTrimToPlayhead('next') });
reg({ id: 'seq.extendPrev', label: 'Vorigen Schnitt zum Playhead rollen', group: 'Sequenz', key: 'Umschalt+q', run: () => E.extendToPlayhead('prev') });
reg({ id: 'seq.extendNext', label: 'Nächsten Schnitt zum Playhead rollen', group: 'Sequenz', key: 'Umschalt+w', run: () => E.extendToPlayhead('next') });
reg({ id: 'seq.trimPrev', label: 'Vom vorigen Schnitt bis Playhead leeren', group: 'Sequenz', key: 'Strg+Alt+q', run: () => E.trimToPlayhead('prev') });
reg({ id: 'seq.trimNext', label: 'Vom Playhead bis zum nächsten Schnitt leeren', group: 'Sequenz', key: 'Strg+Alt+w', run: () => E.trimToPlayhead('next') });
reg({ id: 'seq.closeGaps', label: 'Alle Lücken schliessen', group: 'Sequenz', run: () => E.closeAllGaps() });
reg({ id: 'seq.videoTransition', label: 'Videoüberblendung anwenden', group: 'Sequenz', key: 'Strg+d', run: () => E.applyTransition('video') });
for (const k of CUT_TRANSITIONS.slice(1)) reg({ id: `seq.transition.${k}`, label: `Übergang «${TRANSITION_LABELS[k]}» anwenden`, group: 'Sequenz', run: () => E.applyTransition('video', k) });
reg({ id: 'seq.audioTransition', label: 'Audioüberblendung anwenden', group: 'Sequenz', key: 'Strg+Umschalt+d', run: () => E.applyTransition('audio') });
reg({ id: 'seq.transitions', label: 'Standardüberblendungen auf Auswahl', group: 'Sequenz', key: 'Umschalt+d', run: () => E.applyTransitionsToSelection() });
reg({ id: 'seq.linearLight', label: 'Linear-Light ein/aus (mit Licht statt mit Farbwerten mischen)', group: 'Sequenz', run: () => A.setLinearLight(P().colorSpace !== 'linear') });
reg({ id: 'seq.matchFrame', label: 'Match Frame (Bild in der Quelle zeigen)', group: 'Sequenz', key: 'f', run: () => E.matchFrame() });
reg({ id: 'seq.reverseMatchFrame', label: 'Quellbild in der Sequenz suchen', group: 'Sequenz', key: 'Umschalt+r', run: () => E.reverseMatchFrame() });
reg({ id: 'seq.addCaptionTrack', label: 'Untertitelspur hinzufügen', group: 'Sequenz', key: 'Strg+Alt+a', run: () => A.addTrack('caption') });
reg({ id: 'seq.addCaption', label: 'Untertitel am Playhead einfügen', group: 'Sequenz', key: 'Strg+Alt+c', run: () => A.addCaptionAtPlayhead() });
reg({ id: 'seq.nextCaption', label: 'Nächster Untertitel', group: 'Sequenz', key: `Strg+Alt+${AHEAD}`, run: () => A.goToCaption(1) });
reg({ id: 'seq.prevCaption', label: 'Voriger Untertitel', group: 'Sequenz', key: `Strg+Alt+${BACK}`, run: () => A.goToCaption(-1) });
reg({ id: 'track.addVideo', label: 'Videospur hinzufügen', group: 'Sequenz', run: () => A.addTrack('video') });
reg({ id: 'track.addAudio', label: 'Audiospur hinzufügen', group: 'Sequenz', run: () => A.addTrack('audio') });
reg({ id: 'track.addGraphic', label: 'Grafikspur hinzufügen', group: 'Sequenz', run: () => A.addTrack('graphic') });
reg({ id: 'track.removeEmpty', label: 'Leere Spuren löschen', group: 'Sequenz', run: () => A.removeEmptyTracks() });
reg({ id: 'caption.exportSrt', label: 'Untertitel als SRT exportieren', group: 'Sequenz', run: () => A.exportCaptionsFile('srt') });
reg({ id: 'caption.fromText', label: 'Untertitel aus dem O-Ton-Text', group: 'Sequenz', enabled: () => UI().selection.some((id) => hasTranscript(P().clips[id])), run: () => captionsFromText(UI().selection) });
reg({ id: 'caption.exportVtt', label: 'Untertitel als WebVTT exportieren', group: 'Sequenz', run: () => A.exportCaptionsFile('vtt') });

/* ---- Trimmen ---- */
reg({ id: 'trim.cycle', label: 'Nächsten Schnittpunkt wählen / Trimmart wechseln', group: 'Trimmen', key: 'Umschalt+t', run: () => E.cycleTrim() });
reg({ id: 'trim.extend', label: 'Gewählten Schnitt bis Playhead verlängern', group: 'Trimmen', key: 'e', run: () => E.extendSelected() });
for (const [id, key, d, label] of [
  ['back', 'Strg+ArrowLeft', -1, 'Clip oder Schnittpunkt 1 Frame nach links'], ['fwd', 'Strg+ArrowRight', 1, 'Clip oder Schnittpunkt 1 Frame nach rechts'],
  ['backMany', 'Strg+Umschalt+ArrowLeft', -5, 'Clip oder Schnittpunkt 5 Frames nach links'], ['fwdMany', 'Strg+Umschalt+ArrowRight', 5, 'Clip oder Schnittpunkt 5 Frames nach rechts'],
] as const) reg({ id: `trim.${id}`, label, group: 'Trimmen', key, run: () => E.shiftSelected(d) });
for (const [id, key, d, label] of [
  ['left', 'Alt+ArrowLeft', -1, 'Auswahl 1 Frame nach links'], ['right', 'Alt+ArrowRight', 1, 'Auswahl 1 Frame nach rechts'],
  ['leftMany', 'Alt+Umschalt+ArrowLeft', -5, 'Auswahl 5 Frames nach links'], ['rightMany', 'Alt+Umschalt+ArrowRight', 5, 'Auswahl 5 Frames nach rechts'],
] as const) reg({ id: `nudge.${id}`, label, group: 'Trimmen', key, run: () => E.nudgeSelection(d) });
reg({ id: 'nudge.up', label: 'Auswahl eine Spur nach oben', group: 'Trimmen', key: 'Alt+ArrowUp', run: () => E.nudgeSelection(0, 1) });
reg({ id: 'nudge.down', label: 'Auswahl eine Spur nach unten', group: 'Trimmen', key: 'Alt+ArrowDown', run: () => E.nudgeSelection(0, -1) });
for (const [i, d, dir] of [[0, -1, 'links'], [1, 1, 'rechts'], [2, -5, 'links'], [3, 5, 'rechts']] as const) {
  const id = ['left', 'right', 'leftMany', 'rightMany'][i];
  const n = `${Math.abs(d)} Frame${Math.abs(d) > 1 ? 's' : ''}`;
  // Slip wie beim Ziehen: Material nach links = späterer Ausschnitt
  reg({ id: `slip.${id}`, label: `Slip ${n} nach ${dir} (${d < 0 ? 'späterer' : 'früherer'} Ausschnitt)`, group: 'Trimmen', key: `Strg+Alt+${i > 1 ? 'Umschalt+' : ''}${d < 0 ? 'ArrowLeft' : 'ArrowRight'}`, run: () => void E.slipSlideSelected('slip', -d) });
}
for (const [i, d, dir] of [[0, -1, 'links'], [1, 1, 'rechts'], [2, -5, 'links'], [3, 5, 'rechts']] as const) {
  const n = `${Math.abs(d)} Frame${Math.abs(d) > 1 ? 's' : ''}`;
  reg({ id: `slide.${['left', 'right', 'leftMany', 'rightMany'][i]}`, label: `Slide ${n} nach ${dir}`, group: 'Trimmen', key: `Alt+${i > 1 ? 'Umschalt+' : ''}${d < 0 ? ',' : '.'}`, run: () => void E.slipSlideSelected('slide', d) });
}

/* ---- Marken und In/Out ---- */
reg({ id: 'mark.in', label: 'In setzen', group: 'Marken', key: 'i', run: () => E.setMark('in') });
reg({ id: 'mark.out', label: 'Out setzen', group: 'Marken', key: 'o', run: () => E.setMark('out') });
reg({ id: 'mark.clip', label: 'Clip markieren', group: 'Marken', key: 'x', run: () => E.markClip() });
reg({ id: 'mark.selection', label: 'Auswahl markieren', group: 'Marken', key: '/', run: () => E.markSelection() });
reg({ id: 'mark.goIn', label: 'Zu In', group: 'Marken', key: 'Umschalt+i', run: () => E.goToMark('in') });
reg({ id: 'mark.goOut', label: 'Zu Out', group: 'Marken', key: 'Umschalt+o', run: () => E.goToMark('out') });
reg({ id: 'mark.clearIn', label: 'In löschen', group: 'Marken', key: 'Strg+Umschalt+i', run: () => E.clearMark('in') });
reg({ id: 'mark.clearOut', label: 'Out löschen', group: 'Marken', key: 'Strg+Umschalt+o', run: () => E.clearMark('out') });
reg({ id: 'mark.clear', label: 'In und Out löschen', group: 'Marken', key: 'Strg+Umschalt+x', alias: ['Alt+x'], run: () => E.clearMark('both') });
reg({ id: 'marker.add', label: 'Marke setzen (nochmals M: bearbeiten)', group: 'Marken', key: 'm', run: () => E.markerAtPlayhead() });
reg({ id: 'marker.next', label: 'Zur nächsten Marke', group: 'Marken', key: 'Umschalt+m', run: () => E.goToMarker(1) });
reg({ id: 'marker.prev', label: 'Zur vorigen Marke', group: 'Marken', key: 'Strg+Umschalt+m', run: () => E.goToMarker(-1) });
reg({ id: 'marker.delete', label: 'Marke am Playhead löschen', group: 'Marken', key: 'Strg+Alt+m', run: () => E.deleteMarker() });
reg({ id: 'marker.deleteAll', label: 'Alle Marken löschen', group: 'Marken', key: 'Strg+Alt+Umschalt+m', run: () => E.deleteAllMarkers() });

/* ---- Wiedergabe und Navigation (Quelle oder Sequenz, je nach aktivem Bedienfeld) ---- */
reg({ id: 'transport.toggle', label: 'Wiedergabe/Stopp', group: 'Wiedergabe', key: 'Leertaste', run: () => (src() ? sourcePlayer.toggle() : engine.toggle()) });
reg({
  id: 'transport.inOut', label: 'Von In bis Out abspielen', group: 'Wiedergabe', key: 'Strg+Umschalt+Leertaste',
  run: () => {
    if (src()) return sourcePlayer.playRange();
    const r = rangeOf(P(), projectDuration(P()));
    engine.play(1, r ? { from: r.a, to: r.b } : { from: 0 });
  },
});
reg({
  id: 'transport.toOut', label: 'Vom Playhead bis Out abspielen', group: 'Wiedergabe', key: 'Strg+Leertaste',
  run: () => {
    const out = P().outPoint;
    engine.play(1, out !== undefined && out > T().frame ? { to: out } : undefined);
  },
});
reg({
  id: 'transport.around', label: 'Um den Playhead abspielen', group: 'Wiedergabe', key: 'Umschalt+k', alias: ['Umschalt+Leertaste'],
  run: () => engine.play(1, { from: Math.max(0, T().frame - 2 * P().fps), to: T().frame + 2 * P().fps, back: true }),
});
reg({ id: 'transport.shuttleL', label: 'Vorwärts (1× → 2× → 4×)', group: 'Wiedergabe', key: 'l', run: () => (src() ? sourcePlayer.shuttle('L') : engine.shuttle('L')) });
reg({ id: 'transport.shuttleJ', label: 'Rückwärts (1× → 2× → 4×)', group: 'Wiedergabe', key: 'j', run: () => (src() ? sourcePlayer.shuttle('J') : engine.shuttle('J')) });
reg({ id: 'transport.shuttleK', label: 'Anhalten', group: 'Wiedergabe', key: 'k', run: () => (src() ? sourcePlayer.pause() : engine.pause()) });
reg({ id: 'transport.slowL', label: 'Langsam vorwärts', group: 'Wiedergabe', key: 'Umschalt+l', run: () => (src() ? sourcePlayer.play(0.25) : engine.shuttleSlow('L')) });
reg({ id: 'transport.slowJ', label: 'Langsam rückwärts', group: 'Wiedergabe', key: 'Umschalt+j', run: () => (src() ? sourcePlayer.play(-0.25) : engine.shuttleSlow('J')) });
const step = (d: number) => (src() ? sourcePlayer.step(d) : engine.step(d));
reg({ id: 'transport.frameBack', label: 'Ein Frame zurück', group: 'Wiedergabe', key: 'ArrowLeft', run: () => step(-1) });
reg({ id: 'transport.frameForward', label: 'Ein Frame vor', group: 'Wiedergabe', key: 'ArrowRight', run: () => step(1) });
reg({ id: 'transport.back5', label: '5 Frames zurück', group: 'Wiedergabe', key: 'Umschalt+ArrowLeft', run: () => step(-5) });
reg({ id: 'transport.forward5', label: '5 Frames vor', group: 'Wiedergabe', key: 'Umschalt+ArrowRight', run: () => step(5) });
reg({ id: 'transport.step', label: 'Frames vor/zurück', group: 'Wiedergabe', params: { frames: { type: 'integer', min: -100000, max: 100000 } }, run: (p: { frames: number }) => engine.step(p.frames) });
reg({ id: 'transport.seek', label: 'Zu Frame springen', group: 'Wiedergabe', params: { frame: { type: 'integer', min: 0 } }, run: (p: { frame: number }) => engine.seek(p.frame) });
reg({ id: 'transport.prevEdit', label: 'Zum vorigen Schnitt (Zielspuren)', group: 'Wiedergabe', key: BACK, run: () => E.goToEdit(-1) });
reg({ id: 'transport.nextEdit', label: 'Zum nächsten Schnitt (Zielspuren)', group: 'Wiedergabe', key: AHEAD, run: () => E.goToEdit(1) });
reg({ id: 'transport.prevEditAny', label: 'Zum vorigen Schnitt auf beliebiger Spur', group: 'Wiedergabe', key: `Umschalt+${BACK}`, run: () => E.goToEdit(-1, true) });
reg({ id: 'transport.nextEditAny', label: 'Zum nächsten Schnitt auf beliebiger Spur', group: 'Wiedergabe', key: `Umschalt+${AHEAD}`, run: () => E.goToEdit(1, true) });
reg({ id: 'transport.home', label: 'Zum Anfang', group: 'Wiedergabe', key: 'Home', run: () => (src() ? (sourcePlayer.pause(), sourcePlayer.seekFrame(0)) : engine.seek(0)) });
reg({ id: 'transport.end', label: 'Zum Ende', group: 'Wiedergabe', key: 'End', run: () => (src() ? (sourcePlayer.pause(), sourcePlayer.seekFrame((sourcePlayer.frames() ?? 1) - 1)) : engine.seek(projectDuration(P()))) });
reg({ id: 'transport.clipStart', label: 'Zum Anfang des gewählten Clips', group: 'Wiedergabe', key: 'Umschalt+Home', run: () => E.goToClipEdge('start') });
reg({ id: 'transport.clipEnd', label: 'Zum Ende des gewählten Clips', group: 'Wiedergabe', key: 'Umschalt+End', run: () => E.goToClipEdge('end') });
reg({ id: 'transport.nextGap', label: 'Zur nächsten Lücke', group: 'Wiedergabe', key: 'Umschalt+;', run: () => E.goToGap(1) });
reg({ id: 'transport.prevGap', label: 'Zur vorigen Lücke', group: 'Wiedergabe', key: 'Strg+Umschalt+;', run: () => E.goToGap(-1) });
reg({ id: 'transport.loop', label: 'Schleife an/aus', group: 'Wiedergabe', run: () => T().toggleLoop() });
reg({ id: 'transport.follow', label: 'Timeline folgt dem Playhead', group: 'Wiedergabe', run: () => T().toggleFollow() });
reg({ id: 'transport.scrubAudio', label: 'Ton beim Scrubben an/aus', group: 'Wiedergabe', key: 'Umschalt+s', run: () => T().toggleScrubAudio() });

/* ---- Auswahl in der Timeline ---- */
reg({ id: 'select.atPlayhead', label: 'Clip am Playhead auswählen', group: 'Timeline', key: 'd', run: () => E.selectAtPlayhead() });
reg({ id: 'select.next', label: 'Nächsten Clip auswählen', group: 'Timeline', key: `Strg+${AHEAD}`, run: () => E.selectNeighbor(1) });
reg({ id: 'select.prev', label: 'Vorigen Clip auswählen', group: 'Timeline', key: `Strg+${BACK}`, run: () => E.selectNeighbor(-1) });
reg({ id: 'view.snapping', label: 'In Timeline einrasten an/aus', group: 'Timeline', key: 's', run: () => UI().toggleSnapping() });
reg({ id: 'view.linkSel', label: 'Verknüpfte Auswahl an/aus', group: 'Timeline', run: () => UI().toggleLinkSel() });
reg({ id: 'view.zoomIn', label: 'Timeline vergrössern', group: 'Timeline', key: '=', alias: ['+'], run: () => timelineApi.zoomBy(1.5) });
reg({ id: 'view.zoomOut', label: 'Timeline verkleinern', group: 'Timeline', key: '-', run: () => timelineApi.zoomBy(1 / 1.5) });
reg({ id: 'view.zoomFit', label: 'Ganze Sequenz zeigen (nochmals: zurück)', group: 'Timeline', key: '\\', alias: ['Strg+Alt+\\'], run: () => timelineApi.zoomFit() });
reg({ id: 'view.pageNext', label: 'Eine Bildschirmseite weiter', group: 'Timeline', key: 'PageDown', run: () => timelineApi.page(1) });
reg({ id: 'view.pagePrev', label: 'Eine Bildschirmseite zurück', group: 'Timeline', key: 'PageUp', run: () => timelineApi.page(-1) });
const heights = (v: number, a: number) => UI().set({ heightV: Math.max(TRACK_H_MIN, Math.min(TRACK_H_MAX, v)), heightA: Math.max(TRACK_H_MIN, Math.min(TRACK_H_MAX, a)) });
reg({ id: 'view.tracksExpand', label: 'Alle Spuren aufklappen', group: 'Timeline', key: 'Umschalt+=', run: () => heights(96, 96) });
reg({ id: 'view.tracksCollapse', label: 'Alle Spuren minimieren', group: 'Timeline', key: 'Umschalt+-', alias: ['_'], run: () => heights(TRACK_H_MIN, TRACK_H_MIN) });
reg({ id: 'view.audioTaller', label: 'Audiospuren höher', group: 'Timeline', key: 'Alt+=', alias: ['Alt++'], run: () => heights(UI().heightV, UI().heightA + 16) });
reg({ id: 'view.audioShorter', label: 'Audiospuren niedriger', group: 'Timeline', key: 'Alt+-', run: () => heights(UI().heightV, UI().heightA - 16) });
reg({ id: 'view.videoTaller', label: 'Videospuren höher', group: 'Timeline', run: () => heights(UI().heightV + 16, UI().heightA) });
reg({ id: 'view.videoShorter', label: 'Videospuren niedriger', group: 'Timeline', run: () => heights(UI().heightV - 16, UI().heightA) });

/* ---- Werkzeuge ---- */
for (const t of TOOLS) reg({ id: `tool.${t.id}`, label: `Werkzeug: ${t.label}`, group: 'Werkzeuge', key: t.key, run: () => UI().setTool(t.id) });

/* ---- Fenster ---- */
const panel = (id: PanelId) => () => UI().setFocus(id);
reg({ id: 'panel.bin', label: 'Bedienfeld Medien', group: 'Fenster', key: 'Umschalt+1', run: panel('bin') });
reg({ id: 'panel.find', label: 'Medien suchen', group: 'Fenster', key: 'Umschalt+f', run: () => (UI().setFocus('bin'), UI().set({ findMedia: UI().findMedia + 1 })) });
reg({ id: 'panel.source', label: 'Quellmonitor', group: 'Fenster', key: 'Umschalt+2', run: panel('source') });
reg({ id: 'panel.timeline', label: 'Timeline (nochmals: nächste Sequenz)', group: 'Fenster', key: 'Umschalt+3', run: () => (UI().focus === 'timeline' ? Q.cycleSequence(1) : UI().setFocus('timeline')) });
reg({ id: 'panel.program', label: 'Programmmonitor', group: 'Fenster', key: 'Umschalt+4', run: panel('program') });
reg({ id: 'panel.inspector', label: 'Inspector', group: 'Fenster', key: 'Umschalt+5', run: panel('inspector') });
reg({ id: 'ui.mixer', label: 'Audio-Mixer (nochmals: Quellmonitor)', group: 'Fenster', key: 'Umschalt+6', run: () => UI().setFocus(UI().side === 'mixer' ? 'source' : 'mixer') });
reg({ id: 'ui.scopes', label: 'Video-Scopes (nochmals: Quellmonitor)', group: 'Fenster', key: 'Umschalt+7', run: () => UI().setFocus(UI().side === 'scopes' ? 'source' : 'scopes') });
reg({
  id: 'panel.maximize', label: 'Aktives Bedienfeld maximieren/zurück', group: 'Fenster', key: '`', alias: ['ü', 'Umschalt+`'],
  run: () => {
    const { maximized, focus } = UI();
    UI().set({ maximized: maximized ? null : focus });
  },
});
reg({
  id: 'view.fullscreen', label: 'Programm im Vollbild', group: 'Fenster', key: 'Strg+`', alias: ['Strg+ü'],
  run: () => {
    if (toggleProgramFullscreen()) return; // ein eigenes Programmfenster ist offen
    if (document.fullscreenElement) return void document.exitFullscreen();
    // Die ganze Seite geht ins Vollbild (Menüs und Dialoge bleiben bedienbar), der Programmmonitor füllt sie
    const before = UI().maximized;
    const leave = () => {
      if (document.fullscreenElement) return;
      document.removeEventListener('fullscreenchange', leave);
      UI().set({ maximized: before });
    };
    document.documentElement.requestFullscreen().then(
      () => {
        UI().setFocus('program');
        UI().set({ maximized: 'program' });
        document.addEventListener('fullscreenchange', leave);
      },
      () => UI().toast('Vollbild ist in diesem Browser nicht möglich', 'error'),
    );
  },
});
reg({ id: 'view.programWindow', label: 'Programm in eigenem Fenster (zweiter Monitor) öffnen/schliessen', group: 'Fenster', key: 'Strg+Umschalt+`', alias: ['Strg+Umschalt+ü', 'Strg+Umschalt+è'], run: () => toggleProgramWindow() });
reg({ id: 'view.safeMargins', label: 'Sichere Ränder ein-/ausblenden', group: 'Fenster', run: () => UI().set({ safeMargins: !UI().safeMargins }) });
reg({ id: 'ui.palette', label: 'Befehle und Tastaturkürzel suchen', group: 'Fenster', key: 'Strg+Alt+k', run: () => UI().set({ showPalette: true }) });
reg({ id: 'ui.help', label: 'Tastaturkürzel anzeigen', group: 'Fenster', key: 'F1', alias: ['?'], run: () => UI().set({ showHelp: true }) });

/* ---- Mit Parametern (Automatisierung, Tests) ---- */
reg({ id: 'clip.select', label: 'Clips wählen', group: 'Automatisierung', params: { ids: { type: 'string', doc: 'IDs, mit Komma getrennt' }, exact: { type: 'boolean', optional: true } }, run: (p: { ids: string; exact?: boolean }) => UI().select(p.ids.split(',').filter((id) => P().clips[id]), p.exact) });
reg({ id: 'edge.select', label: 'Schnittpunkt wählen', group: 'Automatisierung', params: { id: { type: 'string' }, side: { type: 'string', oneOf: ['l', 'r'] }, type: { type: 'string', oneOf: ['trim', 'ripple', 'roll'] } }, run: (p: { id: string; side: 'l' | 'r'; type: 'trim' | 'ripple' | 'roll' }) => A.selectEdge(p.id, p.side, p.type) });
reg({ id: 'edge.trim', label: 'Gewählten Schnittpunkt verschieben', group: 'Automatisierung', params: DELTA, run: (p: { delta: number }) => E.trimSelected(p.delta) });
reg({
  id: 'track.gainKey', label: 'Spur-Pegel-Keyframe setzen', group: 'Automatisierung',
  params: { track: { type: 'string', doc: 'Spurkennung, z. B. A1' }, frame: { type: 'integer', min: 0 }, db: { type: 'number', min: -100, max: 6 }, curve: { type: 'string', oneOf: EASE_PRESETS.map((x) => x.id), optional: true } },
  run: (p: { track: string; frame: number; db: number; curve?: string }) => {
    const t = P().tracks.find((x) => trackLabel(P(), x.id) === p.track);
    if (!t || !hasAudio(t)) return void UI().toast(`Spur ${p.track} nicht gefunden`, 'error');
    A.putTrackKey(t.id, p.frame, dbToLin(p.db), EASE_PRESETS.find((x) => x.id === p.curve));
  },
});
reg({ id: 'track.clearGainKeys', label: 'Pegelautomation einer Spur löschen', group: 'Automatisierung', params: { track: { type: 'string', doc: 'Spurkennung, z. B. A1' } }, run: (p: { track: string }) => {
  const t = P().tracks.find((x) => trackLabel(P(), x.id) === p.track);
  if (t) A.clearTrackAutomation(t.id);
} });
const TRACK = { type: 'string', doc: 'Spurkennung, z. B. A1' } as const;
const ROLE = { type: 'string', oneOf: [...ROLES.map((r) => r.id), 'none'] } as const;
const BUS = { type: 'string', oneOf: ['A', 'B'] } as const;
const DB = { type: 'number', min: -100, max: 6 } as const;
/** Spur mit Ton über ihre Kennung ändern */
const onAudioTrack = (label: string, run: (id: string) => void) => {
  const t = P().tracks.find((x) => trackLabel(P(), x.id) === label);
  if (t && hasAudio(t)) run(t.id);
  else UI().toast(`Spur ${label} nicht gefunden`, 'error');
};
/** Parameter, der wegbleiben darf: Dann behält der Regler seinen Wert */
const knob = ([min, max]: Range, doc: string) => ({ type: 'number', optional: true, min, max, doc }) as const;
reg({
  id: 'track.compressor', label: 'Kompressor einer Spur einstellen', group: 'Automatisierung',
  params: { track: TRACK, threshold: knob(COMP_RANGE.threshold, 'dB; 0 = greift nie ein'), ratio: knob(COMP_RANGE.ratio, 'n:1'), attack: knob(COMP_RANGE.attack, 'Sekunden'), release: knob(COMP_RANGE.release, 'Sekunden'), makeup: knob(COMP_RANGE.makeup, 'dB') },
  run: ({ track, ...patch }: { track: string } & Partial<TrackCompressor>) => onAudioTrack(track, (id) => A.setTrackCompressor(id, patch, false)),
});
reg({
  id: 'track.send', label: 'Send einer Spur einstellen', group: 'Automatisierung', params: { track: TRACK, bus: BUS, db: { ...DB, doc: 'unter −60 = aus' } },
  run: (p: { track: string; bus: BusId; db: number }) => onAudioTrack(p.track, (id) => A.setTrackSend(id, p.bus, p.db < FADER_MIN_DB ? 0 : dbToLin(p.db), false)),
});
reg({ id: 'bus.gain', label: 'Pegel eines Aux-Busses einstellen', group: 'Automatisierung', params: { bus: BUS, db: DB }, run: (p: { bus: BusId; db: number }) => A.setBusGain(p.bus, dbToLin(p.db), false) });
reg({ id: 'bus.mute', label: 'Aux-Bus stumm schalten oder öffnen', group: 'Automatisierung', params: { bus: BUS }, run: (p: { bus: BusId }) => A.toggleBusMute(p.bus) });
reg({
  id: 'bus.fx', label: 'Effekte eines Aux-Busses einstellen (EQ, Echo, Hall)', group: 'Automatisierung',
  params: {
    bus: BUS,
    lowGainDb: knob(BUS_FX_RANGE.lowGainDb, 'dB'), midGainDb: knob(BUS_FX_RANGE.midGainDb, 'dB'), highGainDb: knob(BUS_FX_RANGE.highGainDb, 'dB'),
    echoTime: knob(BUS_FX_RANGE.echoTime, 'Sekunden'), echoFeedback: knob(BUS_FX_RANGE.echoFeedback, 'Pegel je Wiederholung, linear'), echoMix: knob(BUS_FX_RANGE.echoMix, '0 = Original, 1 = nur Echo'),
    reverbTime: knob(BUS_FX_RANGE.reverbTime, 'Sekunden'), reverbTone: knob(BUS_FX_RANGE.reverbTone, 'Hz'), reverbMix: knob(BUS_FX_RANGE.reverbMix, '0 = Original, 1 = nur Hall'),
  },
  run: ({ bus, ...patch }: { bus: BusId } & Partial<BusFx>) => A.setBusFx(bus, patch, false),
});
const openTabs = () => sequencesOf(P()).filter((s) => !s.closed).length;
reg({ id: 'tab.new', label: 'Neue Sequenz', group: 'Sequenz', run: () => Q.newSequence() });
reg({ id: 'tab.duplicate', label: 'Sequenz duplizieren', group: 'Sequenz', run: () => Q.duplicateSequence() });
reg({ id: 'tab.next', label: 'Nächste Sequenz', group: 'Sequenz', enabled: () => openTabs() > 1, run: () => Q.cycleSequence(1) });
reg({ id: 'tab.previous', label: 'Vorige Sequenz', group: 'Sequenz', enabled: () => openTabs() > 1, run: () => Q.cycleSequence(-1) });
reg({ id: 'tab.close', label: 'Tab der Sequenz schliessen', group: 'Sequenz', enabled: () => openTabs() > 1, run: () => Q.closeSequence() });
reg({ id: 'tab.delete', label: 'Sequenz löschen', group: 'Sequenz', enabled: () => sequencesOf(P()).length > 1, run: () => Q.deleteSequence() });
/** Sequenz über Kennung oder Namen */
const onSequence = (which: string, run: (id: string) => void) => {
  const s = sequencesOf(P()).find((x) => x.id === which) ?? sequencesOf(P()).find((x) => x.name === which);
  if (s) run(s.id);
  else UI().toast(`Sequenz «${which}» nicht gefunden`, 'error');
};
const SEQ = { type: 'string', doc: 'Name oder Kennung' } as const;
reg({ id: 'tab.open', label: 'Sequenz öffnen', group: 'Automatisierung', params: { sequence: SEQ }, run: (p: { sequence: string }) => onSequence(p.sequence, Q.openSequence) });
reg({ id: 'tab.insert', label: 'Sequenz als Clip in die offene einsetzen', group: 'Automatisierung', params: { sequence: SEQ }, run: (p: { sequence: string }) => onSequence(p.sequence, (id) => void A.appendAtPlayhead({ type: 'sequence', sequenceId: id })) });
reg({ id: 'tab.rename', label: 'Sequenz umbenennen', group: 'Automatisierung', params: { sequence: SEQ, name: { type: 'string' } }, run: (p: { sequence: string; name: string }) => onSequence(p.sequence, (id) => Q.renameSequence(id, p.name)) });

reg({ id: 'sound.measure', label: 'Lautheit messen (EBU R128)', group: 'Sequenz', run: () => void S.measureSound() });
reg({ id: 'sound.match', label: 'Lautheit angleichen (Rollen, Master auf −23 LUFS)', group: 'Sequenz', run: () => void S.matchSound() });
reg({ id: 'sound.duck', label: 'Ducking erzeugen', group: 'Sequenz', run: () => void S.duck() });
reg({ id: 'sound.unduck', label: 'Ducking entfernen', group: 'Sequenz', enabled: () => P().tracks.some(isDucked), run: () => S.unduck() });
reg({ id: 'track.role', label: 'Rolle einer Spur setzen', group: 'Automatisierung', params: { track: TRACK, role: { ...ROLE, doc: 'none = keine' } }, run: (p: { track: string; role: string }) => onAudioTrack(p.track, (id) => S.chooseTrackRole(id, cleanRole(p.role))) });
reg({ id: 'clip.role', label: 'Rolle der gewählten Clips setzen', group: 'Automatisierung', enabled: hasSelection, params: { role: { ...ROLE, doc: 'none = wie die Spur' } }, run: (p: { role: string }) => S.chooseClipRole(UI().selection, cleanRole(p.role)) });
reg({
  id: 'sound.ducking', label: 'Werte des Duckings einstellen', group: 'Automatisierung',
  params: { threshold: knob(DUCK_RANGE.threshold, 'dB'), reduction: knob(DUCK_RANGE.reduction, 'dB'), attack: knob(DUCK_RANGE.attack, 'Sekunden'), release: knob(DUCK_RANGE.release, 'Sekunden') },
  run: (patch: Partial<Ducking>) => S.setDucking(patch, false),
});
reg({ id: 'bus.reset', label: 'Aux-Bus zurücksetzen (Pegel, Mute, Effekte)', group: 'Automatisierung', params: { bus: BUS }, run: (p: { bus: BusId }) => A.resetBus(p.bus) });

/** Steuerschnittstelle für Tests und Automatisierung: `__nleCommands.exec('seq.addEdit')`, `.list()`. */
(globalThis as Record<string, unknown>).__nleCommands = {
  list: () => commands.list(),
  exec: (id: string, params?: unknown) => commands.exec(id, params),
  /** nur lesend: aktuelles Projekt, UI- und Quellzustand (für Tests) */
  project: () => useProject.getState().project,
  ui: () => {
    const u = UI();
    return { selection: u.selection, edges: u.edges, gap: u.gap, tool: u.tool, focus: u.focus, frame: T().frame, playing: T().playing, ppf: u.pxPerFrame, heightV: u.heightV, heightA: u.heightA, dialog: u.dialog, maximized: u.maximized };
  },
  source: () => {
    const s = useSourceViewer.getState();
    return { asset: s.activeAssetId, frame: s.currentFrame, in: s.inFrame, out: s.outFrame, mode: s.mode };
  },
  duration: () => projectDuration(P()),
  clipEnd: (id: string) => clipEnd(P().clips[id]),
};
