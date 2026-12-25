/** Strg+← / Strg+→: gewählten Clip schieben oder gewählten Schnittpunkt trimmen */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createProject } from '../../model/defaults';
import { editFromSource } from '../../model/sequence';
import { audioTracks, visualTracks } from '../../model/tracks';
import { commands } from '../commands';
import { keyCandidates } from '../keys';
import { useProject } from '../projectStore';
import '../selection';
import { useUI } from '../uiStore';

const S = useProject.getState;
let ids: string[][] = [];
const press = (key: string, shiftKey = false) => commands.exec(keyCandidates({ key, code: key, ctrlKey: true, metaKey: false, altKey: false, shiftKey }).map((k) => commands.byKey(k)).find(Boolean)!.id);
/** Anfang und Länge von Bild und Ton eines Paars */
const pos = (n: number) => ids[n].map((id) => [S().project.clips[id].start, S().project.clips[id].duration]);

beforeEach(() => {
  vi.stubGlobal('window', { setTimeout: () => 0 });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  const p = createProject({ fps: 25 });
  p.assets.m = { id: 'm', name: 'm.mp4', kind: 'video', size: 1, lastModified: 0, duration: 40, width: 1920, height: 1080, audio: true };
  const [V] = visualTracks(p), [A] = audioTracks(p);
  // Bild und Ton: 0–100, 200–300
  ids = [0, 200].map((at) => editFromSource(p, { assetId: 'm', sourceIn: at, sourceOut: at + 100, at, videoTrack: V.id, audioTrack: A.id }, { mode: 'overwrite' }).map((c) => c.id));
  S().replace(p);
  useUI.setState({ toasts: [], selection: [], edges: null, linkSel: true });
});
afterEach(() => vi.unstubAllGlobals());

it('Clip gewählt: 1 Frame, mit Umschalt 5, Bild und Ton zusammen, die anderen bleiben', () => {
  useUI.getState().select([ids[1][0]]);
  const n = S().past.length;
  press('ArrowLeft');
  expect(pos(1)).toEqual([[199, 100], [199, 100]]);
  press('ArrowRight', true);
  press('ArrowRight');
  expect(pos(1)).toEqual([[205, 100], [205, 100]]);
  expect(pos(0)).toEqual([[0, 100], [0, 100]]);
  expect(S().past.length).toBe(n + 1); // rasch nacheinander ist ein Undo-Schritt
  S().undo();
  expect(pos(1)).toEqual([[200, 100], [200, 100]]);
});
it('Schnittpunkt gewählt: trimmt wie bisher, der Clip bleibt liegen', () => {
  useUI.getState().selectEdges([{ id: ids[1][0], side: 'l' }], 'trim', true);
  press('ArrowRight');
  expect(pos(1)).toEqual([[201, 99], [200, 100]]);
});
it('am Anfang der Sequenz geht es nicht weiter nach links, ohne Auswahl kommt ein Hinweis', () => {
  useUI.getState().select([ids[0][0]]);
  press('ArrowLeft');
  expect(pos(0)).toEqual([[0, 100], [0, 100]]);
  useUI.getState().clearSelection();
  press('ArrowLeft');
  expect(useUI.getState().toasts.map((t) => t.text).join()).toContain('Zuerst einen Clip oder einen Schnittpunkt wählen');
});
