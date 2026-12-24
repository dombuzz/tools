/**
 * Sequenz-Tabs im Store. Öffnen und Schliessen ändern nur die Ansicht; Anlegen, Duplizieren, Umbenennen und Löschen sind Undo-Schritte.
 * Playhead und Ausschnitt der Timeline merkt sich der Browser je Sequenz, solange die Seite offen ist.
 */
import { engine } from '../engine/playback';
import { sourceFrame } from '../model/clipTime';
import { nestedUses } from '../model/nesting';
import * as ops from '../model/ops';
import * as tabs from '../model/tabs';
import { cancelSound, useSound } from './sound';
import { useProject } from './projectStore';
import { timelineApi, type TimelineView } from './timelineApi';
import { useTransport } from './transportStore';
import { useUI } from './uiStore';

const store = useProject.getState;
const active = () => tabs.activeSequence(store().project).id;

export const openSequence = (id: string) => store().view('Sequenz geöffnet', (d) => tabs.activate(d, id));
/** Sequenz eines verschachtelten Clips öffnen, auch wenn ihr Tab geschlossen ist. `at` = Bild hier, zu dem der Playhead dort springt */
export function openNested(clipId: string, at?: number): boolean {
  const p = store().project;
  const c = p.clips[clipId];
  if (c?.kind !== 'sequence') return false;
  const seconds = at === undefined ? null : sourceFrame(c, Math.max(0, Math.min(at - c.start, c.duration - 1))) / p.fps;
  openSequence(c.sequenceId);
  if (seconds !== null && active() === c.sequenceId) engine.seek(Math.floor(seconds * store().project.fps + 1e-6));
  return true;
}
export const closeSequence = (id = active()) => store().view('Tab geschlossen', (d) => tabs.closeSequence(d, id));
/** zum nächsten oder vorigen offenen Tab, reihum */
export function cycleSequence(dir: 1 | -1): void {
  const open = tabs.sequencesOf(store().project).filter((s) => !s.closed);
  const i = open.findIndex((s) => s.id === active());
  openSequence(open[(i + dir + open.length) % open.length].id);
}

export const newSequence = (name?: string) => store().commit('Neue Sequenz', (d) => void tabs.addSequence(d, name));
export const duplicateSequence = (id = active()) => store().commit('Sequenz duplizieren', (d) => void tabs.duplicateSequence(d, id));
export const renameSequence = (id: string, name: string) => store().commit('Sequenz umbenennen', (d) => tabs.renameSequence(d, id, name));
export function deleteSequence(id = active()): void {
  const s = tabs.sequencesOf(store().project).find((x) => x.id === id);
  if (!s || tabs.sequencesOf(store().project).length < 2) return;
  const uses = nestedUses(store().project, id);
  const n = uses.reduce((sum, u) => sum + u.clips, 0);
  const where = uses.map((u) => `«${u.sequence.name}»`).join(', ');
  if (n && !window.confirm(`«${s.name}» liegt als Clip in ${where} (${n} ${n === 1 ? 'Clip' : 'Clips'}). Sequenz samt ${n === 1 ? 'diesem Clip' : 'diesen Clips'} löschen?`)) return;
  if (store().commit('Sequenz löschen', (d) => void ops.deleteSequence(d, id))) useUI.getState().toast(`Sequenz «${s.name}» gelöscht (Strg+Z macht es rückgängig)`);
}

/* ------------------------------------------------- Ansicht je Sequenz */

const views = new Map<string, TimelineView & { frame: number }>();
useProject.subscribe((s, prev) => {
  if (s.project === prev.project) return;
  const [from, to] = [tabs.activeSequence(prev.project).id, tabs.activeSequence(s.project).id];
  if (from === to) return;
  const now = timelineApi.view();
  views.set(from, { ...now, frame: useTransport.getState().frame });
  const v = views.get(to) ?? { ppf: now.ppf, left: 0, top: 0, frame: 0 };
  useTransport.getState().setFrame(v.frame);
  timelineApi.setView(v);
  useUI.setState({ selection: [], edges: null, gap: null, transition: null, curveProp: null });
  // Eine Messung der anderen Sequenz gilt hier nicht
  cancelSound();
  useSound.setState({ report: null, note: '' });
});
