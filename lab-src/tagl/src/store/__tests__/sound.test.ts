/** Essential Sound im Store: ein Undo-Schritt je Aktion, Regler ziehen Absenkungen mit. Gemessen wird hier nicht, die Mischung ist ersetzt. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../../model/defaults';
import { isDucked } from '../../model/ducking';
import { addClipFromRange } from '../../model/ops';
import type { Project } from '../../model/types';

const speech = vi.hoisted(() => ({ from: 100, to: 200, runs: 0 }));
vi.mock('../../export/audioRender', () => ({
  AUDIO_SAMPLE_RATE: 48_000,
  planAudioMix: (_: unknown, frames: number, _s: unknown, from = 0) => ({ segments: [1], from, lead: 0, frames }),
  /** Ton zwischen `from` und `to`, überall sonst Stille */
  renderAudioMix: async (p: Project, plan: { from: number; frames: number }) => {
    speech.runs++;
    const n = Math.round((plan.frames / p.fps) * 48_000);
    const at = (f: number) => ((f - plan.from) / p.fps) * 48_000;
    const x = Float32Array.from({ length: n }, (_, i) => (i >= at(speech.from) && i < at(speech.to) ? 0.05 * Math.sin((2 * Math.PI * 997 * i) / 48_000) * p.tracks[0].gain * (p.master?.gain ?? 1) : 0));
    return { channels: [x, x], warnings: [] };
  },
}));
const { useProject } = await import('../projectStore');
const { chooseTrackRole, duck, duckingFresh, matchSound, setDucking, unduck, useSound } = await import('../sound');

const P = () => useProject.getState().project;
const steps = () => useProject.getState().past.map((e) => e.label);
const undo = () => useProject.getState().undo();
let a1 = '';
let a2 = '';
const music = () => P().tracks.find((t) => t.id === a2)!;

beforeEach(() => {
  Object.assign(speech, { from: 100, to: 200, runs: 0 });
  const p = createProject();
  p.assets.a = { id: 'a', name: 'a.wav', kind: 'audio', size: 1, lastModified: 0, duration: 20 };
  [a1, a2] = p.tracks.filter((t) => t.kind === 'audio').map((t) => t.id);
  for (const trackId of [a1, a2]) addClipFromRange(p, { assetId: 'a', sourceInFrame: 0, sourceOutFrame: 240, trackId, timelineStartFrame: 0 });
  useProject.getState().replace(p);
  chooseTrackRole(a1, 'dialogue');
  chooseTrackRole(a2, 'music');
});
afterEach(() => void vi.useRealTimers());

describe('Ducking', () => {
  it('ein Schritt im Verlauf, Undo und Redo', async () => {
    const before = P();
    await duck();
    expect(music().gainKeyframes!.map((k) => k.t)).toEqual([91, 99, 201, 221]); // das Messfenster reicht einen halben Frame über den Ton hinaus
    expect(steps()).toEqual(['Rolle der Spur', 'Rolle der Spur', 'Ducking']);
    const after = P();
    undo();
    expect(P()).toBe(before);
    useProject.getState().redo();
    expect(P()).toBe(after);
  });
  it('Regler: Wert und Keyframes ändern sich zusammen, ein Zug ist ein Schritt, gemessen wird nicht neu', async () => {
    await duck();
    const before = P();
    const n = speech.runs;
    for (const reduction of [14, 17, 20]) setDucking({ reduction });
    expect(P().ducking!.reduction).toBe(20);
    expect(music().gainKeyframes![1].v).toBeCloseTo(0.1, 9);
    expect(steps().filter((x) => x === 'Ducking')).toHaveLength(2);
    expect(speech.runs).toBe(n);
    undo();
    expect(P()).toBe(before);
  });
  it('Regler ohne Absenkungen ändern nur den Wert', () => {
    setDucking({ reduction: 20 }, false);
    expect(P().ducking!.reduction).toBe(20);
    expect(isDucked(music())).toBe(false);
    setDucking({ reduction: 12 }, false);
    expect('ducking' in P()).toBe(false);
  });
  it('hat sich der Dialog geändert, wird nachgemessen und im selben Schritt ergänzt', async () => {
    await duck();
    expect(duckingFresh(P())).toBe(true);
    useProject.getState().commit('Clip-Pegel', (d) => void (Object.values(d.clips).find((c) => c.trackId === a1)!.gain = 0.5));
    expect(duckingFresh(P())).toBe(false);
    speech.from = 150;
    const before = P();
    vi.useFakeTimers();
    setDucking({ reduction: 20 });
    await vi.advanceTimersByTimeAsync(400);
    await vi.waitFor(() => expect(useSound.getState().busy).toBeNull());
    expect(music().gainKeyframes!.map((k) => k.t)).toEqual([141, 149, 201, 221]);
    expect(duckingFresh(P())).toBe(true);
    undo(); // Wert und Keyframes gehen zusammen zurück
    expect(P()).toBe(before);
  });
  it('Meldungen statt Ergebnis: kein Dialog, keine Musik, Dialog stumm', async () => {
    chooseTrackRole(a2, undefined);
    const before = P();
    await duck();
    expect(useSound.getState().note).toMatch(/Musik/);
    chooseTrackRole(a2, 'music');
    useProject.getState().commit('Stumm', (d) => void (d.tracks.find((t) => t.id === a1)!.muted = true));
    await duck();
    expect(useSound.getState().note).toMatch(/Dialog/);
    expect(P().tracks.some(isDucked)).toBe(false);
    expect(before.tracks.some(isDucked)).toBe(false);
  });
  it('Entfernen', async () => {
    await duck();
    unduck();
    expect('gainKeyframes' in music()).toBe(false);
  });
});

describe('Angleichen', () => {
  it('Clips, Ducking und Master in einem Schritt', async () => {
    await duck();
    const before = P();
    const n = steps().length;
    await matchSound();
    expect(steps()).toHaveLength(n + 1);
    expect(P().master!.gain).not.toBe(1);
    expect(Object.values(P().clips).some((c, i) => c.gain !== Object.values(before.clips)[i].gain)).toBe(true);
    expect(isDucked(music())).toBe(true);
    expect(useSound.getState().report).not.toBeNull();
    undo();
    expect(P()).toBe(before);
  });
  it('wird das Projekt inzwischen geändert, bleibt es dabei und eine Meldung sagt es', async () => {
    const run = matchSound();
    useProject.getState().commit('Umbenennen', (d) => void (d.name = 'neu'));
    const now = P();
    await run;
    expect(P()).toBe(now);
    expect(useSound.getState().note).toMatch(/geändert/);
  });
});
