/** Verschachtelte Sequenzen im Store: einsetzen, ablegen, kopieren, öffnen, löschen; alles je ein Undo-Schritt */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../../model/defaults';
import { nestReason } from '../../model/nesting';
import { createTextClip, insertClip, projectDuration } from '../../model/ops';
import { activeSequence, clipsIn, sequencesOf } from '../../model/tabs';
import type { SequenceClip } from '../../model/types';
import { appendAtPlayhead } from '../actions';
import { commands } from '../commands';
import { copySelection, cutSelection, dropOnTrack, matchFrame, pasteClips, planDrop } from '../editing';
import { useProject } from '../projectStore';
import { closeSequence, deleteSequence, newSequence, openNested, openSequence, renameSequence } from '../sequences';
import { openClipInSource } from '../sourceActions';
import { useTransport } from '../transportStore';
import { useUI } from '../uiStore';

const S = useProject.getState;
const P = () => S().project;
const active = () => activeSequence(P()).name;
const toasts = () => useUI.getState().toasts.map((t) => t.text);
const nested = (id = activeSequence(P()).id) => Object.values(clipsIn(P(), id)!).filter((c): c is SequenceClip => c.kind === 'sequence').sort((a, b) => a.start - b.start || Number(!!a.sound) - Number(!!b.sound));
const kindOf = (trackId: string) => P().tracks.find((t) => t.id === trackId)!.kind;
const title = (at: number, frames: number) => S().commit('Titel', (d) => void insertClip(d, { ...createTextClip(d.tracks[0].id, d.fps), duration: frames }, at));
const steps = () => S().past.length;
let outer = '';
let inner = '';
let confirm: ReturnType<typeof vi.fn<(text: string) => boolean>>;

beforeEach(() => {
  confirm = vi.fn(() => true);
  vi.stubGlobal('window', { setTimeout: () => 0, confirm });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  S().replace(createProject());
  useUI.setState({ toasts: [], selection: [], linkSel: true });
  useTransport.getState().setFrame(0);
  outer = activeSequence(P()).id;
  newSequence('Innen');
  inner = activeSequence(P()).id;
  title(0, 100);
  openSequence(outer);
});
afterEach(() => vi.unstubAllGlobals());

describe('Einsetzen', () => {
  it('auf eine Bildspur gezogen: Bild dort, Ton auf der Audiospur darunter, verknüpft und gewählt, ein Undo-Schritt', () => {
    const v = P().tracks.find((t) => t.kind === 'video')!.id;
    const n = steps();
    expect(planDrop({ type: 'sequence', sequenceId: inner }, v, 40)).toMatchObject({ ok: true, parts: 2, items: [{ trackId: v, start: 40, duration: 100 }, { start: 40, duration: 100 }] });
    expect(dropOnTrack({ type: 'sequence', sequenceId: inner }, v, 40)).toBe(140);
    const [picture, sound] = nested();
    expect([picture.trackId, kindOf(sound.trackId), picture.start, sound.start, picture.name]).toEqual([v, 'audio', 40, 40, 'Innen']);
    expect(picture.link).toBe(sound.link);
    expect(new Set(useUI.getState().selection)).toEqual(new Set([picture.id, sound.id]));
    expect(steps()).toBe(n + 1);
    S().undo();
    expect(nested()).toEqual([]);
  });
  it('auf eine Tonspur gezogen: nur der Ton; unter die Spuren: neue Spuren', () => {
    const a = P().tracks.find((t) => t.kind === 'audio')!.id;
    dropOnTrack({ type: 'sequence', sequenceId: inner }, a, 0);
    expect(nested().map((c) => [c.sound, c.trackId])).toEqual([[true, a]]);
    const tracks = P().tracks.length;
    dropOnTrack({ type: 'sequence', sequenceId: inner }, null, 300);
    expect(P().tracks).toHaveLength(tracks + 2);
    expect(nested().filter((c) => c.start === 300).map((c) => kindOf(c.trackId)).sort()).toEqual(['audio', 'video']);
  });
  it('einfügend (Strg) macht Platz, überschreibend beschneidet', () => {
    const v = P().tracks.find((t) => t.kind === 'video')!.id;
    dropOnTrack({ type: 'sequence', sequenceId: inner }, v, 0);
    dropOnTrack({ type: 'sequence', sequenceId: inner }, v, 50, true);
    expect(nested().filter((c) => !c.sound).map((c) => [c.start, c.duration, c.srcIn])).toEqual([[0, 50, 0], [50, 100, 0], [150, 50, 50]]);
    S().undo();
    dropOnTrack({ type: 'sequence', sequenceId: inner }, v, 50);
    expect(nested().filter((c) => c.sound).map((c) => [c.start, c.duration])).toEqual([[0, 50], [50, 100]]);
  });
  it('am Playhead an der nächsten freien Stelle, als Befehl auch nach Namen', () => {
    useTransport.getState().setFrame(30);
    expect(appendAtPlayhead({ type: 'sequence', sequenceId: inner })).toBeTruthy();
    expect(nested().map((c) => c.start)).toEqual([30, 30]);
    S().undo();
    expect(commands.exec('tab.insert', { sequence: 'Innen' })).toMatchObject({ ok: true });
    expect(nested()).toHaveLength(2);
  });
  it('sich selbst, im Ring und leer: abgelehnt mit Grund, ohne Undo-Schritt', () => {
    dropOnTrack({ type: 'sequence', sequenceId: inner }, null, 0);
    newSequence('Leer');
    openSequence(inner);
    const n = steps();
    const v = P().tracks.find((t) => t.kind === 'video')!.id;
    const empty = sequencesOf(P()).find((s) => s.name === 'Leer')!.id;
    for (const [id, why] of [[inner, nestReason('self')], [outer, nestReason('ring')], [empty, 'Diese Sequenz ist noch leer'], ['fehlt', nestReason('missing')]]) {
      useUI.setState({ toasts: [] });
      expect(planDrop({ type: 'sequence', sequenceId: id }, v, 0)).toMatchObject({ ok: false, why });
      expect(dropOnTrack({ type: 'sequence', sequenceId: id }, v, 0)).toBeNull();
      expect(appendAtPlayhead({ type: 'sequence', sequenceId: id })).toBeNull();
      expect(toasts()).toEqual([why]); // zweimal dieselbe Meldung zeigt die Oberfläche einmal
    }
    expect([steps(), nested().length]).toEqual([n, 0]);
  });
});

describe('Zwischenablage', () => {
  it('kopiert in andere Sequenzen, aber nicht in sich selbst', () => {
    dropOnTrack({ type: 'sequence', sequenceId: inner }, null, 0);
    expect(copySelection()).toBe(true);
    newSequence('Dritte');
    pasteClips();
    expect(nested().map((c) => c.sequenceId)).toEqual([inner, inner]);
    openSequence(inner);
    const n = steps();
    pasteClips();
    expect(nested()).toEqual([]);
    expect(steps()).toBe(n);
    expect(toasts().at(-1)).toBe(nestReason('self'));
  });
  it('gibt es die Sequenz inzwischen nicht mehr, wird nichts eingefügt', () => {
    dropOnTrack({ type: 'sequence', sequenceId: inner }, null, 0);
    cutSelection();
    deleteSequence(inner);
    pasteClips();
    expect(nested()).toEqual([]);
    expect(toasts().at(-1)).toMatch(/fehlen/);
  });
});

describe('Öffnen', () => {
  it('Doppelklick öffnet den Tab, auch einen geschlossenen, ohne Undo-Schritt', () => {
    dropOnTrack({ type: 'sequence', sequenceId: inner }, null, 0);
    const [picture, sound] = nested();
    closeSequence(inner);
    const n = steps();
    for (const c of [picture, sound]) {
      expect(openClipInSource(c.id)).toBe(true);
      expect(active()).toBe('Innen');
      expect(sequencesOf(P()).find((s) => s.id === inner)!.closed).toBeUndefined();
      openSequence(outer);
    }
    expect(steps()).toBe(n);
    expect(openNested('fehlt')).toBe(false);
  });
  it('an derselben Stelle (F): Ausschnitt, Tempo, Richtung und Bildrate sind eingerechnet', () => {
    dropOnTrack({ type: 'sequence', sequenceId: inner }, null, 40);
    const [picture] = nested();
    const at = (frame: number) => {
      openNested(picture.id, frame);
      const f = useTransport.getState().frame;
      openSequence(outer);
      return f;
    };
    expect([at(40), at(65), at(0), at(999)]).toEqual([0, 25, 0, 99]);
    S().commit('Tempo', (d) => void Object.assign(d.clips[picture.id], { speed: 2, srcIn: 10, duration: 40, reverse: true }));
    expect(at(40)).toBe(88); // rückwärts: beim Anfang steht das vorletzte Bild des Ausschnitts 10 … 90
    S().commit('Bildrate', (d) => void (d.sequences!.find((s) => s.id === inner)!.content!.fps = 50));
    expect(at(40)).toBe(176);
    useTransport.getState().setFrame(40);
    useUI.setState({ selection: [picture.id] });
    matchFrame();
    expect([active(), useTransport.getState().frame]).toEqual(['Innen', 176]);
  });
});

describe('Tab löschen und umbenennen', () => {
  it('fragt nach, wenn die Sequenz irgendwo als Clip liegt; Nein ändert nichts', () => {
    dropOnTrack({ type: 'sequence', sequenceId: inner }, null, 0);
    dropOnTrack({ type: 'sequence', sequenceId: inner }, null, 500);
    const n = steps();
    confirm.mockReturnValue(false);
    deleteSequence(inner);
    expect(confirm).toHaveBeenCalledWith('«Innen» liegt als Clip in «Sequenz 1» (2 Clips). Sequenz samt diesen Clips löschen?');
    expect([steps(), nested().length, sequencesOf(P()).length]).toEqual([n, 4, 2]);
    confirm.mockReturnValue(true);
    deleteSequence(inner);
    expect([steps(), nested().length, sequencesOf(P()).length]).toEqual([n + 1, 0, 1]);
    S().undo(); // alles wieder da, in einem Schritt
    expect([nested().length, sequencesOf(P()).length, projectDuration(P())]).toEqual([4, 2, 600]);
    S().redo();
    expect([nested().length, sequencesOf(P()).length]).toEqual([0, 1]);
  });
  it('ohne solche Clips und bei der letzten Sequenz ohne Rückfrage', () => {
    deleteSequence(inner);
    expect(sequencesOf(P())).toHaveLength(1);
    deleteSequence(outer);
    expect(sequencesOf(P())).toHaveLength(1);
    expect(confirm).not.toHaveBeenCalled();
  });
  it('Umbenennen zieht die Clips mit, in einem Schritt', () => {
    dropOnTrack({ type: 'sequence', sequenceId: inner }, null, 0);
    const n = steps();
    renameSequence(inner, 'Vorspann');
    expect(nested().map((c) => c.name)).toEqual(['Vorspann', 'Vorspann']);
    expect(steps()).toBe(n + 1);
    S().undo();
    expect(nested().map((c) => c.name)).toEqual(['Innen', 'Innen']);
  });
});
