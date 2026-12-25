/** ↑ / ↓: von Schnitt zu Schnitt, im Stillstand und während der Wiedergabe */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { engine } from '../../engine/playback';
import { createProject } from '../../model/defaults';
import { editFromSource } from '../../model/sequence';
import { audioTracks, visualTracks } from '../../model/tracks';
import { commands } from '../commands';
import { keyCandidates } from '../keys';
import { useProject } from '../projectStore';
import { useTransport } from '../transportStore';
import { useUI } from '../uiStore';

const at = () => useTransport.getState().frame;
/** Taste drücken wie in `bindShortcuts`, liefert den Playhead danach */
const press = (key: string, shiftKey = false) => {
  const cmd = keyCandidates({ key, code: key, ctrlKey: false, metaKey: false, altKey: false, shiftKey }).map((k) => commands.byKey(k)).find(Boolean);
  commands.exec(cmd!.id);
  return at();
};
let now = 0;
/** Zeit vergeht, die Wiedergabe läuft mit */
const wait = (ms: number) => {
  now += ms;
  const t = useTransport.getState();
  if (t.playing) t.setFrame(Math.round(t.frame + (t.rate * 25 * ms) / 1000));
};

beforeEach(() => {
  vi.stubGlobal('window', { setTimeout: () => 0 });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(engine, 'seek').mockImplementation((f) => useTransport.getState().setFrame(f));
  const p = createProject({ fps: 25 });
  p.assets.m = { id: 'm', name: 'm.mp4', kind: 'video', size: 1, lastModified: 0, duration: 40, width: 1920, height: 1080, audio: true };
  const [V] = visualTracks(p), [A] = audioTracks(p);
  // 50–100, 100–175, Lücke, 200–300
  for (const [from, to] of [[50, 100], [100, 175], [200, 300]]) editFromSource(p, { assetId: 'm', sourceIn: from, sourceOut: to, at: from, videoTrack: V.id, audioTrack: A.id }, { mode: 'overwrite' });
  useProject.getState().replace(p);
  useUI.setState({ toasts: [], selection: [] });
  now += 10_000;
  useTransport.setState({ frame: 0, playing: false, rate: 1 });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useTransport.setState({ frame: 0, playing: false, rate: 1 });
});

it('↑ geht vorwärts, ↓ zurück: jeder Anfang und jedes Ende, am Schluss bleibt der Playhead stehen, vorn kommt noch der Anfang', () => {
  expect([1, 2, 3, 4, 5, 6].map(() => press('ArrowUp'))).toEqual([50, 100, 175, 200, 300, 300]);
  expect([1, 2, 3, 4, 5, 6].map(() => press('ArrowDown'))).toEqual([200, 175, 100, 50, 0, 0]);
  expect(press('ArrowUp', true)).toBe(50);
  expect(press('ArrowDown', true)).toBe(0);
});
it('Wiedergabe: rasch nacheinander geht es jedes Mal einen Schnitt weiter zurück', () => {
  useTransport.setState({ frame: 260, playing: true });
  expect(press('ArrowDown')).toBe(200);
  wait(300);
  expect(press('ArrowDown')).toBe(175);
  wait(300);
  expect(press('ArrowDown')).toBe(100);
  wait(1200); // Pause: Es zählt wieder der Schnitt, der gerade vorbei ist
  expect(press('ArrowDown')).toBe(100);
  wait(200);
  expect(press('ArrowUp')).toBe(175);
});
it('Wiedergabe rückwärts: ↑ kommt ebenso voran', () => {
  useTransport.setState({ frame: 60, playing: true, rate: -2 });
  expect(press('ArrowUp')).toBe(100);
  wait(300);
  expect(press('ArrowUp')).toBe(175);
});
it('inzwischen woanders hingesprungen: Es zählt der Playhead', () => {
  useTransport.setState({ frame: 120, playing: true });
  expect(press('ArrowDown')).toBe(100);
  now += 300;
  useTransport.setState({ frame: 280 });
  expect(press('ArrowDown')).toBe(200);
});
