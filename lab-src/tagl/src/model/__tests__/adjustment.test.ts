import { describe, expect, it } from 'vitest';
import { createProject, makeTrack } from '../defaults';
import { setTransition, createAdjustmentClip, createTextClip, insertClip, moveTrack, canPlace, removeTrack, addTrack } from '../ops';
import { assignTrackGroup, groupTracks, normalizeGroups, setGroup, ungroup } from '../groups';
import { parseProject, serializeProject } from '../serialize';
import { evaluateFrame } from '../../engine/evaluate';
import { stateNeedsGl } from '../../engine/backend';
import type { Project } from '../types';

function setup() {
  const p = createProject();
  const g1 = p.tracks[0]; // Grafik 1
  const g2 = makeTrack('graphic', 'Grafik 2');
  const g3 = makeTrack('graphic', 'Grafik 3');
  p.tracks.splice(1, 0, g2, g3); // oben → unten: g1, g2, g3, Video, Audio…
  const text = (tid: string, name: string) => {
    const c = createTextClip(tid, p.fps);
    c.name = name;
    return insertClip(p, c, 0);
  };
  return { p, g1, g2, g3, text };
}

describe('Einstellungsebenen', () => {
  it('passen nur auf Grafikspuren', () => {
    expect(canPlace('graphic', 'adjustment')).toBe(true);
    expect(canPlace('video', 'adjustment')).toBe(true); // Bildspuren nehmen jeden sichtbaren Inhalt auf
    expect(canPlace('audio', 'adjustment')).toBe(false);
    expect(canPlace('caption', 'adjustment')).toBe(false);
  });
  it('werden als Ebene ohne Quelle ausgewertet (Reihenfolge, fx, Mischmodus, in/out)', () => {
    const { p, g1, g3, text } = setup();
    text(g3.id, 'unten');
    const adj = createAdjustmentClip(g1.id, p.fps);
    adj.fx = { contrast: 0.3 };
    adj.blend = 'overlay';
    adj.start = 10;
    adj.duration = 20;
    p.clips[adj.id] = adj;
    const before = evaluateFrame(p, 5).visual;
    expect(before.map((l) => l.kind)).toEqual(['text']);
    const at = evaluateFrame(p, 15).visual;
    expect(at.map((l) => l.kind)).toEqual(['text', 'adjustment']); // Einstellungsebene liegt oben → wirkt auf das Darunter
    expect(at[1].fx.contrast).toBe(0.3);
    expect(at[1].blend).toBe('overlay');
    expect(at[1].assetId).toBeUndefined();
    expect(evaluateFrame(p, 30).visual.map((l) => l.kind)).toEqual(['text']); // Ende exklusiv
  });
  it('Fade der Einstellungsebene wirkt als Deckkraft', () => {
    const { p, g1 } = setup();
    const adj = createAdjustmentClip(g1.id, p.fps);
    adj.fadeIn = 10;
    adj.duration = 40;
    adj.fx = { exposure: 1 };
    p.clips[adj.id] = adj;
    expect(evaluateFrame(p, 0).visual[0].transform.opacity).toBeLessThan(0.1);
    expect(evaluateFrame(p, 20).visual[0].transform.opacity).toBe(1);
  });
  it('Übergang (Dissolve) zwischen zwei Einstellungsebenen überblendet deren Deckkraft', () => {
    const { p, g1 } = setup();
    const a = createAdjustmentClip(g1.id, p.fps);
    a.duration = 50;
    a.fx = { exposure: 1 };
    insertClip(p, a, 0);
    const b = createAdjustmentClip(g1.id, p.fps);
    b.duration = 50;
    b.fx = { saturation: -1 };
    insertClip(p, b, 50);
    expect(setTransition(p, a.id, 'out', { kind: 'dissolve', duration: 20 })).toBe(true);
    const mid = evaluateFrame(p, 50).visual;
    expect(mid.length).toBe(2);
    expect(mid.every((l) => l.kind === 'adjustment')).toBe(true);
    expect(mid[0].transform.opacity).toBeGreaterThan(0);
    expect(mid[1].transform.opacity).toBeGreaterThan(0);
  });
  it('stateNeedsGl: neutrale Einstellungsebene braucht kein WebGL, wirksame schon', () => {
    const { p, g1 } = setup();
    const adj = insertClip(p, createAdjustmentClip(g1.id, p.fps), 0);
    expect(stateNeedsGl(evaluateFrame(p, 0))).toBe(false);
    p.clips[adj.id].fx = { vignette: 0.5 };
    expect(stateNeedsGl(evaluateFrame(p, 0))).toBe(true);
  });
  it('Roundtrip', () => {
    const { p, g1 } = setup();
    const adj = insertClip(p, createAdjustmentClip(g1.id, p.fps), 0);
    p.clips[adj.id].fx = { tint: 0.4 };
    const q = parseProject(serializeProject(p));
    expect(q.clips[adj.id].kind).toBe('adjustment');
    expect(q.clips[adj.id].fx).toEqual({ tint: 0.4 });
  });
});

describe('Spurgruppen', () => {
  it('gruppieren legt Spuren nebeneinander; Stapelreihenfolge innerhalb bleibt, Gruppe wird isoliert', () => {
    const { p, g1, g2, g3, text } = setup();
    text(g1.id, 'oben'); text(g2.id, 'mitte'); text(g3.id, 'unten');
    const id = groupTracks(p, [g1.id, g3.id], 'Titel')!;
    expect(p.tracks.slice(0, 3).map((t) => t.name)).toEqual(['Grafik 1', 'Grafik 3', 'Grafik 2']);
    expect(p.tracks.filter((t) => t.groupId === id).map((t) => t.name)).toEqual(['Grafik 1', 'Grafik 3']);
    const s = evaluateFrame(p, 0);
    // Zeichenreihenfolge unten → oben: Grafik 2 (mitte), Grafik 3 (unten), Grafik 1 (oben)
    expect(s.visual.map((l) => l.group ?? '-')).toEqual(['-', id, id]);
    expect(s.groups![id]).toEqual({ blend: 'normal', opacity: 1 });
  });
  it('Gruppenlayer sind aufeinanderfolgend; nicht-isolierte Gruppen erzeugen kein group-Feld', () => {
    const { p, g1, g2, text } = setup();
    text(g1.id, 'a'); text(g2.id, 'b');
    const id = groupTracks(p, [g1.id, g2.id])!;
    setGroup(p, id, { isolated: false });
    const s = evaluateFrame(p, 0);
    expect(s.visual.every((l) => l.group === undefined)).toBe(true);
    expect(s.groups).toBeUndefined();
  });
  it('Gruppen-Mischmodus/-Deckkraft erzwingen WebGL, triviale isolierte Gruppe nicht', () => {
    const { p, g1, text } = setup();
    text(g1.id, 'a');
    const id = groupTracks(p, [g1.id])!;
    expect(stateNeedsGl(evaluateFrame(p, 0))).toBe(false);
    setGroup(p, id, { blend: 'multiply', opacity: 0.5 });
    const s = evaluateFrame(p, 0);
    expect(s.groups![id]).toEqual({ blend: 'multiply', opacity: 0.5 });
    expect(stateNeedsGl(s)).toBe(true);
  });
  it('Auflösen, Zuweisen, Löschen und Verschieben halten die Gruppen konsistent', () => {
    const { p, g1, g2, g3 } = setup();
    const id = groupTracks(p, [g1.id, g2.id])!;
    assignTrackGroup(p, g3.id, id);
    expect(p.tracks.filter((t) => t.groupId === id)).toHaveLength(3);
    assignTrackGroup(p, g3.id, null);
    expect(p.tracks.find((t) => t.id === g3.id)!.groupId).toBeUndefined();
    removeTrack(p, g1.id);
    removeTrack(p, g2.id);
    normalizeGroups(p);
    expect(p.groups).toBeUndefined(); // leer → gelöscht
    const id2 = groupTracks(p, [g3.id])!;
    ungroup(p, id2);
    expect(p.groups).toBeUndefined();
  });
  it('Spur weit aus der Gruppe geschoben verlässt sie', () => {
    const p = createProject();
    const t2 = addTrack(p, 'graphic');
    const t3 = addTrack(p, 'graphic');
    const id = groupTracks(p, [t2, t3])!;
    expect(p.tracks.filter((t) => t.groupId === id)).toHaveLength(2);
    moveTrack(p, t3, p.tracks.length - 1);
    normalizeGroups(p);
    expect(p.tracks.find((t) => t.id === t3)!.groupId).toBeUndefined();
  });
  it('Laden: kaputte Verweise werden bereinigt; alte Dateien ohne Gruppen bleiben unverändert', () => {
    const p = createProject() as Project;
    expect(JSON.parse(serializeProject(p)).project.groups).toBeUndefined();
    p.tracks[0].groupId = 'gibtsnicht';
    p.groups = { x: { id: 'x', name: '', isolated: true, blend: 'quatsch' as any, opacity: 7 } };
    const q = parseProject(serializeProject(p));
    expect(q.tracks[0].groupId).toBeUndefined();
    expect(q.groups).toBeUndefined(); // keine Mitglieder → entfernt
    const r = createProject();
    const gid = groupTracks(r, [r.tracks[0].id])!;
    r.groups![gid].opacity = 0.3;
    r.groups![gid].blend = 'screen';
    const r2 = parseProject(serializeProject(r));
    expect(r2.groups![gid]).toMatchObject({ opacity: 0.3, blend: 'screen', isolated: true });
  });
});
