/** «Tonhöhe halten» bedienen: Schalter, Befehl und Dialog, je ein Undo-Schritt */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createProject } from '../../model/defaults';
import { editFromSource } from '../../model/sequence';
import { audioTracks, visualTracks } from '../../model/tracks';
import type { MediaClip } from '../../model/types';
import { setHoldPitch } from '../actions';
import { commands } from '../commands';
import { applySpeed } from '../editing';
import { useProject } from '../projectStore';
import { useUI } from '../uiStore';

const S = useProject.getState;
const held = () => ids.map((id) => (S().project.clips[id] as MediaClip).holdPitch === true);
const steps = () => S().past.length;
let ids: string[] = [];

beforeEach(() => {
  vi.stubGlobal('window', { setTimeout: () => 0 });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  const p = createProject({ fps: 25 });
  p.assets.m = { id: 'm', name: 'm.mp4', kind: 'video', size: 1, lastModified: 0, duration: 40, width: 1920, height: 1080, audio: true };
  const [V] = visualTracks(p), [A] = audioTracks(p);
  ids = [0, 200].flatMap((at) => editFromSource(p, { assetId: 'm', sourceIn: at, sourceOut: at + 100, at, videoTrack: V.id, audioTrack: A.id }, { mode: 'overwrite' }).map((c) => c.id)); // Bild, Ton, Bild, Ton
  S().replace(p);
  useUI.setState({ toasts: [], selection: [], linkSel: true });
});
afterEach(() => vi.unstubAllGlobals());

it('gilt für Bild und Ton zusammen, einzeln bei gelöster Verknüpfung; ein Undo-Schritt', () => {
  const n = steps();
  setHoldPitch([ids[1]], true);
  expect(held()).toEqual([true, true, false, false]);
  expect(steps()).toBe(n + 1);
  S().undo();
  expect(held()).toEqual([false, false, false, false]);
  useUI.setState({ linkSel: false });
  setHoldPitch([ids[1]], true);
  expect(held()).toEqual([false, true, false, false]);
});
it('Befehl: gemischte Auswahl wird zuerst ganz ein-, dann ganz ausgeschaltet', () => {
  const on = () => commands.list().find((c) => c.id === 'clip.holdPitch')!.enabled;
  expect(on()).toBe(false);
  setHoldPitch([ids[1]], true);
  useUI.setState({ selection: ids });
  expect(on()).toBe(true);
  commands.run('clip.holdPitch');
  expect(held()).toEqual([true, true, true, true]);
  commands.run('clip.holdPitch');
  expect(held()).toEqual([false, false, false, false]);
});
it('Dialog: Tempo und Tonhöhe in einem Schritt', () => {
  const n = steps();
  applySpeed([ids[0], ids[1]], 2, { ripple: true, holdPitch: true });
  expect(held()).toEqual([true, true, false, false]);
  expect((S().project.clips[ids[1]] as MediaClip).speed).toBe(2);
  expect(steps()).toBe(n + 1);
});
