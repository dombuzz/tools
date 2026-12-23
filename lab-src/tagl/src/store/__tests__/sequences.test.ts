/** Sequenz-Tabs im Store: Verlauf über Sequenzen hinweg, Ansicht je Sequenz, nichts von der einen in der anderen */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../../model/defaults';
import { addClipFromRange } from '../../model/ops';
import { activeSequence, sequencesOf } from '../../model/tabs';
import type { Project } from '../../model/types';
import { useProject } from '../projectStore';
import { closeSequence, cycleSequence, deleteSequence, duplicateSequence, newSequence, openSequence, renameSequence } from '../sequences';
import { useSound } from '../sound';
import { timelineApi } from '../timelineApi';
import { useTransport } from '../transportStore';
import { useUI } from '../uiStore';

const S = useProject.getState;
const P = () => S().project;
const active = () => activeSequence(P()).name;
const names = () => sequencesOf(P()).map((s) => s.name);
const put = (at: number, d: Project = P()) => addClipFromRange(d, { assetId: 'a', sourceInFrame: 0, sourceOutFrame: 50, trackId: d.tracks.find((t) => t.kind === 'audio')!.id, timelineStartFrame: at });
const addClip = (at: number) => S().commit('Clip', (d) => void put(at, d));
const starts = () => Object.values(P().clips).map((c) => c.start).sort((a, b) => a - b);
let first = '';

beforeEach(() => {
  const p = createProject();
  p.assets.a = { id: 'a', name: 'a.wav', kind: 'audio', size: 1, lastModified: 0, duration: 60 };
  S().replace(p);
  first = activeSequence(P()).id;
});

describe('Verlauf', () => {
  it('Wechseln und Schliessen sind keine Undo-Schritte und keine ungespeicherte Änderung', () => {
    newSequence();
    S().markSaved();
    const n = S().past.length;
    openSequence(first);
    cycleSequence(1);
    closeSequence(first);
    expect([S().past.length, S().dirty]).toEqual([n, false]);
    openSequence(first);
    expect(sequencesOf(P()).some((s) => s.closed)).toBe(false);
  });
  it('Undo und Redo öffnen die Sequenz, in der sich etwas ändert', () => {
    addClip(10); // Sequenz 1
    newSequence();
    addClip(20); // Sequenz 2
    openSequence(first);
    addClip(100); // Sequenz 1
    cycleSequence(1);
    expect(active()).toBe('Sequenz 2');
    S().undo(); // Clip bei 100
    expect([active(), starts()]).toEqual(['Sequenz 1', [10]]);
    S().undo(); // Clip bei 20
    expect([active(), starts()]).toEqual(['Sequenz 2', []]);
    S().undo(); // neue Sequenz
    expect([names(), starts()]).toEqual([['Sequenz 1'], [10]]);
    S().undo();
    expect(starts()).toEqual([]);
    expect(S().past).toHaveLength(0);
    S().redo();
    expect(starts()).toEqual([10]);
    S().redo();
    expect([active(), starts()]).toEqual(['Sequenz 2', []]);
    S().redo();
    expect([active(), starts()]).toEqual(['Sequenz 2', [20]]);
    openSequence(first); // zwischendurch woanders hinschauen stört nicht
    S().redo();
    expect([active(), starts()]).toEqual(['Sequenz 1', [10, 100]]);
    cycleSequence(1);
    expect(starts()).toEqual([20]);
    S().undo();
    expect([active(), starts()]).toEqual(['Sequenz 1', [10]]);
  });
  it('beliebige Folgen: Undo bis zum Anfang und Redo bis zum Ende ergeben wieder dieselben Inhalte', () => {
    const random = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    /** Inhalt aller Sequenzen, unabhängig davon, welche offen ist */
    const all = (p: Project) => sequencesOf(p).map((s) => [s.name, Object.values((s.id === p.activeSequenceId ? p : s.content!).clips).map((c) => c.start).sort((a, b) => a - b)]);
    for (let seed = 1; seed <= 25; seed++) {
      const r = random(seed * 9173);
      const p = createProject();
      p.assets.a = { id: 'a', name: 'a.wav', kind: 'audio', size: 1, lastModified: 0, duration: 60 };
      S().replace(p);
      const states = [all(P())];
      for (let i = 0; i < 30; i++) {
        const list = sequencesOf(P());
        const pick = list[Math.floor(r() * list.length)].id;
        const n = S().past.length;
        const k = r();
        if (k < 0.25) openSequence(pick);
        else if (k < 0.3) closeSequence(pick);
        else if (k < 0.4) newSequence();
        else if (k < 0.5) duplicateSequence(pick);
        else if (k < 0.58) deleteSequence(pick);
        else if (k < 0.65) renameSequence(pick, `N${i}`);
        else addClip(Math.floor(r() * 500));
        if (S().past.length > n) states.push(all(P()));
        else expect(all(P())).toEqual(states.at(-1)); // reine Ansicht: Inhalte gleich
        expect(sequencesOf(P()).filter((s) => !s.content).map((s) => s.id)).toEqual([P().activeSequenceId]);
        expect(sequencesOf(P()).some((s) => !s.closed)).toBe(true);
      }
      for (let i = states.length - 2; i >= 0; i--) {
        if (r() < 0.3) cycleSequence(1);
        S().undo();
        expect(all(P())).toEqual(states[i]);
      }
      for (let i = 1; i < states.length; i++) {
        if (r() < 0.3) cycleSequence(-1);
        S().redo();
        expect(all(P())).toEqual(states[i]);
      }
    }
  });
  it('ein Reglerzug endet beim Wechsel: Die nächste Änderung ist ein eigener Schritt', () => {
    const turn = (v: number) => S().commit('Master-Pegel', (d) => void (d.master = { gain: v }), { coalesce: 'master' });
    newSequence();
    turn(0.5);
    turn(0.6);
    const n = S().past.length;
    openSequence(first);
    turn(0.7);
    expect(S().past).toHaveLength(n + 1);
    S().undo();
    expect(P().master).toBeUndefined();
    cycleSequence(1);
    expect(P().master).toEqual({ gain: 0.6 });
  });
});

describe('Ansicht', () => {
  it('Playhead und Ausschnitt gehören zur Sequenz, die Auswahl endet beim Wechsel', () => {
    let view = { ppf: 4, left: 120, top: 8 };
    timelineApi.view = () => view;
    timelineApi.setView = vi.fn((v) => void (view = v));
    addClip(10);
    useTransport.getState().setFrame(77);
    useUI.setState({ selection: Object.keys(P().clips), curveProp: 'gain' });
    newSequence();
    expect([useTransport.getState().frame, view, useUI.getState().selection, useUI.getState().curveProp]).toEqual([0, { ppf: 4, left: 0, top: 0, frame: 0 }, [], null]);
    useTransport.getState().setFrame(5);
    view = { ppf: 1, left: 30, top: 0 };
    openSequence(first);
    expect([useTransport.getState().frame, view]).toEqual([77, { ppf: 4, left: 120, top: 8, frame: 77 }]);
    cycleSequence(1);
    expect([useTransport.getState().frame, view.ppf, view.left]).toEqual([5, 1, 30]);
  });
  it('eine Lautheitsmessung der einen Sequenz steht nicht in der anderen', () => {
    useSound.setState({ report: { integrated: -23 } as never, note: 'fertig' });
    newSequence();
    expect(useSound.getState()).toMatchObject({ report: null, note: '', busy: null });
  });
  it('dieselbe Sequenz nochmals öffnen ändert nichts', () => {
    newSequence();
    const p = P();
    openSequence(activeSequence(p).id);
    openSequence('weg');
    expect(P()).toBe(p);
  });
});
