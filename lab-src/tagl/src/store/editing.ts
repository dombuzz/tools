/**
 * Schnitt-Aktionen der Oberfläche, in Verhalten und Begriffen an Premiere Pro angelehnt. Jede Aktion liest Auswahl,
 * Playhead, Zielspuren und Quellmonitor, ruft die reinen Funktionen aus `model/sequence.ts` in EINEM commit() auf
 * (= ein Undo-Schritt) und meldet, wenn nichts geschehen konnte.
 */
import { engine } from '../engine/playback';
import { isOnline } from '../engine/mediaRegistry';
import { sourcePlayer } from '../engine/sourcePlayer';
import { hasEmbeddedAudio, detachEmbeddedAudio, linkedPartners, syncOffset } from '../model/links';
import { isSound, isTimed } from '../model/clipKinds';
import * as marks from '../model/markers';
import { buildNested, nestProblem, nestProblemOf, nestReason, sequenceFrames } from '../model/nesting';
import * as ops from '../model/ops';
import { hasSound } from '../model/sound';
import { clipAtFps, clipsIn } from '../model/tabs';
import * as seq from '../model/sequence';
import { newId } from '../model/ids';
import { clampGain } from '../model/level';
import { normalizeSpeed, sourceFrame, sourceOut } from '../model/clipTime';
import { familyOf, familyTracks, isTargeted, isVisualTrack, resolvePatch, targetedTracks, trackNumber, type TrackFamily } from '../model/tracks';
import { resolveThreePoint } from '../model/trimEdits';
import { defaultTransitionFrames, maxTransitionFrames, neighbors, type CutTransition } from '../model/transitions';
import type { Clip, Project, Track, Transition } from '../model/types';
import type { DragPayload } from './dnd';
import { useProject } from './projectStore';
import { openNested } from './sequences';
import { useSourceViewer } from './sourceViewerStore';
import { useTransport } from './transportStore';
import { useUI, type TrimType } from './uiStore';

const P = () => useProject.getState().project;
const UI = () => useUI.getState();
const SV = () => useSourceViewer.getState();
const head = () => useTransport.getState().frame;
const toast = (t: string, k: 'info' | 'error' = 'info') => UI().toast(t, k);
const commit = (label: string, recipe: (d: Project) => void, coalesce?: string) => useProject.getState().commit(label, recipe, coalesce ? { coalesce } : undefined);
const trackName = (id: string) => P().tracks.find((t) => t.id === id)?.name ?? 'Spur';
const allTracks = () => P().tracks.map((t) => t.id);
/** offene Zielspuren */
const targets = () => targetedTracks(P()).filter((t) => !t.locked).map((t) => t.id);
const blockedText = (id: string, what: string) => `${what}: Auf «${trackName(id)}» liegt ein Clip im Weg. Sync-Sperre dieser Spur ausschalten oder die Spur sperren.`;

/** Steuern I/O, J/K/L, Leertaste, Pfeile … gerade die Quelle (statt der Sequenz)? */
export const sourceActive = () => UI().focus === 'source' && !!SV().activeAssetId;

/* ------------------------------------------------------------ Schnitt setzen */

/** Rasierklinge: Clip samt verknüpften Partnern teilen · `all` (Umschalt) = alle Spuren · `single` (Alt) = nur dieser Clip */
export function razorAt(id: string, frame: number, opts: { all?: boolean; single?: boolean } = {}): number {
  let n = 0;
  commit('Schnitt', (d) => {
    if (opts.all) n = seq.addEdit(d, d.tracks.map((t) => t.id), frame).length;
    else n = seq.splitAt(d, [id, ...(opts.single || !UI().linkSel ? [] : linkedPartners(d, id).map((c) => c.id))], frame).length;
  });
  return n;
}

/** Schnitt am Playhead (Strg+K): gewählte Clips unter dem Playhead, sonst Zielspuren; `all` = alle Spuren (Strg+Umschalt+K). */
export function addEdit(all = false): number {
  const f = head();
  const p = P();
  const under = (id: string) => !!p.clips[id] && p.clips[id].start < f && f < ops.clipEnd(p.clips[id]);
  const sel = UI().selection.filter(under);
  let n = 0;
  commit(all ? 'Schnitt auf allen Spuren' : 'Schnitt am Playhead', (d) => {
    n = (!all && sel.length ? seq.splitAt(d, sel, f) : seq.addEdit(d, all ? allTracks() : targets(), f)).length;
  });
  if (!n) toast(all ? 'Am Playhead gibt es keinen teilbaren Clip' : 'Am Playhead gibt es auf den Zielspuren keinen teilbaren Clip');
  return n;
}

/* ------------------------------------------------------------------- Löschen */

/** Entf / Umschalt+Entf: Übergang, Lücke oder Clips – je nachdem, was gewählt ist. */
export function deleteSelection(ripple = false): void {
  const ui = UI();
  if (ui.transition) {
    const { clipId, side } = ui.transition;
    commit('Übergang entfernen', (d) => void ops.setTransition(d, clipId, side, null));
    useUI.setState({ transition: null });
    return;
  }
  if (ui.gap) return closeSelectedGap();
  const sel = ui.selection;
  if (!sel.length) return;
  if (!ripple) return void commit('Löschen', (d) => void ops.deleteClips(d, sel, false));
  let blocked: string | null = null;
  commit('Löschen und Lücke schliessen', (d) => void ({ blocked } = seq.rippleDeleteClips(d, sel)));
  if (blocked) toast(blockedText(blocked, 'Lücke bleibt'), 'error');
}

export function closeSelectedGap(): void {
  const g = UI().gap;
  if (!g) return;
  let r: seq.RippleResult = { ok: false };
  commit('Lücke schliessen', (d) => void (r = seq.closeTrackGap(d, g.trackId, g.start)));
  if (r.ok) useUI.setState({ gap: null });
  else if (r.blocked) toast(blockedText(r.blocked, 'Lücke bleibt'), 'error');
}
export function closeAllGaps(): void {
  let n = 0;
  commit('Alle Lücken schliessen', (d) => void (n = seq.closeAllGaps(d)));
  toast(n ? `${n} ${n === 1 ? 'Lücke' : 'Lücken'} geschlossen` : 'Keine Lücken gefunden, die sich über alle Spuren schliessen lassen');
}

/** Wirksamer Bereich aus Sequenz-In/Out; meldet, wenn keiner gesetzt ist. */
function markedRange(): { a: number; b: number } | null {
  const p = P();
  const r = marks.rangeOf(p, ops.projectDuration(p));
  if (!r) toast('Zuerst In (I) und Out (O) in der Sequenz setzen');
  return r;
}
/** Heben (;) und Extrahieren (') zwischen In und Out auf den Zielspuren */
export function liftOrExtract(kind: 'lift' | 'extract'): void {
  const r = markedRange();
  if (!r) return;
  const t = targets();
  if (!t.length) return toast('Keine Zielspur gewählt (V1/A1 … im Spurkopf anklicken)', 'error');
  let res: seq.RippleResult = { ok: false };
  let done = false;
  commit(kind === 'lift' ? 'Heben' : 'Extrahieren', (d) => {
    if (kind === 'lift') done = seq.liftRange(d, r.a, r.b, t);
    else done = (res = seq.extractRange(d, r.a, r.b, t)).ok;
    if (done) marks.clearInOut(d);
  });
  if (res.blocked) toast(blockedText(res.blocked, 'Extrahieren nicht möglich'), 'error');
  else if (!done) toast('Zwischen In und Out liegt auf den Zielspuren nichts');
  else if (kind === 'extract') engine.seek(r.a);
}

/* -------------------------------------------------- Trimmen zum Playhead (Q, W, E …) */

/** Q / W: Stück zwischen vorigem/nächstem Schnitt und Playhead entfernen, Lücke schliessen. */
export function rippleTrimToPlayhead(dir: 'prev' | 'next'): void {
  const t = targets();
  const r = seq.rangeToEdit(P(), head(), dir, t);
  if (!r) return toast(`Kein Schnitt ${dir === 'prev' ? 'vor' : 'nach'} dem Playhead auf den Zielspuren`);
  let res: seq.RippleResult = { ok: false };
  commit(dir === 'prev' ? 'Anfang bis Playhead entfernen' : 'Ab Playhead bis Schnitt entfernen', (d) => void (res = seq.extractRange(d, r.a, r.b, t)));
  if (res.blocked) toast(blockedText(res.blocked, 'Nicht möglich'), 'error');
  else if (res.ok) engine.seek(r.a);
}
/** Strg+Alt+Q / W: wie Q/W, aber die Lücke bleibt. */
export function trimToPlayhead(dir: 'prev' | 'next'): void {
  const t = targets();
  const r = seq.rangeToEdit(P(), head(), dir, t);
  if (!r) return toast(`Kein Schnitt ${dir === 'prev' ? 'vor' : 'nach'} dem Playhead auf den Zielspuren`);
  commit('Bis Playhead trimmen', (d) => void seq.liftRange(d, r.a, r.b, t));
}
/** Umschalt+Q / Umschalt+W: vorigen/nächsten Schnitt zum Playhead rollen. */
export function extendToPlayhead(dir: 'prev' | 'next'): void {
  let n = 0;
  commit('Schnitt zum Playhead rollen', (d) => void (n = seq.extendEditToFrame(d, head(), dir, targets(), UI().linkSel)));
  if (!n) toast('Schnitt lässt sich nicht bis zum Playhead rollen (kein Schnitt oder zu wenig Material)');
}

/** Trimmen je nach Art; Ripple nimmt bei J-/L-Schnitten die versetzte Kante des Partners mit (ausser bei `exact`). */
export const applyEdges = (d: Project, refs: readonly seq.EdgeRef[], type: TrimType, delta: number, exact = false): number =>
  type === 'ripple' ? seq.rippleEdges(d, exact ? refs : seq.rippleUnit(d, refs), delta) : type === 'roll' ? seq.rollEdges(d, refs, delta) : seq.trimEdges(d, refs, delta);
/** Alle Kanten, die ein Zug bewegt (für die Markierung in der Timeline) */
export const shownEdges = (p: Project, e: { refs: seq.EdgeRef[]; type: TrimType; exact?: boolean }) => (e.type === 'ripple' && !e.exact ? seq.rippleUnit(p, e.refs) : e.refs);

/** Gewählte Schnittpunkte um Frames verschieben. */
export function trimSelected(delta: number): number {
  const e = UI().edges;
  if (!e) {
    toast('Zuerst einen Schnittpunkt wählen: auf eine Clip-Kante klicken (Umschalt+T = nächster Schnitt)');
    return 0;
  }
  let n = 0;
  commit('Trimmen', (d) => void (n = applyEdges(d, e.refs, e.type, delta, e.exact)), `trim:${e.refs.map((r) => r.id + r.side).join()}`);
  if (!n) toast('Keine Verschiebung möglich (Nachbarclip oder Ende des Materials erreicht)');
  return n;
}
/** Strg+← / Strg+→: Ist ein Schnittpunkt gewählt, ihn trimmen, sonst die gewählten Clips schieben. Beides zugleich ist nie gewählt (`uiStore`). */
export function shiftSelected(frames: number): void {
  if (UI().edges) trimSelected(frames);
  else if (UI().selection.length) nudgeSelection(frames);
  else toast('Zuerst einen Clip oder einen Schnittpunkt wählen');
}
/** E: gewählten Schnittpunkt bis zum Playhead verlängern/kürzen. */
export function extendSelected(): void {
  const e = UI().edges;
  const c = e && P().clips[e.refs[0].id];
  if (!e || !c) return toast('Zuerst einen Schnittpunkt wählen: auf eine Clip-Kante klicken');
  const at = e.refs[0].side === 'l' ? c.start : ops.clipEnd(c);
  if (at === head()) return;
  let n = 0;
  commit('Schnitt bis Playhead', (d) => void (n = applyEdges(d, e.refs, e.type, head() - at, e.exact)));
  if (!n) toast('Keine Verschiebung möglich (Nachbarclip oder Ende des Materials erreicht)');
}
/** Umschalt+T: nächsten Schnittpunkt zum Playhead wählen; ist einer gewählt, die Trimmart wechseln. */
export function cycleTrim(): void {
  const e = UI().edges;
  if (e) {
    const next: TrimType = e.type === 'trim' ? 'ripple' : e.type === 'ripple' ? 'roll' : 'trim';
    return UI().selectEdges(e.refs, next, e.exact);
  }
  const near = seq.nearestEdge(P(), head(), targets().length ? targets() : allTracks());
  if (near) UI().selectEdges(seq.linkedEdges(P(), near, UI().linkSel), 'roll');
  else toast('Kein Schnittpunkt vorhanden');
}

/** Ergebnis eines Kanten-Zugs festschreiben (Trimmen, Ripple, Rollen, Dehnen) */
export function commitEdgeDrag(kind: TrimType | 'stretch', refs: readonly seq.EdgeRef[], delta: number, exact = false): void {
  const label = { trim: 'Trimmen', ripple: 'Ripple-Trimmen', roll: 'Schnitt rollen', stretch: 'Tempo dehnen' }[kind];
  commit(label, (d) => void (kind === 'stretch' ? seq.stretchEdges(d, refs, delta) : applyEdges(d, refs, kind, delta, exact)));
}
export function commitSlipSlide(kind: 'slip' | 'slide', ids: readonly string[], delta: number): number {
  let n = 0;
  commit(kind === 'slip' ? 'Ausschnitt verschieben (Slip)' : 'Clip verschieben (Slide)', (d) => void (n = kind === 'slip' ? seq.slipClips(d, ids, delta) : seq.slideClips(d, ids, delta)));
  return n;
}
/** Slip/Slide der Auswahl per Taste */
export function slipSlideSelected(kind: 'slip' | 'slide', delta: number): number {
  const sel = UI().selection;
  if (!sel.length) {
    toast('Zuerst einen Clip auswählen');
    return 0;
  }
  const n = commitSlipSlide(kind, sel, delta);
  if (!n) toast('Keine Verschiebung möglich (Nachbarn, Quellmaterial oder gesperrte Spur)');
  return n;
}

/* --------------------------------------------------------------- Verschieben */

/** Platzhalter als Zielspur: beim Festschreiben entsteht eine neue Bild- bzw. Tonspur. */
export const NEW_TRACK = 'new:';
const realTracks = <T extends { trackId: string }>(d: Project, list: T[]): T[] => {
  let made = '';
  return list.map((m) => (m.trackId.startsWith(NEW_TRACK) ? { ...m, trackId: (made ||= addTrackAtEnd(d, m.trackId.slice(NEW_TRACK.length) as TrackFamily)) } : m));
};
export function moveClips(moves: seq.SeqMove[], how: seq.Placement & { closeOrigin?: boolean }): boolean {
  let ok = false;
  commit(how.mode === 'insert' ? 'Clips einfügend verschieben' : 'Clips verschieben', (d) => void (ok = seq.moveClipsTo(d, realTracks(d, moves), how)));
  return ok;
}
export function copyClipsTo(items: { id: string; start: number; trackId: string }[], how: seq.Placement): string[] {
  let ids: string[] = [];
  const src = P().clips;
  commit('Clips kopieren', (d) => void (ids = seq.placeCopies(d, realTracks(d, items).filter((i) => src[i.id]).map((i) => ({ clip: src[i.id], start: i.start, trackId: i.trackId })), how)));
  if (ids.length) UI().select(ids);
  return ids;
}
export function nudgeSelection(frames: number, tracks = 0): void {
  const sel = UI().selection;
  if (!sel.length) return toast('Zuerst einen Clip auswählen');
  let ok = false;
  commit('Auswahl verschieben', (d) => void (ok = seq.nudgeClips(d, sel, frames, tracks)), tracks ? undefined : 'nudge');
  if (!ok && tracks) toast('In dieser Richtung gibt es keine passende Spur');
}
/** Auswahl duplizieren: Kopie direkt hinter die Auswahl (überschreibt dort). */
export function duplicateSelection(): void {
  const p = P();
  const clips = UI().selection.map((id) => p.clips[id]).filter(Boolean);
  if (!clips.length) return;
  const len = Math.max(...clips.map(ops.clipEnd)) - Math.min(...clips.map((c) => c.start));
  copyClipsTo(clips.map((c) => ({ id: c.id, start: c.start + len, trackId: c.trackId })), { mode: 'insert' });
}

/* ------------------------------------------------------------- Zwischenablage */

interface BoardItem {
  clip: Clip;
  family: TrackFamily;
  num: number;
}
let board: { items: BoardItem[]; fps: number } | null = null;
/** Kopierte Clips, umgerechnet auf die Bildrate der offenen Sequenz */
const boardItems = (): BoardItem[] => board?.items.map((i) => ({ ...i, clip: clipAtFps(i.clip, board!.fps, P().fps) })) ?? [];
export const hasClipboard = () => !!board;
export const clipboardFirst = () => board?.items[0]?.clip ?? null;

export function copySelection(): boolean {
  const p = P();
  const clips = UI().selection.map((id) => p.clips[id]).filter(Boolean);
  if (!clips.length) return false;
  board = {
    fps: p.fps,
    items: clips.map((c) => ({ clip: structuredClone(c), family: familyOf(p.tracks.find((t) => t.id === c.trackId)!.kind), num: trackNumber(p, c.trackId) })),
  };
  return true;
}
export function cutSelection(): void {
  if (!copySelection()) return;
  const sel = UI().selection;
  commit('Ausschneiden', (d) => void ops.deleteClips(d, sel, false));
}

/**
 * Einfügen am Playhead (Strg+V überschreibt, Strg+Umschalt+V fügt ein). Ziel ist die unterste Zielspur je Gattung; mehrere
 * Spuren behalten ihren Abstand, fehlende Spuren werden angelegt. Der Playhead springt ans Ende.
 */
export function pasteClips(insert = false): void {
  if (!board) return toast('Zwischenablage ist leer');
  const at = head();
  const p0 = P();
  const items = boardItems().filter(({ clip: c }) => (c.kind === 'sequence' ? clipsIn(p0, c.sequenceId) : !('assetId' in c) || p0.assets[c.assetId]));
  if (!items.length) return toast('Die kopierten Clips gehören zu Medien oder Sequenzen, die in diesem Projekt fehlen', 'error');
  const nested = nestProblemOf(p0, items.map((i) => i.clip));
  if (nested) return toast(nestReason(nested), 'error');
  const origin = Math.min(...boardItems().map((i) => i.clip.start));
  let ids: string[] = [];
  let failed = false;
  commit(insert ? 'Einfügen (mit Verschieben)' : 'Einfügen', (d) => {
    const list = (['V', 'A', 'C'] as const).flatMap((fam) => {
      const mine = items.filter((i) => i.family === fam);
      if (!mine.length) return [];
      const min = Math.min(...mine.map((i) => i.num));
      const want = familyTracks(d, fam).findIndex((t) => !t.locked && (fam === 'C' || isTargeted(d, t))) + 1 || min;
      return mine.map((i) => {
        const num = want + (i.num - min);
        while (familyTracks(d, fam).length < num) addTrackAtEnd(d, fam);
        return { clip: i.clip, start: at + i.clip.start - origin, trackId: familyTracks(d, fam)[num - 1].id };
      });
    });
    ids = seq.placeCopies(d, list, { mode: insert ? 'insert' : 'overwrite' });
    failed = !ids.length;
  });
  if (failed) return toast('Einfügen nicht möglich: Zielspur gesperrt', 'error');
  UI().select(ids);
  const p = P();
  engine.seek(Math.max(...ids.map((id) => ops.clipEnd(p.clips[id]))));
}
/** Neue Spur ganz oben (Bild/Untertitel) bzw. ganz unten (Ton) */
function addTrackAtEnd(d: Project, fam: TrackFamily): string {
  const id = ops.addTrack(d, fam === 'A' ? 'audio' : fam === 'C' ? 'caption' : 'video');
  if (fam === 'V') {
    const top = d.tracks.findIndex((t) => isVisualTrack(t.kind));
    ops.moveTrack(d, id, top);
  }
  return id;
}

export function pasteAttributes(what: seq.AttributeSet): void {
  const src = clipboardFirst();
  const sel = UI().selection;
  if (!src || !sel.length) return;
  let n = 0;
  commit('Attribute einfügen', (d) => {
    // Bild-Eigenschaften vom ersten Bildclip, Pegel vom ersten Tonclip der Zwischenablage
    const look = boardItems().find((i) => !isSound(i.clip))?.clip;
    const sound = boardItems().find((i) => isSound(i.clip))?.clip;
    const heard = (id: string) => !!d.clips[id] && isSound(d.clips[id]);
    if (look) n += seq.pasteAttributes(d, look, sel.filter((id) => !heard(id)), { ...what, volume: false });
    if (sound) n += seq.pasteAttributes(d, sound, sel.filter(heard), { volume: what.volume, fades: what.fades });
  });
  toast(n ? `Attribute auf ${n} ${n === 1 ? 'Clip' : 'Clips'} übertragen` : 'Keine passenden Clips in der Auswahl');
}

/** Textwerkzeug: Titel am Playhead auf der ersten freien Bildspur über V1 (sonst neue Spur), an der Klickstelle im Bild. */
export function addTextAt(x: number, y: number): string {
  let id = '';
  commit('Text einfügen', (d) => {
    const at = head();
    const c = ops.createTextClip('', d.fps);
    c.duration = Math.round(5 * d.fps);
    c.transform.x = Math.round(x);
    c.transform.y = Math.round(y);
    const free = familyTracks(d, 'V').slice(1).find((t) => !t.locked && ops.isFree(d, t.id, at, c.duration));
    c.trackId = free?.id ?? addTrackAtEnd(d, 'V');
    c.start = at;
    if (seq.placeNew(d, [c], { mode: 'overwrite' })) id = c.id;
  });
  if (id) UI().select([id]);
  return id;
}

/** Bildgrösse im Rahmen: einpassen (ganzes Bild sichtbar) oder füllen (Rahmen voll, Überstand wird beschnitten) */
export function fitClip(id: string, how: 'fit' | 'fill', natural: { w: number; h: number }): void {
  const p = P();
  const scale = (how === 'fill' ? Math.max : Math.min)(p.width / natural.w, p.height / natural.h);
  commit(how === 'fill' ? 'Rahmen füllen' : 'In Rahmen einpassen', (d) => {
    const c = d.clips[id];
    if (!c) return;
    for (const k of ['x', 'y', 'scale', 'rotation'] as const) delete c.keyframes[k];
    Object.assign(c.transform, { x: 0, y: 0, rotation: 0, scale: Math.round(scale * 1e4) / 1e4 });
  });
}

/* --------------------------------------------- Aktivieren, Verknüpfen, Gruppieren */

const selected = () => UI().selection.map((id) => P().clips[id]).filter(Boolean);

export function toggleEnabled(): void {
  const list = selected();
  if (!list.length) return toast('Zuerst einen Clip auswählen');
  const off = list.some((c) => !c.disabled);
  commit(off ? 'Clip deaktivieren' : 'Clip aktivieren', (d) => {
    for (const { id } of list) if (off) d.clips[id].disabled = true;
    else delete d.clips[id].disabled;
  });
}
/** Strg+L: Verknüpfung der Auswahl lösen, sonst (ab zwei Clips) herstellen. */
export function toggleLink(): void {
  const list = selected();
  if (!list.length) return toast('Zuerst Clips auswählen');
  if (list.some((c) => c.link)) return void unlinkSelection();
  if (list.length < 2) return toast('Zum Verknüpfen mindestens zwei Clips wählen (z. B. Bild und Ton)');
  const link = newId('link');
  commit('Verknüpfen', (d) => {
    for (const { id } of list) d.clips[id].link = link;
  });
}
export function unlinkSelection(): number {
  const sel = UI().selection;
  let n = 0;
  commit('Verknüpfung lösen', (d) => {
    for (const id of sel) if (d.clips[id]?.link) {
      delete d.clips[id].link;
      n++;
    }
  });
  return n;
}
export function groupSelection(): void {
  const list = selected();
  if (list.length < 2) return toast('Zum Gruppieren mindestens zwei Clips wählen');
  const group = newId('group');
  commit('Gruppieren', (d) => {
    for (const { id } of list) d.clips[id].group = group;
  });
}
export function ungroupSelection(): void {
  commit('Gruppierung aufheben', (d) => {
    for (const id of UI().selection) delete d.clips[id]?.group;
  });
}
/** Bild und Ton wieder synchron legen: Clip verschieben oder seinen Ausschnitt schieben (Slip). */
export function fixSync(id: string, how: 'move' | 'slip'): void {
  const off = syncOffset(P(), id);
  const c = P().clips[id];
  if (!off || !c) return;
  let ok = false;
  commit('In Sync bringen', (d) => {
    if (how === 'slip') ok = seq.slipClips(d, [id], c.reverse ? -off : off) !== 0;
    else ok = seq.moveClipsTo(d, [{ id, start: c.start - off, trackId: c.trackId }], { mode: 'overwrite' });
  });
  if (!ok) toast(how === 'slip' ? 'Das Quellmaterial reicht dafür nicht aus' : 'Der Clip läge vor dem Anfang der Sequenz', 'error');
}
export function joinThrough(): void {
  const sel = UI().selection;
  let n = 0;
  commit('Durchgehende Schnitte verbinden', (d) => void (n = seq.joinThroughEdits(d, sel.length > 1 ? sel : undefined)));
  toast(n ? `${n} ${n === 1 ? 'Schnitt' : 'Schnitte'} verbunden` : 'Keine durchgehenden Schnitte gefunden (gleiches Material, lückenlos, gleiche Einstellungen)');
}
/** Eingebetteten Ton (ältere Projekte) als eigene Clips auf Tonspuren legen. `ids` leer = alle Video-Clips. */
export function detachAudio(ids?: string[], quiet = false): number {
  let n = 0;
  commit('Ton auf eigene Spuren legen', (d) => void (n = detachEmbeddedAudio(d, ids)));
  if (n || !quiet) toast(n ? `Ton von ${n} Video-Clip${n === 1 ? '' : 's'} auf eigene Spuren gelegt (Strg+Z macht es rückgängig)` : 'Kein eingebetteter Ton gefunden');
  return n;
}
export const canDetachAudio = () => Object.values(P().clips).some(hasEmbeddedAudio);

/* ----------------------------------------------------------------- Übergänge */

type Medium = 'video' | 'audio';
const matches = (c: Clip, m: Medium) => (m === 'audio' ? isSound(c) : !isSound(c) && c.kind !== 'caption');

/** Übergang an einer Kante: mit dem Nachbarn die gewünschte Art, am freien Ende Ein-/Ausblenden. */
function putTransition(d: Project, e: seq.EdgeRef, dur: number, kind: CutTransition = 'dissolve'): number {
  const c = d.clips[e.id];
  if (!c) return 0;
  const side = e.side === 'l' ? 'in' : 'out';
  const nb = neighbors(d, c)[side === 'in' ? 'prev' : 'next'];
  const t: Transition = { kind: nb ? kind : 'fade', duration: dur };
  return ops.setTransition(d, c.id, side, t) ? 1 : 0;
}

/**
 * Strg+D (Bild) / Strg+Umschalt+D (Ton): am gewählten Schnittpunkt, sonst an beiden Enden der gewählten Clips, sonst am
 * Schnitt beim Playhead auf den Zielspuren (höchstens eine Sekunde entfernt).
 */
export function applyTransition(m: Medium, kind: CutTransition = 'dissolve'): void {
  const p = P();
  const dur = defaultTransitionFrames(p.fps);
  const ui = UI();
  let refs: seq.EdgeRef[] = [];
  if (ui.edges) refs = ui.edges.refs.filter((e) => p.clips[e.id] && matches(p.clips[e.id], m));
  else if (selected().some((c) => matches(c, m))) refs = selected().filter((c) => matches(c, m)).flatMap((c) => [{ id: c.id, side: 'l' as const }, { id: c.id, side: 'r' as const }]);
  else {
    const on = targetedTracks(p).filter((t) => !t.locked && (m === 'audio' ? t.kind === 'audio' : isVisualTrack(t.kind))).map((t) => t.id);
    const near = seq.nearestEdge(p, head(), on);
    const c = near && p.clips[near.id];
    const at = c && (near.side === 'l' ? c.start : ops.clipEnd(c));
    if (near && at !== null && Math.abs(at - head()) <= p.fps) {
      // derselbe Schnitt auf allen Zielspuren
      refs = Object.values(p.clips).filter((x) => on.includes(x.trackId)).flatMap((x): seq.EdgeRef[] => (x.start === at ? [{ id: x.id, side: 'l' }] : ops.clipEnd(x) === at && !neighbors(p, x).next ? [{ id: x.id, side: 'r' }] : []));
    }
  }
  let n = 0;
  if (refs.length) commit(m === 'audio' ? 'Audio-Überblendung' : 'Video-Überblendung', (d) => {
    for (const e of refs) n += putTransition(d, e, dur, kind);
  });
  if (!n) toast('Kein Schnitt gefunden: Schnittpunkt anklicken, Clip wählen oder den Playhead auf einen Schnitt setzen');
}
/** Übergang auf einen Clip ziehen: die nähere Kante bekommt ihn. Liefert auch den Bereich für die Vorschau. */
export function transitionDrop(id: string, frame: number): { edge: seq.EdgeRef; trackId: string; start: number; duration: number } | null {
  const p = P();
  const c = p.clips[id];
  if (!c || c.kind === 'caption' || p.tracks.find((t) => t.id === c.trackId)?.locked) return null;
  const side = frame - c.start < ops.clipEnd(c) - frame ? 'l' : 'r';
  const nb = neighbors(p, c)[side === 'l' ? 'prev' : 'next'];
  const duration = Math.min(defaultTransitionFrames(p.fps), maxTransitionFrames(c, nb ? 'dissolve' : 'fade', nb));
  const at = side === 'l' ? c.start : ops.clipEnd(c);
  return { edge: { id, side }, trackId: c.trackId, start: nb ? at - Math.floor(duration / 2) : side === 'l' ? at : at - duration, duration };
}
export function dropTransition(edge: seq.EdgeRef, kind: CutTransition): void {
  commit('Übergang', (d) => void putTransition(d, edge, defaultTransitionFrames(d.fps), kind));
}
/** Umschalt+D: Standardübergänge an allen Schnitten der Auswahl (Bild und Ton). */
export function applyTransitionsToSelection(): void {
  const list = selected().filter((c) => c.kind !== 'caption');
  if (!list.length) {
    if (UI().edges) {
      const refs = UI().edges!.refs;
      return void commit('Übergänge', (d) => refs.forEach((e) => putTransition(d, e, defaultTransitionFrames(d.fps))));
    }
    return toast('Zuerst Clips auswählen');
  }
  commit('Übergänge auf Auswahl', (d) => {
    for (const c of list) for (const side of ['l', 'r'] as const) putTransition(d, { id: c.id, side }, defaultTransitionFrames(d.fps));
  });
}

/* ------------------------------------------------------- In/Out und Marken */

/** I / O: Quelle oder Sequenz, je nach aktivem Bedienfeld. Der angezeigte Frame gehört beim Out dazu. */
export function setMark(which: 'in' | 'out'): void {
  if (sourceActive()) {
    const n = sourcePlayer.frames();
    if (n === null) return;
    if (which === 'in') SV().setIn(SV().currentFrame);
    else SV().setOut(SV().currentFrame + 1, n);
    return;
  }
  commit(which === 'in' ? 'In setzen' : 'Out setzen', (d) => (which === 'in' ? marks.setIn(d, head()) : marks.setOut(d, head())), 'inout');
}
export function clearMark(which: 'in' | 'out' | 'both'): void {
  if (sourceActive()) {
    SV().clearMarks(which);
    return;
  }
  commit('In/Out löschen', (d) => marks.clearInOut(d, which));
}
export function goToMark(which: 'in' | 'out'): void {
  if (sourceActive()) {
    const { inFrame, outFrame } = SV();
    const n = sourcePlayer.frames();
    sourcePlayer.pause();
    if (which === 'in') sourcePlayer.seekFrame(inFrame ?? 0);
    else if (n !== null) sourcePlayer.seekFrame((outFrame ?? n) - 1);
    return;
  }
  const p = P();
  engine.seek(which === 'in' ? p.inPoint ?? 0 : (p.outPoint ?? ops.projectDuration(p)) - 1);
}
/** Clip unter dem Playhead (Auswahl zuerst, dann oberste Zielspur) */
export function clipAtPlayhead(frame = head()): Clip | undefined {
  const p = P();
  const at = (c: Clip) => c.start <= frame && frame < ops.clipEnd(c);
  const sel = selected().filter(at);
  if (sel.length) return sel[0];
  const order = targetedTracks(p).length ? targetedTracks(p) : p.tracks;
  for (const t of order) {
    const c = Object.values(p.clips).find((x) => x.trackId === t.id && at(x));
    if (c) return c;
  }
  return undefined;
}
/** X: In/Out um den Clip am Playhead (Quelle: ganzer Clip) */
export function markClip(): void {
  if (sourceActive()) {
    const n = sourcePlayer.frames();
    if (n !== null) {
      SV().setIn(0);
      SV().setOut(n, n);
    }
    return;
  }
  const c = clipAtPlayhead();
  if (!c) return toast('Am Playhead liegt auf den Zielspuren kein Clip');
  commit('Clip markieren', (d) => marks.setRange(d, c.start, ops.clipEnd(c)));
}
/** /: In/Out um die Auswahl (oder die gewählte Lücke) */
export function markSelection(): void {
  const list = selected();
  const g = UI().gap;
  if (!list.length && !g) return markClip();
  const a = g ? g.start : Math.min(...list.map((c) => c.start));
  const b = g ? g.end : Math.max(...list.map(ops.clipEnd));
  commit('Auswahl markieren', (d) => marks.setRange(d, a, b));
}

/** M: Marke am Playhead; liegt dort schon eine, öffnet sich ihr Dialog (M doppelt drücken = benennen). */
export function markerAtPlayhead(): void {
  const f = head();
  const old = P().markers?.find((m) => m.frame === f);
  if (old) return useUI.setState({ dialog: { kind: 'marker', id: old.id } });
  commit('Marke setzen', (d) => void marks.addMarker(d, f));
}
export function goToMarker(dir: -1 | 1): void {
  const m = dir > 0 ? marks.markerAfter(P(), head()) : marks.markerBefore(P(), head());
  if (m) engine.seek(m.frame);
  else toast(dir > 0 ? 'Keine Marke nach dem Playhead' : 'Keine Marke vor dem Playhead');
}
export function deleteMarker(id?: string): void {
  const m = id ? P().markers?.find((x) => x.id === id) : P().markers?.find((x) => x.frame === head());
  if (!m) return toast('Am Playhead ist keine Marke');
  commit('Marke löschen', (d) => marks.removeMarker(d, m.id));
}
export const deleteAllMarkers = () => void commit('Alle Marken löschen', (d) => void delete d.markers);
export const updateMarker = (id: string, patch: Parameters<typeof marks.updateMarker>[2], coalesce?: string) => void commit('Marke ändern', (d) => marks.updateMarker(d, id, patch), coalesce);

/* ----------------------------------------------------------------- Navigation */

/** Wo der letzte Sprung gelandet ist. Während der Wiedergabe ist der Playhead beim nächsten Druck schon weiter: Rasch nacheinander zählt
 *  darum diese Stelle, sonst käme man nie über einen Schnitt zurück (gleich wie in Tun). */
let landed = { frame: 0, at: -Infinity };
function editOrigin(dir: -1 | 1): number {
  const { frame, playing, rate } = useTransport.getState(), ago = performance.now() - landed.at, fps = P().fps;
  if (!playing || ago > 900 || Math.abs(frame - landed.frame - (rate * fps * ago) / 1000) > fps) return frame; // schon länger her oder inzwischen woanders
  return dir > 0 ? Math.max(frame, landed.frame) : Math.min(frame, landed.frame);
}
/** ↑ / ↓: nächster/voriger Schnitt auf den Zielspuren; `any` (Umschalt) = auf allen Spuren */
export function goToEdit(dir: -1 | 1, any = false): void {
  if (sourceActive()) return goToMark(dir < 0 ? 'in' : 'out');
  const t = any || !targetedTracks(P()).length ? allTracks() : targetedTracks(P()).map((x) => x.id);
  const pts = seq.editPointsOn(P(), t);
  const f = editOrigin(dir);
  const to = dir > 0 ? pts.find((x) => x > f) : [...pts].reverse().find((x) => x < f) ?? (f > 0 ? 0 : undefined);
  if (to === undefined) return;
  engine.seek(to);
  landed = { frame: to, at: performance.now() };
}
export function goToClipEdge(which: 'start' | 'end'): void {
  const list = selected();
  if (!list.length) return toast('Zuerst einen Clip auswählen');
  engine.seek(which === 'start' ? Math.min(...list.map((c) => c.start)) : Math.max(...list.map(ops.clipEnd)) - 1);
}
/** D: Clip am Playhead wählen */
export function selectAtPlayhead(): void {
  const p = P();
  const f = head();
  const t = targetedTracks(p).length ? targetedTracks(p) : p.tracks;
  const ids = Object.values(p.clips).filter((c) => t.some((x) => x.id === c.trackId) && c.start <= f && f < ops.clipEnd(c)).map((c) => c.id);
  if (ids.length) UI().select(ids);
  else toast('Am Playhead liegt auf den Zielspuren kein Clip');
}
/** Strg+↑ / Strg+↓: nächsten/vorigen Clip auf derselben Spur wählen */
export function selectNeighbor(dir: -1 | 1): void {
  const p = P();
  const cur = selected()[0] ?? clipAtPlayhead();
  if (!cur) return;
  const list = ops.clipsOnTrack(p, cur.trackId);
  const i = list.findIndex((c) => c.id === cur.id);
  const n = selected().length ? list[i + dir] : cur;
  if (n) UI().select([n.id]);
}
export function selectAll(): void {
  const p = P();
  const open = new Set(p.tracks.filter((t) => !t.locked).map((t) => t.id));
  UI().select(Object.values(p.clips).filter((c) => open.has(c.trackId)).map((c) => c.id));
}
/** Nächste/vorige Lücke auf den Zielspuren */
export function goToGap(dir: -1 | 1): void {
  const p = P();
  const f = head();
  const starts = new Set<number>();
  for (const t of targetedTracks(p)) {
    let cursor = 0;
    for (const c of ops.clipsOnTrack(p, t.id)) {
      if (c.start > cursor) starts.add(cursor);
      cursor = ops.clipEnd(c);
    }
  }
  const list = [...starts].sort((a, b) => a - b);
  const to = dir > 0 ? list.find((x) => x > f) : [...list].reverse().find((x) => x < f);
  if (to === undefined) toast('Keine weitere Lücke auf den Zielspuren');
  else engine.seek(to);
}

/* ---------------------------------------------------------------- Match Frame */

/** F: Quelle des Clips am Playhead im Quellmonitor an genau diesem Bild öffnen (In/Out der Quelle bleiben). Eine verschachtelte Sequenz öffnet sich an diesem Bild. */
export function matchFrame(): void {
  const c = clipAtPlayhead();
  if (c?.kind === 'sequence') return void openNested(c.id, head());
  if (!c || (c.kind !== 'video' && c.kind !== 'audio' && c.kind !== 'image')) return toast('Am Playhead liegt auf den Zielspuren kein Medien-Clip');
  sourcePlayer.pause();
  const f = c.kind === 'image' ? 0 : Math.max(0, Math.round(sourceFrame(c, head() - c.start)));
  SV().openAsset(c.assetId, f);
  sourcePlayer.seekFrame(f);
  UI().setFocus('source');
}
/** Umschalt+R: Bild aus dem Quellmonitor in der Sequenz suchen und den Playhead dorthin setzen. */
export function reverseMatchFrame(): void {
  const id = SV().activeAssetId;
  if (!id) return toast('Im Quellmonitor ist kein Medium geöffnet');
  const f = SV().currentFrame;
  const p = P();
  let best: { at: number; d: number } | null = null;
  for (const c of Object.values(p.clips)) {
    if ((c.kind !== 'video' && c.kind !== 'audio') || c.assetId !== id || f < c.srcIn - 0.5 || f >= sourceOut(c) - 0.01) continue;
    let local = 0;
    let bd = Infinity;
    // Quellframe → lokale Position: linear, daher direkt lösbar; Rundung über die beiden Nachbarn absichern
    const guess = c.reverse ? c.duration - 1 - (f - c.srcIn) / (c.speed ?? 1) : (f - c.srcIn) / (c.speed ?? 1);
    for (const l of [Math.floor(guess), Math.ceil(guess)]) {
      const x = Math.max(0, Math.min(c.duration - 1, l));
      const dd = Math.abs(sourceFrame(c, x) - f);
      if (dd < bd) [bd, local] = [dd, x];
    }
    const at = c.start + local;
    const d = Math.abs(at - head());
    if (!best || d < best.d) best = { at, d };
  }
  if (!best) return toast('Dieses Bild kommt in der Sequenz nicht vor');
  engine.seek(best.at);
  UI().setFocus('timeline');
}

/* ------------------------------------------------- Aus der Quelle in die Sequenz */

export type FitChoice = 'speed' | 'srcIn' | 'srcOut' | 'seqIn' | 'seqOut';

/**
 * Einfügen (,) / Überschreiben (.) aus dem Quellmonitor. Es gelten Quell-In/Out, Sequenz-In/Out (sonst der Playhead) und die
 * Quell-Zuordnung im Spurkopf. Bei drei Punkten wird der vierte berechnet; passen vier Punkte nicht zusammen, fragt ein Dialog.
 */
export function editFromSource(mode: 'insert' | 'overwrite', fit?: FitChoice): boolean {
  const sv = SV();
  const p = P();
  const asset = sv.activeAssetId ? p.assets[sv.activeAssetId] : undefined;
  if (!asset) {
    toast('Zuerst ein Medium im Quellmonitor öffnen (Doppelklick im Media-Bin)');
    return false;
  }
  if (!isOnline(asset.id)) {
    toast('Datei fehlt – Medium zuerst neu verknüpfen', 'error');
    return false;
  }
  const patch = resolvePatch(p, UI().patchV, UI().patchA);
  const wantV = asset.kind !== 'audio' && !(asset.kind === 'video' && sv.mode === 'audio');
  const wantA = asset.kind === 'audio' || (asset.kind === 'video' && sv.mode !== 'video' && asset.audio !== false);
  // «Nur Audio/Nur Video» gewinnt über eine ausgeschaltete Zuordnung der jeweils anderen Gattung
  const useV = wantV && UI().patchV !== null;
  const useA = wantA && UI().patchA !== null;
  if (!useV && !useA) {
    toast('Die Quell-Zuordnung ist ausgeschaltet: im Spurkopf links V1 bzw. A1 anklicken', 'error');
    return false;
  }

  const seqMarks = p.inPoint !== undefined || p.outPoint !== undefined;
  const total = asset.kind === 'image' ? null : ops.assetDurationFrames(asset, p.fps);
  let si: number | null = sv.inFrame;
  let so: number | null = sv.outFrame;
  let ti: number | null = p.inPoint ?? (p.outPoint === undefined ? head() : null);
  let to: number | null = p.outPoint ?? null;
  let speed = 1;
  if (asset.kind === 'image') {
    // Standbild: Länge aus der Sequenz, sonst Vorgabe
    si = 0;
    so = ti !== null && to !== null ? to - ti : Math.round(5 * p.fps);
  } else {
    if (ti !== null && to !== null && si === null && so === null) si = 0; // nur Sequenz-Bereich gesetzt: ab Anfang füllen
    if (ti !== null && to !== null && si !== null && so !== null && so - si !== to - ti) {
      if (!fit) {
        useUI.setState({ dialog: { kind: 'fit', mode } });
        return false;
      }
      if (fit === 'speed') speed = (so - si) / (to - ti);
      else if (fit === 'srcIn') si = null;
      else if (fit === 'srcOut') so = null;
      else if (fit === 'seqIn') ti = null;
      else to = null;
    }
    if (ti === null || to === null) {
      // höchstens ein Sequenz-Punkt: fehlende Quellpunkte sind Anfang/Ende des Mediums
      si ??= 0;
      so ??= total;
    }
  }
  const r = resolveThreePoint({ sourceIn: si, sourceOut: so, timelineIn: ti, timelineOut: to });
  if (!r) return false;

  let made: string[] = [];
  let end = 0;
  commit(mode === 'insert' ? 'Quelle einfügen' : 'Quelle überschreiben', (d) => {
    const videoTrack = useV ? patch.video ?? addTrackAtEnd(d, 'V') : null;
    const audioTrack = useA ? patch.audio ?? addTrackAtEnd(d, 'A') : null;
    const clips = seq.buildFromSource(d, { assetId: asset.id, sourceIn: r.sourceIn, sourceOut: r.sourceOut, at: r.timelineIn, videoTrack, audioTrack });
    if (speed !== 1 && ti !== null && to !== null) for (const c of clips) if (isTimed(c)) {
      const span = c.duration;
      c.speed = normalizeSpeed(speed); // «Tempo anpassen»: ganzer Quellbereich in die markierte Länge
      c.duration = Math.max(1, Math.min(to - ti, Math.floor(span / c.speed + 1e-6)));
    }
    if (!seq.placeNew(d, clips, { mode })) return;
    if (seqMarks) marks.clearInOut(d);
    made = clips.map((c) => c.id);
    end = Math.max(...clips.map(ops.clipEnd));
  });
  if (!made.length) {
    toast('Nicht möglich: Die zugeordnete Spur ist gesperrt', 'error');
    return false;
  }
  UI().select(made);
  engine.seek(end);
  return true;
}

/* -------------------------------------------------------- Drag & Drop auf Spuren */

export interface DropPlan {
  items: { trackId: string; start: number; duration: number }[];
  ok: boolean;
  /** Anzahl der Clips, die entstehen (mehr als `items` = es braucht neue Spuren) */
  parts?: number;
  /** Grund, falls nicht möglich */
  why?: string;
}

export const payloadFrames = (p: Project, payload: DragPayload): number => {
  if (payload.type === 'range') return Math.max(1, payload.out - payload.in);
  if (payload.type === 'sequence') return Math.max(1, sequenceFrames(p, payload.sequenceId) ?? 0);
  if (payload.type !== 'asset') return Math.round(4 * p.fps);
  const a = p.assets[payload.assetId];
  if (!a) return p.fps;
  return a.kind === 'image' ? Math.round(5 * p.fps) : Math.max(1, Math.round((a.duration ?? 1) * p.fps));
};

/** Warum sich eine Sequenz nicht in die offene legen lässt; null = es geht */
export function nestRefusal(p: Project, sequenceId: string): string | null {
  const why = nestProblem(p, sequenceId);
  if (why) return nestReason(why);
  return sequenceFrames(p, sequenceId) ? null : 'Diese Sequenz ist noch leer';
}

/** Wohin fällt der Inhalt? Bild auf Vn bringt seinen Ton auf An mit (wie in Premiere). `trackId` null = neue Spur. */
function dropTracks(p: Project, payload: DragPayload, trackId: string | null): { v: string | null | 'new'; a: string | null | 'new'; bad?: string } {
  const track = trackId ? p.tracks.find((t) => t.id === trackId) : undefined;
  if (payload.type !== 'asset' && payload.type !== 'range' && payload.type !== 'sequence') {
    if (!track) return { v: 'new', a: null };
    return isVisualTrack(track.kind) ? { v: track.id, a: null } : { v: null, a: null, bad: 'Titel und Einstellungsebenen gehören auf eine Bildspur' };
  }
  let [hasV, hasA] = [true, true];
  if (payload.type === 'sequence') {
    const bad = nestRefusal(p, payload.sequenceId);
    if (bad) return { v: null, a: null, bad };
  } else {
    const asset = p.assets[payload.assetId];
    if (!asset) return { v: null, a: null, bad: 'Medium nicht gefunden' };
    const mode = payload.type === 'range' ? payload.mode : 'both';
    hasV = asset.kind !== 'audio' && mode !== 'audio';
    hasA = asset.kind === 'audio' || (asset.kind === 'video' && asset.audio !== false && mode !== 'video');
  }
  if (!track) return { v: hasV ? 'new' : null, a: hasA ? 'new' : null };
  if (track.kind === 'audio') return hasA ? { v: null, a: track.id } : { v: null, a: null, bad: 'Dieser Inhalt hat keinen Ton' };
  if (!isVisualTrack(track.kind)) return { v: null, a: null, bad: 'Auf Untertitelspuren liegen nur Untertitel' };
  if (!hasV) return { v: null, a: null, bad: 'Ton gehört auf eine Audiospur' };
  if (!hasA) return { v: track.id, a: null };
  return { v: track.id, a: familyTracks(p, 'A')[trackNumber(p, track.id) - 1]?.id ?? 'new' };
}

export function planDrop(payload: DragPayload, trackId: string | null, start: number): DropPlan {
  const p = P();
  const t = dropTracks(p, payload, trackId);
  if (t.bad) return { items: [], ok: false, why: t.bad };
  const duration = payloadFrames(p, payload);
  const ids = [t.v, t.a].filter((x): x is string => !!x && x !== 'new');
  const locked = ids.find((id) => p.tracks.find((x) => x.id === id)?.locked);
  return { items: ids.map((id) => ({ trackId: id, start, duration })), ok: !locked, parts: [t.v, t.a].filter(Boolean).length, why: locked ? `«${trackName(locked)}» ist gesperrt` : undefined };
}

/** Inhalt ablegen: überschreibt (Standard) oder fügt ein (Strg). Gibt den Endframe zurück, null = nichts abgelegt. */
export function dropOnTrack(payload: DragPayload, trackId: string | null, start: number, insert = false): number | null {
  const plan = planDrop(payload, trackId, start);
  if (!plan.ok) {
    toast(plan.why ?? 'Hier nicht möglich', 'error');
    return null;
  }
  let made: Clip[] = [];
  commit(insert ? 'Einfügen' : 'Ablegen', (d) => {
    const t = dropTracks(d, payload, trackId);
    const v = t.v === 'new' ? addTrackAtEnd(d, 'V') : t.v;
    const a = t.a === 'new' ? addTrackAtEnd(d, 'A') : t.a;
    let clips: Clip[];
    if (payload.type === 'sequence') clips = buildNested(d, payload.sequenceId, start, v, a);
    else if (payload.type === 'asset' || payload.type === 'range') {
      clips = seq.buildFromSource(d, { assetId: payload.assetId, sourceIn: payload.type === 'range' ? payload.in : null, sourceOut: payload.type === 'range' ? payload.out : null, at: start, videoTrack: v, audioTrack: a });
    } else {
      const c = payload.type === 'text' ? ops.createTextClip(v!, d.fps) : payload.type === 'adjustment' ? ops.createAdjustmentClip(v!, d.fps) : ops.createLowerThirdClip(payload.template, v!, d.fps, payload.style);
      c.start = start;
      clips = [c];
    }
    if (seq.placeNew(d, clips, { mode: insert ? 'insert' : 'overwrite' })) made = clips.map((c) => ({ ...c }));
  });
  if (!made.length) return null;
  UI().select(made.map((c) => c.id));
  return Math.max(...made.map(ops.clipEnd));
}

/** Clip durch Medium bzw. Quellausschnitt ersetzen; ohne `payload` durch den Inhalt des Quellmonitors ab In (bzw. seiner Position) */
export function replaceWith(id: string, payload?: DragPayload): boolean {
  const sv = SV();
  const from = payload?.type === 'range' ? { a: payload.assetId, at: payload.in } : payload?.type === 'asset' ? { a: payload.assetId, at: 0 } : sv.activeAssetId ? { a: sv.activeAssetId, at: sv.inFrame ?? sv.currentFrame } : null;
  if (!from) {
    toast('Zuerst ein Medium im Quellmonitor öffnen');
    return false;
  }
  let ok = false;
  commit('Clip ersetzen', (d) => void (ok = seq.replaceClip(d, id, from.a, from.at, UI().linkSel)));
  if (!ok) toast('Dieser Clip lässt sich damit nicht ersetzen (Bild durch Bild, Ton durch Ton)', 'error');
  return ok;
}
/** Kann ein Medium den Inhalt dieses Clips ersetzen? */
export const canReplace = (id: string, payload: DragPayload): boolean => {
  const c = P().clips[id];
  const a = payload.type === 'asset' || payload.type === 'range' ? P().assets[payload.assetId] : undefined;
  return !!a && !!c && 'assetId' in c && !P().tracks.find((t) => t.id === c.trackId)?.locked && (c.kind === 'audio' ? a.kind === 'audio' || (a.kind === 'video' && a.audio !== false) : a.kind !== 'audio');
};

/* ------------------------------------------------------------ Tempo und Pegel */

/** Geschwindigkeit/Dauer (Dialog): Tempo als Faktor, optional rückwärts und mit Nachrücken */
export function applySpeed(ids: string[], speed: number, opts: { reverse?: boolean; ripple?: boolean; holdPitch?: boolean }): void {
  let r = { changed: 0, clamped: false, blocked: null as string | null };
  commit('Geschwindigkeit/Dauer', (d) => void (r = seq.setSpeed(d, ids, speed, opts)));
  if (r.blocked) toast(blockedText(r.blocked, 'Lücke bleibt'), 'error');
  else if (r.clamped) toast('Der nächste Clip begrenzt die Länge – mit «Nachfolgende Clips verschieben» bleibt der ganze Ausschnitt erhalten');
}

/** Clip-Pegel setzen oder ändern (Faktor). Mit Keyframes verschiebt sich die ganze Kurve. */
export function changeGain(ids: string[], fn: (g: number) => number, label = 'Audioverstärkung', coalesce?: string): void {
  commit(label, (d) => {
    for (const id of ids) {
      const c = d.clips[id];
      if (!c || !hasSound(c) || d.tracks.find((t) => t.id === c.trackId)?.locked) continue;
      c.gain = clampGain(fn(c.gain));
      for (const k of c.keyframes.gain ?? []) k.v = clampGain(fn(k.v));
    }
  }, coalesce);
}

/* ------------------------------------------------------------- Spur-Schalter */

export function toggleTarget(id: string): void {
  commit('Zielspur', (d) => {
    const t = d.tracks.find((x) => x.id === id);
    if (t) t.target = !isTargeted(d, t);
  });
}
export function toggleSync(id: string, all = false): void {
  commit('Sync-Sperre', (d) => {
    const t = d.tracks.find((x) => x.id === id);
    if (!t) return;
    const on = t.syncLock === false;
    for (const x of all ? d.tracks : [t]) if (on) delete x.syncLock;
    else x.syncLock = false;
  });
}
/** Umschalt-Klick auf einen Schalter: alle Spuren derselben Gattung gleich setzen */
export function toggleTrackFlag(id: string, flag: 'muted' | 'locked' | 'solo', all = false): void {
  commit({ muted: 'Spur ein-/ausblenden', locked: 'Spur sperren', solo: 'Solo' }[flag], (d) => {
    const t = d.tracks.find((x) => x.id === id);
    if (!t) return;
    const v = !t[flag];
    const same = (x: Track) => familyOf(x.kind) === familyOf(t.kind);
    for (const x of all ? d.tracks.filter(same) : [t]) x[flag] = v;
  });
}
/** Quell-Zuordnung: Klick auf eine andere Spur verlegt sie, Klick auf die aktuelle schaltet sie aus. */
export function togglePatch(track: Track): void {
  const key = track.kind === 'audio' ? 'patchA' : 'patchV';
  const cur = resolvePatch(P(), UI().patchV, UI().patchA)[track.kind === 'audio' ? 'audio' : 'video'];
  useUI.setState({ [key]: UI()[key] !== null && cur === track.id ? null : track.id });
}
