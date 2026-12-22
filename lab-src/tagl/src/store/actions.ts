/**
 * Anwendungslogik zwischen UI und Modell: übersetzt Benutzerabsichten in commit()-Aufrufe.
 * Hier liegt kein UI-Code und keine Zeichenlogik.
 */
import type { Asset, AnimProp, Clip, ClipKind, LowerThirdTemplateId, Project, TrackEq, TrackKind, Transform, Transition } from '../model/types';
import { defaultTransitionFrames, neighbors } from '../model/transitions';
import * as ops from '../model/ops';
import { newId } from '../model/ids';
import { addVideoWithAudio, linkedPartners, relinkCopies } from '../model/links';
import { clampBezier } from '../model/keyframes';
import type { BezierPoints, Interpolation } from '../model/types';
import { hasKeyframeAt, removeKeyframe, setKeyframe } from '../model/keyframes';
import { resolveTransform } from '../engine/evaluate';
import { engine } from '../engine/playback';
import { mediaPool } from '../engine/audio';
import { clearRuntime, ensurePeaks, importFile, relinkAssets } from '../engine/mediaRegistry';
import { idbHandleStore, restoreFromHandles, supportsFileSystemAccess, type FileHandleLike, type HandleStore, type PickedFile } from '../engine/fileHandles';
import { createProject, IMAGE_DEFAULT_SECONDS, settingsForFirstVideo } from '../model/defaults';
import { parseProject, serializeProject } from '../model/serialize';
import { useProject } from './projectStore';
import { useTransport } from './transportStore';
import { useUI } from './uiStore';
import { useSourceViewer } from './sourceViewerStore';
import type { DragPayload } from './dnd';

const commit = (label: string, recipe: (d: Project) => void, coalesce?: string) =>
  useProject.getState().commit(label, recipe, coalesce ? { coalesce } : undefined);
const project = () => useProject.getState().project;
const playhead = () => useTransport.getState().frame;
const toast = (t: string, k: 'info' | 'error' = 'info') => useUI.getState().toast(t, k);

function guarded(label: string, recipe: (d: Project) => void): boolean {
  try {
    return commit(label, recipe);
  } catch (e) {
    toast((e as Error).message, 'error');
    return false;
  }
}

/* ------------------------------------------------------------------ Medien */

export async function importFiles(files: File[], handles?: (FileHandleLike | undefined)[]) {
  const added: Asset[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    try {
      const a = await importFile(f);
      if (a) {
        added.push(a);
        const h = handles?.[i];
        if (h) void idbHandleStore.put(a.id, h); // für automatisches Relink beim nächsten Laden
      }
      else toast(`${f.name}: Dateityp wird nicht unterstützt`, 'error');
    } catch (e) {
      toast(`${f.name}: ${(e as Error).message}`, 'error');
    }
  }
  if (added.length) {
    // Erstes Video in einem leeren Projekt: Bildrate und Format übernehmen (nur sinnvoll, solange es keine Clips gibt)
    const first = added.find((a) => a.kind === 'video');
    const proj = useProject.getState().project;
    if (first && Object.keys(proj.clips).length === 0 && Object.keys(proj.assets).length === 0) {
      const want = settingsForFirstVideo(first);
      const patch: Partial<Pick<Project, 'width' | 'height' | 'fps'>> = {};
      if (want.fps && want.fps !== proj.fps) patch.fps = want.fps;
      if (want.width && want.height && (want.width !== proj.width || want.height !== proj.height)) Object.assign(patch, { width: want.width, height: want.height });
      if (Object.keys(patch).length) {
        setProjectSettings(patch);
        const fpsTxt = first.fps && Math.abs(first.fps - Math.round(first.fps)) > 0.01 ? ` (Video: ${first.fps.toFixed(2)} fps)` : '';
        toast(`Projekt an das erste Video angepasst: ${patch.width ?? proj.width} × ${patch.height ?? proj.height}, ${patch.fps ?? proj.fps} fps${fpsTxt}`, 'info');
      }
    }
    commit('Medien importieren', (p) => {
      for (const a of added) p.assets[a.id] = a;
    });
    for (const a of added) if (a.kind !== 'image') void ensurePeaks(a.id);
  }
  return added;
}

/** Importiert Auswahl/Drop samt File-Handles (wo der Browser sie liefert). */
export function importPicked(picked: PickedFile[]) {
  return importFiles(picked.map((x) => x.file), picked.map((x) => x.handle));
}

export function removeAsset(assetId: string) {
  const p = project();
  const used = Object.values(p.clips).filter((c) => (c.kind === 'video' || c.kind === 'audio' || c.kind === 'image') && c.assetId === assetId).length;
  if (used > 0 && !window.confirm(`Dieses Medium wird von ${used} Clip(s) verwendet. Medium und Clips entfernen?`)) return;
  commit('Medium entfernen', (d) => void ops.removeAsset(d, assetId));
  void idbHandleStore.delete(assetId);
}

/**
 * Automatisches Relink über gespeicherte File-Handles. `interactive`: Berechtigung ggf. per Dialog anfordern
 * (nur nach Nutzeraktion). Gibt die Zahl der wiederverknüpften Medien zurück; der Rest bleibt für den Relink-Dialog.
 */
export async function autoRelink(interactive = false, store: HandleStore = idbHandleStore): Promise<number> {
  if (!supportsFileSystemAccess()) return 0;
  const missing = Object.values(project().assets).filter((a) => !isOnlineAsset(a.id));
  if (!missing.length) return 0;
  const r = await restoreFromHandles(missing, store, { requestPermission: interactive });
  let n = 0;
  if (r.files.length) {
    // Das Projekt kann inzwischen gewechselt haben – nur noch fehlende Assets verknüpfen
    const still = Object.values(project().assets).filter((a) => !isOnlineAsset(a.id));
    n = (await relinkAssets(still, r.files)).length;
    mediaPool.refreshAssets();
  }
  useUI.getState().set({ pendingHandleAccess: r.needPermission.length });
  if (n) toast(`${n} Medium/Medien automatisch verknüpft`);
  return n;
}

/** Klick im Relink-Dialog: Zugriff auf gemerkte Dateien erlauben und verknüpfen. */
export async function grantHandleAccess() {
  const n = await autoRelink(true);
  if (!n) toast('Zugriff nicht erteilt oder Dateien nicht mehr vorhanden', 'error');
}

export async function relink(files: File[]) {
  const p = project();
  const missing = Object.values(p.assets).filter((a) => !isOnlineAsset(a.id));
  const restored = await relinkAssets(missing, files);
  mediaPool.refreshAssets();
  toast(restored.length ? `${restored.length} Medium/Medien verknüpft` : 'Keine passenden Dateien gefunden', restored.length ? 'info' : 'error');
}

import { isOnline } from '../engine/mediaRegistry';
export const isOnlineAsset = isOnline;

/* ------------------------------------------------------------- Platzieren */

function clipKindFor(assetKind: 'video' | 'audio' | 'image', trackKind: TrackKind): ClipKind {
  return trackKind === 'audio' && assetKind === 'video' ? 'audio' : assetKind;
}

function makeClip(p: Project, payload: DragPayload, trackId: string): Clip | null {
  const track = p.tracks.find((t) => t.id === trackId);
  if (!track) return null;
  if (payload.type === 'text') return ops.createTextClip(trackId, p.fps);
  if (payload.type === 'adjustment') return ops.createAdjustmentClip(trackId, p.fps);
  if (payload.type === 'lowerThird') return ops.createLowerThirdClip(payload.template, trackId, p.fps, payload.style);
  const asset = p.assets[payload.assetId];
  if (!asset) return null;
  return ops.createMediaClip(asset, clipKindFor(asset.kind, track.kind) as 'video' | 'audio' | 'image', trackId, p.fps);
}

export function placeOnTrack(payload: DragPayload, trackId: string, start: number): string | null {
  const p = project();
  const clip = makeClip(p, payload, trackId);
  if (!clip) return null;
  const track = p.tracks.find((t) => t.id === trackId)!;
  const linkedAsset = payload.type === 'asset' && clip.kind === 'video' && track.kind === 'video' && !track.locked;
  if (linkedAsset) {
    // Video mit Ton: Bild auf der Videospur, Ton als eigener verknüpfter Clip auf einer Audiospur darunter
    let vid: string | null = null;
    const ok = guarded('Clip einfügen', (d) => {
      const c = addVideoWithAudio(d, { assetId: (payload as { assetId: string }).assetId, sourceInFrame: null, sourceOutFrame: null, trackId, timelineStartFrame: start, mode: 'both', placement: 'free' });
      vid = c?.id ?? null;
    });
    if (ok && vid) {
      const sel = [vid, ...linkedPartners(project(), vid).map((c) => c.id)];
      useUI.getState().select(sel);
      return vid;
    }
    return null;
  }
  if (!ops.canPlace(track.kind, clip.kind)) {
    toast('Dieser Inhalt passt nicht auf diesen Spurtyp', 'error');
    return null;
  }
  let id: string | null = null;
  if (guarded('Clip einfügen', (d) => void (id = ops.insertClip(d, clip, start).id))) {
    useUI.getState().select([clip.id]);
    return clip.id;
  }
  return id;
}

function targetTrackKind(payload: DragPayload, p: Project): TrackKind {
  if (payload.type !== 'asset') return 'graphic';
  const a = p.assets[payload.assetId];
  return a?.kind === 'video' ? 'video' : a?.kind === 'audio' ? 'audio' : 'graphic';
}

/** Fügt Inhalt am Playhead auf der ersten passenden, nicht gesperrten Spur ein (legt bei Bedarf eine Spur an). */
export function appendAtPlayhead(payload: DragPayload) {
  const p = project();
  const kind = targetTrackKind(payload, p);
  const dur = payloadDuration(payload);
  const head = playhead();
  // erste entsperrte Spur dieses Typs, auf der am Playhead Platz ist – sonst neue Spur anlegen
  let track = p.tracks.find((t) => t.kind === kind && !t.locked && ops.isFree(p, t.id, head, dur));
  if (!track) {
    let newId = '';
    commit('Spur hinzufügen', (d) => void (newId = ops.addTrack(d, kind)));
    track = project().tracks.find((t) => t.id === newId);
  }
  if (track) placeOnTrack(payload, track.id, playhead());
}

/* ---------------------------------------------------------- Quellmonitor */

/**
 * Übernimmt den im Quellmonitor markierten Bereich in die Timeline (ein Undo-Schritt).
 * Spur: erste entsperrte Spur passenden Typs (bei «frei» mit Platz am Playhead); gibt es keine, wird eine angelegt.
 * Danach springt der Playhead ans Ende des neuen Clips, damit der nächste Ausschnitt direkt anschliesst.
 */
export function sendRangeToTimeline(placement: ops.RangePlacement): string | null {
  const sv = useSourceViewer.getState();
  const p = project();
  const asset = sv.activeAssetId ? p.assets[sv.activeAssetId] : undefined;
  if (!asset) return null;
  if (!isOnline(asset.id)) {
    toast('Datei fehlt – Medium zuerst neu verknüpfen', 'error');
    return null;
  }
  const mode = asset.kind === 'video' ? sv.mode : 'both';
  const kind: TrackKind = asset.kind === 'audio' || (asset.kind === 'video' && mode === 'audio') ? 'audio' : 'video';
  const probe = ops.clampSourceRange(asset.kind === 'image' ? null : ops.assetDurationFrames(asset, p.fps), sv.inFrame, sv.outFrame);
  const dur = asset.kind === 'image' ? Math.round(IMAGE_DEFAULT_SECONDS * p.fps) : probe.out - probe.in;
  const start = playhead();
  const free = (t: Project['tracks'][number]) => !t.locked && t.kind === kind && (placement !== 'free' || ops.isFree(p, t.id, start, dur));
  let track = p.tracks.find(free);
  if (!track) {
    let newId = '';
    commit('Spur hinzufügen', (d) => void (newId = ops.addTrack(d, kind)));
    track = project().tracks.find((t) => t.id === newId);
  }
  if (!track) return null;
  const trackId = track.id;
  let clipId: string | null = null;
  let end = start;
  const label = placement === 'insert' ? 'Quelle einfügen' : placement === 'overwrite' ? 'Quelle überschreiben' : 'Quelle übernehmen';
  const ok = guarded(label, (d) => {
    const c = addVideoWithAudio(d, { assetId: asset.id, sourceInFrame: sv.inFrame, sourceOutFrame: sv.outFrame, trackId, timelineStartFrame: start, mode, placement });
    if (!c) throw new Error('Ausschnitt konnte nicht eingefügt werden (Spur gesperrt oder unpassend)');
    clipId = c.id;
    end = c.start + c.duration;
  });
  if (!ok || !clipId) return null;
  useUI.getState().select([clipId, ...linkedPartners(project(), clipId).map((c) => c.id)]);
  engine.seek(end);
  return clipId;
}

/* ------------------------------------------------------------------ Spuren */

export function addTrack(kind: TrackKind) {
  commit('Spur hinzufügen', (d) => void ops.addTrack(d, kind));
}
export function removeTrack(trackId: string) {
  const p = project();
  const n = Object.values(p.clips).filter((c) => c.trackId === trackId).length;
  if (n > 0 && !window.confirm(`Die Spur enthält ${n} Clip(s). Spur samt Clips löschen?`)) return;
  commit('Spur löschen', (d) => ops.removeTrack(d, trackId));
}
/** Spur an die Position `targetIndex` verschieben (ein Undo-Schritt). */
export function moveTrack(trackId: string, targetIndex: number) {
  const p = project();
  const from = p.tracks.findIndex((t) => t.id === trackId);
  const to = Math.max(0, Math.min(p.tracks.length - 1, targetIndex));
  if (from < 0 || from === to) return;
  commit('Spur verschieben', (d) => void ops.moveTrack(d, trackId, to));
}

/** Tempo eines Clips setzen; `coalesce` fasst Slider-Bewegungen zu einem Undo-Schritt zusammen. */
export function setClipSpeed(id: string, speed: number, coalesce?: string) {
  commit('Tempo ändern', (d) => {
    ops.setClipSpeed(d, id, speed);
    if (d.clips[id]?.link && useUI.getState().linkSel) for (const o of linkedPartners(d, id)) ops.setClipSpeed(d, o.id, speed);
  }, coalesce);
}
export function setClipReverse(id: string, reverse: boolean) {
  commit(reverse ? 'Rückwärts' : 'Vorwärts', (d) => {
    ops.setClipReverse(d, id, reverse);
    if (d.clips[id]?.link && useUI.getState().linkSel) for (const o of linkedPartners(d, id)) ops.setClipReverse(d, o.id, reverse);
  });
}

export function updateTrack(trackId: string, patch: Partial<Project['tracks'][number]>, coalesce?: string) {
  commit('Spur ändern', (d) => {
    const t = d.tracks.find((x) => x.id === trackId);
    if (t) Object.assign(t, patch);
  }, coalesce);
}

/* ------------------------------------------------------------------- Mixer */

export const setTrackPan = (id: string, pan: number, coalesce = true) => commit('Pan', (d) => ops.setTrackPan(d, id, pan), coalesce ? `pan:${id}` : undefined);
export const setTrackEq = (id: string, patch: Partial<TrackEq>, coalesce = true) =>
  commit('EQ', (d) => ops.setTrackEq(d, id, patch), coalesce ? `eq:${id}:${Object.keys(patch).join('')}` : undefined);
export const setTrackGain = (id: string, gain: number, coalesce = true) => commit('Spur-Pegel', (d) => ops.setTrackGain(d, id, gain), coalesce ? `tg:${id}` : undefined);
export const setMasterGain = (gain: number, coalesce = true) => commit('Master-Pegel', (d) => ops.setMasterGain(d, gain), coalesce ? 'master' : undefined);
export const toggleTrackSolo = (id: string) =>
  commit('Solo', (d) => {
    const t = d.tracks.find((x) => x.id === id);
    if (t) ops.setTrackSolo(d, id, !t.solo);
  });
export const toggleTrackMute = (id: string) =>
  commit('Stumm', (d) => {
    const t = d.tracks.find((x) => x.id === id);
    if (t) t.muted = !t.muted;
  });
export const resetTrackMix = (id: string) => commit('Kanalzug zurücksetzen', (d) => ops.resetTrackMix(d, id));
export const clearSolo = () => commit('Solo aufheben', (d) => ops.clearSolo(d));

/* ------------------------------------------------------------------ Schnitt */

export function splitAtFrame(frame: number, ids?: string[]) {
  const p = project();
  const targets = ids ?? Object.values(p.clips).filter((c) => c.start < frame && frame < ops.clipEnd(c)).map((c) => c.id);
  const created: string[] = [];
  commit('Clip teilen', (d) => {
    const pairs: Array<[string, string]> = [];
    for (const id of targets) {
      const r = ops.splitClip(d, id, frame);
      if (r) {
        created.push(r);
        pairs.push([id, r]);
      }
    }
    relinkCopies(d, pairs); // rechte Hälften bilden eine neue Verknüpfung
  });
  return created.length;
}

/** S: bei Auswahl nur die gewählten Clips unter dem Playhead, sonst alle Clips unter dem Playhead (entsperrte Spuren). */
export function splitAtPlayhead() {
  const f = playhead();
  const sel = useUI.getState().selection;
  const p = project();
  const underHead = (id: string) => {
    const c = p.clips[id];
    return !!c && c.start < f && f < ops.clipEnd(c);
  };
  const ids = sel.some(underHead) ? sel.filter(underHead) : undefined;
  if (splitAtFrame(f, ids) === 0) toast('Am Playhead gibt es keinen teilbaren Clip');
}

export function deleteSelection(ripple = false) {
  const sel = useUI.getState().selection;
  if (!sel.length) return;
  if (ripple) commit('Ripple-Löschen', (d) => void ops.rippleDelete(d, sel));
  else commit('Löschen', (d) => void ops.deleteClips(d, sel, false));
}

/* -------------------------------------------------------------- Übergänge */

/** Übergang am Anfang/Ende eines Clips setzen oder (t = null) entfernen. `coalesce` fasst Slider-Änderungen zusammen. */
export function setClipTransition(id: string, side: 'in' | 'out', t: Transition | null, coalesce?: string) {
  let ok = true;
  commit(t ? 'Übergang' : 'Übergang entfernen', (d) => void (ok = ops.setTransition(d, id, side, t)), coalesce);
  if (!ok) toast(t?.kind === 'dissolve' ? 'Cross-Dissolve braucht einen direkt angrenzenden Clip auf derselben Spur' : 'Übergang nicht möglich (Spur gesperrt?)', 'error');
  return ok;
}

/**
 * T: Standard-Cross-Dissolve (0,5 s) an den Schnitten der Auswahl – oder, ohne Auswahl, an allen Schnitten
 * genau am Playhead. Clips ohne Nachbar erhalten stattdessen einen Fade am Rand.
 */
export function addDefaultTransition() {
  const p = project();
  const frame = playhead();
  const sel = useUI.getState().selection.filter((id) => p.clips[id]);
  const dur = defaultTransitionFrames(p.fps);
  let n = 0;
  commit('Übergang', (d) => {
    const targets = sel.length ? sel : Object.values(d.clips).filter((c) => c.start === frame).map((c) => c.id);
    for (const id of targets) {
      const c = d.clips[id];
      const { prev, next } = neighbors(d, c);
      const isAudio = c.kind === 'audio';
      const kind: Transition['kind'] = 'dissolve';
      if (prev && !c.transitionIn) n += ops.setTransition(d, id, 'in', { kind, duration: dur }) ? 1 : 0;
      else if (next && !c.transitionOut) n += ops.setTransition(d, id, 'out', { kind, duration: dur }) ? 1 : 0;
      else if (!prev && !c.transitionIn && !isAudio) n += ops.setTransition(d, id, 'in', { kind: 'fade', duration: Math.min(dur, c.duration) }) ? 1 : 0;
    }
  });
  if (!n) toast('Kein Schnitt am Playhead – Clip auswählen oder Playhead auf einen Schnitt setzen');
}

export function duplicateSelection() {
  const sel = useUI.getState().selection;
  let created: string[] = [];
  commit('Duplizieren', (d) => {
    created = ops.duplicateClips(d, sel);
    relinkCopies(d, sel.filter((id) => d.clips[id]).map((id, i) => [id, created[i]] as const));
  });
  if (created.length) useUI.getState().select(created);
}

export function moveClips(moves: ops.Move[]) {
  commit('Clips verschieben', (d) => void ops.moveClips(d, moves));
}
export function trimClip(id: string, want: { start?: number; end?: number }) {
  commit('Clip trimmen', (d) => {
    const c = d.clips[id];
    if (!c) return;
    const s0 = c.start;
    const e0 = ops.clipEnd(c);
    ops.trimClip(d, id, want);
    const c2 = d.clips[id];
    if (!c2 || !c2.link || !useUI.getState().linkSel) return;
    const ds = c2.start - s0;
    const de = ops.clipEnd(c2) - e0;
    for (const o of linkedPartners(d, id)) {
      const w: { start?: number; end?: number } = {};
      if (ds !== 0) w.start = o.start + ds;
      if (de !== 0) w.end = ops.clipEnd(o) + de;
      if (w.start !== undefined || w.end !== undefined) ops.trimClip(d, o.id, w);
    }
  });
}

export function crossfadeSelected() {
  const id = useUI.getState().selection[0];
  if (!id) return;
  let ok = false;
  commit('Crossfade', (d) => void (ok = ops.applyCrossfade(d, id)));
  if (!ok) toast('Kein überlappender Clip auf einer anderen Spur gefunden', 'error');
}

/* -------------------------------------------------------- Clip-Eigenschaften */

export function updateClip(id: string, recipe: (c: Clip) => void, coalesce?: string) {
  commit('Clip ändern', (d) => {
    const c = d.clips[id];
    if (c) recipe(c);
  }, coalesce ?? `clip:${id}`);
}

const localFrame = (c: Clip) => Math.max(0, Math.min(c.duration, playhead() - c.start));

/** Transform-Eigenschaft setzen; hat sie Keyframes, wird am Playhead ein Keyframe gesetzt (Auto-Key). */
export function setTransform(id: string, patch: Partial<Transform>, coalesce?: string) {
  const c0 = project().clips[id];
  if (!c0) return;
  const local = localFrame(c0);
  commit('Transformation', (d) => {
    const c = d.clips[id];
    for (const [k, v] of Object.entries(patch) as [AnimProp, number][]) {
      if (c.keyframes[k]?.length) setKeyframe(c.keyframes, k, local, v);
      else c.transform[k] = v;
    }
  }, coalesce ?? `tf:${id}:${Object.keys(patch).join(',')}`);
}

export function toggleKeyframe(id: string, prop: AnimProp) {
  const c0 = project().clips[id];
  if (!c0) return;
  const local = localFrame(c0);
  const current = resolveTransform(c0, local)[prop];
  commit('Keyframe', (d) => {
    const c = d.clips[id];
    if (hasKeyframeAt(c.keyframes, prop, local)) {
      removeKeyframe(c.keyframes, prop, local);
      if (!c.keyframes[prop]) c.transform[prop] = current; // letzten Wert als statischen Wert übernehmen
    } else setKeyframe(c.keyframes, prop, local, current);
  });
}

/** Kurve des Keyframes bei `t` setzen (Preset oder Bézier); `coalesce` fasst das Ziehen der Kontrollpunkte zusammen. */
export function setKeyframeCurve(id: string, prop: AnimProp, t: number, spec: { interpolation: Interpolation; bezier?: BezierPoints }, coalesce?: string) {
  commit('Keyframe-Kurve', (d) => {
    const k = d.clips[id]?.keyframes[prop]?.find((x) => x.t === t);
    if (!k) return;
    k.interpolation = spec.interpolation;
    k.ease = spec.interpolation === 'hold' ? 'hold' : 'linear'; // ältere Leser sehen linear/hold
    if (spec.interpolation === 'bezier') k.bezier = clampBezier(spec.bezier);
    else delete k.bezier;
  }, coalesce);
}

/** Playhead auf den vorigen/nächsten Keyframe dieser Eigenschaft setzen. */
export function seekKeyframe(id: string, prop: AnimProp, dir: -1 | 1) {
  const c = project().clips[id];
  const arr = c?.keyframes[prop];
  if (!c || !arr?.length) return;
  const local = localFrame(c);
  const target = dir < 0 ? [...arr].reverse().find((k) => k.t < local) : arr.find((k) => k.t > local);
  if (target) engine.seek(c.start + target.t);
}

export function clearKeyframes(id: string, prop: AnimProp) {
  const c0 = project().clips[id];
  if (!c0) return;
  const current = resolveTransform(c0, localFrame(c0))[prop];
  commit('Keyframes löschen', (d) => {
    delete d.clips[id].keyframes[prop];
    d.clips[id].transform[prop] = current;
  });
}

/* ------------------------------------------------------------------ Projekt */

export function setProjectSettings(patch: Partial<Pick<Project, 'name' | 'width' | 'height' | 'fps'>>) {
  commit('Projekteinstellungen', (d) => void Object.assign(d, patch), 'settings');
}

export function newProject() {
  if (useProject.getState().dirty && !window.confirm('Ungespeicherte Änderungen verwerfen und neues Projekt anlegen?')) return;
  engine.pause();
  mediaPool.disposeAll();
  clearRuntime();
  useProject.getState().replace(createProject());
  useTransport.getState().setFrame(0);
  useUI.getState().set({ selection: [], relinkDismissed: false, pendingHandleAccess: 0 });
}

export function saveProjectFile() {
  const p = project();
  const blob = new Blob([serializeProject(p)], { type: 'application/json' });
  downloadBlob(blob, `${(p.name || 'projekt').replace(/[^\p{L}\p{N} ._-]/gu, '') || 'projekt'}.nle.json`);
  useProject.getState().markSaved();
  toast('Projekt gespeichert');
}

export async function openProjectFile(file: File) {
  try {
    const p = parseProject(await file.text());
    engine.pause();
    mediaPool.disposeAll();
    useProject.getState().replace(p);
    useTransport.getState().setFrame(0);
    useUI.getState().set({ selection: [], relinkDismissed: false });
    const missing = Object.values(p.assets).filter((a) => !isOnline(a.id)).length;
    toast(missing ? `Projekt geladen – ${missing} Medium/Medien müssen neu verknüpft werden` : 'Projekt geladen');
    if (missing) void autoRelink(true); // Öffnen war eine Nutzeraktion: Berechtigung darf angefragt werden
  } catch (e) {
    toast((e as Error).message, 'error');
  }
}

export function downloadBlob(blob: Blob, filename: string) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

export type { LowerThirdTemplateId };

/* --------------------------------------------------------- Drag&Drop-Helfer */

export function payloadDuration(payload: DragPayload): number {
  const p = project();
  if (payload.type !== 'asset') return Math.round(4 * p.fps);
  const a = p.assets[payload.assetId];
  if (!a) return p.fps;
  return a.kind === 'image' ? Math.round(5 * p.fps) : Math.max(1, Math.round((a.duration ?? 1) * p.fps));
}

export function payloadFits(payload: DragPayload, trackKind: TrackKind): boolean {
  if (payload.type === 'text' || payload.type === 'lowerThird' || payload.type === 'adjustment') return ops.canPlace(trackKind, payload.type);
  const a = project().assets[payload.assetId];
  return !!a && ops.canPlace(trackKind, clipKindFor(a.kind, trackKind));
}


/* -------------------------------------------------------- Farbe & Effekte */

import { compactFx, normalizeBlend } from '../model/color';
import { lutToAsset, parseCube } from '../model/cube';
import type { BlendMode, ClipFx } from '../model/types';

export function setBlendMode(id: string, mode: BlendMode) {
  commit('Mischmodus ändern', (d) => {
    const c = d.clips[id];
    if (!c) return;
    const m = normalizeBlend(mode);
    if (m === 'normal') delete c.blend;
    else c.blend = m;
  });
}

/** Effektwerte ändern; `coalesce` fasst Slider-Bewegungen zu einem Undo-Schritt zusammen. */
export function setClipFx(id: string, patch: Partial<ClipFx>, coalesce?: string) {
  commit('Farbe & Effekte', (d) => {
    const c = d.clips[id];
    if (!c) return;
    const merged = { ...(c.fx ?? {}), ...patch } as ClipFx;
    const next = compactFx(merged);
    if (next) c.fx = next;
    else delete c.fx;
  }, coalesce);
}

export function resetClipFx(id: string) {
  commit('Farbe & Effekte zurücksetzen', (d) => {
    const c = d.clips[id];
    if (c) delete c.fx;
  });
}

/** .cube-Text importieren und dem Projekt hinzufügen; wirft bei ungültigen Dateien (Meldung für den Nutzer). */
export function importLut(fileName: string, text: string): string {
  const lut = parseCube(text);
  const name = (lut.title || fileName.replace(/\.cube$/i, '')).trim() || 'LUT';
  const id = 'lut_' + Math.random().toString(36).slice(2, 9);
  const asset = lutToAsset(id, name, lut);
  commit('LUT importieren', (d) => {
    d.luts ??= {};
    d.luts[id] = asset;
  });
  return id;
}

export function removeLut(id: string) {
  commit('LUT entfernen', (d) => {
    if (d.luts) {
      delete d.luts[id];
      if (!Object.keys(d.luts).length) delete d.luts;
    }
    for (const c of Object.values(d.clips)) {
      if (c.fx?.lutId === id) {
        const next = compactFx({ ...c.fx, lutId: undefined });
        if (next) c.fx = next;
        else delete c.fx;
      }
    }
  });
}

/* -------------------------------------------------------- Untertitel */

import { exportSrt, exportVtt, normalizeCaptionStyle, parseCaptions, type CaptionStyle } from '../model/captions';

/** Untertitel-Datei (.srt/.vtt) importieren: neue Spur (oder gewählte Untertitel-Spur), ein Undo-Schritt. */
export function importCaptionsText(fileName: string, text: string, trackId?: string): number {
  const cues = parseCaptions(text, project().fps, fileName);
  if (!cues.length) {
    toast('Keine Untertitel in der Datei gefunden', 'error');
    return 0;
  }
  commit('Untertitel importieren', (d) => void ops.importCaptionCues(d, cues, trackId));
  toast(`${cues.length} Untertitel importiert`);
  return cues.length;
}

export function exportCaptionsFile(format: 'srt' | 'vtt') {
  const p = project();
  const cues = ops.captionCuesOf(p);
  if (!cues.length) {
    toast('Keine Untertitel zum Exportieren', 'error');
    return;
  }
  const body = format === 'srt' ? exportSrt(cues, p.fps) : exportVtt(cues, p.fps);
  const base = (p.name || 'Untertitel').replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'Untertitel';
  downloadBlob(new Blob([body], { type: format === 'srt' ? 'application/x-subrip' : 'text/vtt' }), `${base}.${format}`);
}

/** Neuer Untertitel am Playhead (Spur: Untertitel-Spur des gewählten Clips, sonst erste/neue). */
export function addCaptionAtPlayhead(trackId?: string) {
  commit('Untertitel anlegen', (d) => {
    let tid = trackId ?? d.tracks.find((t) => t.kind === 'caption')?.id;
    if (!tid) tid = ops.addTrack(d, 'caption');
    const clip = ops.insertClip(d, ops.createCaptionClip(tid, d.fps), playhead());
    useUI.getState().set({ selection: [clip.id] });
  });
}

export function setCaptionText(id: string, patch: { text?: string; speaker?: string }, coalesce?: string) {
  commit('Untertitel bearbeiten', (d) => {
    const c = d.clips[id];
    if (c?.kind !== 'caption') return;
    if (patch.text !== undefined) c.caption.text = patch.text;
    if (patch.speaker !== undefined) {
      if (patch.speaker) c.caption.speaker = patch.speaker;
      else delete c.caption.speaker;
    }
  }, coalesce ?? `cap:${id}`);
}

/** Beginn und/oder Ende (exklusiv) eines Untertitels setzen; Nachbarn begrenzen. */
export function setCaptionTime(id: string, want: { start?: number; end?: number }) {
  commit('Untertitel-Zeit', (d) => void ops.trimClip(d, id, want), `captime:${id}`);
}

export function setCaptionStyle(trackId: string, patch: Partial<CaptionStyle>, coalesce?: string) {
  commit('Untertitel-Stil', (d) => {
    const t = d.tracks.find((x) => x.id === trackId);
    if (t?.kind === 'caption') t.caption = normalizeCaptionStyle({ ...(t.caption ?? {}), ...patch });
  }, coalesce ?? `capstyle:${trackId}`);
}


/* -------------------------------------------------------- Gruppen */

import * as groupOps from '../model/groups';
import type { TrackGroup } from '../model/types';

export function groupTracksAction(trackIds: string[], name?: string) {
  commit('Spuren gruppieren', (d) => void groupOps.groupTracks(d, trackIds, name ?? `Gruppe ${Object.keys(d.groups ?? {}).length + 1}`));
}
export function ungroupAction(groupId: string) {
  commit('Gruppe auflösen', (d) => void groupOps.ungroup(d, groupId));
}
export function setGroupAction(groupId: string, patch: Partial<Omit<TrackGroup, 'id'>>, coalesce?: string) {
  commit('Gruppe ändern', (d) => void groupOps.setGroup(d, groupId, patch), coalesce ?? `grp:${groupId}`);
}
export function assignTrackGroupAction(trackId: string, groupId: string | null) {
  commit('Spur der Gruppe zuweisen', (d) => void groupOps.assignTrackGroup(d, trackId, groupId));
}


/* ------------------------------------------------ Roll / Slip / Slide / Drei-Punkt */

import * as trimEdits from '../model/trimEdits';

/** Rolling Edit am Schnitt zwischen zwei anliegenden Clips; gibt die angewendete Verschiebung zurück. */
export function rollEditAction(leftId: string, rightId: string, delta: number): number {
  let applied = 0;
  commit('Roll-Schnitt', (d) => void (applied = trimEdits.rollEdit(d, leftId, rightId, delta)));
  return applied;
}
export function slipAction(id: string, delta: number): number {
  let applied = 0;
  commit('Slip', (d) => void (applied = trimEdits.slipClip(d, id, delta)));
  return applied;
}
export function slideAction(id: string, delta: number): number {
  let applied = 0;
  commit('Slide', (d) => void (applied = trimEdits.slideClip(d, id, delta)));
  return applied;
}

/**
 * Tastatur-Variante: wirkt auf den ersten gewählten Clip. roll = Schnitt an seinem Ende (mit dem Nachfolger),
 * slip/slide wie beim Ziehen. Gibt die angewendete Verschiebung zurück (0 = nichts passiert, mit Hinweis).
 */
export function nudgeSelected(kind: 'roll' | 'slip' | 'slide', delta: number): number {
  const id = useUI.getState().selection[0];
  const p = project();
  const c = id ? p.clips[id] : undefined;
  if (!c) {
    toast('Zuerst einen Clip auswählen');
    return 0;
  }
  let applied = 0;
  if (kind === 'roll') {
    const next = trimEdits.adjacent(p, c).next;
    if (!next) {
      toast('Kein anliegender Nachfolger für den Roll-Schnitt');
      return 0;
    }
    applied = rollEditAction(c.id, next.id, delta);
  } else applied = kind === 'slip' ? slipAction(c.id, delta) : slideAction(c.id, delta);
  if (applied === 0) toast('Keine Verschiebung möglich (Nachbarn, Quellmaterial oder gesperrte Spur)');
  return applied;
}

/**
 * Drei-Punkt-Schnitt mit dem Quellmonitor. `anchor`: 'in' = Playhead ist Timeline-In (Standard, wie «überschreiben»),
 * 'out' = Playhead ist Timeline-Out (rückwärts berechnet), 'selection' = die Auswahl bestimmt In und Out
 * (ersetzt sie; es muss genau ein Quellpunkt gesetzt sein).
 */
export function threePointFromSource(anchor: 'in' | 'out' | 'selection', placement: ops.RangePlacement = 'overwrite'): string | null {
  const sv = useSourceViewer.getState();
  const p = project();
  const asset = sv.activeAssetId ? p.assets[sv.activeAssetId] : undefined;
  if (!asset || asset.kind === 'image') return null;
  if (!isOnline(asset.id)) {
    toast('Datei fehlt – Medium zuerst neu verknüpfen', 'error');
    return null;
  }
  const mode = asset.kind === 'video' ? sv.mode : 'both';
  const kind: TrackKind = asset.kind === 'audio' || (asset.kind === 'video' && mode === 'audio') ? 'audio' : 'video';
  let args: trimEdits.ThreePointArgs;
  const head = playhead();
  if (anchor === 'selection') {
    const sel = useUI.getState().selection.map((id) => p.clips[id]).filter(Boolean);
    const target = sel[0];
    if (!target || (sv.inFrame === null) === (sv.outFrame === null)) {
      toast('Auswahl-Schnitt: einen Clip wählen und im Quellmonitor genau einen Punkt (In oder Out) setzen', 'error');
      return null;
    }
    args = { assetId: asset.id, trackId: target.trackId, sourceIn: sv.inFrame, sourceOut: sv.outFrame, timelineIn: target.start, timelineOut: ops.clipEnd(target), mode, placement: 'overwrite' };
  } else {
    const track = p.tracks.find((t) => !t.locked && t.kind === kind);
    if (!track) return null;
    args = { assetId: asset.id, trackId: track.id, sourceIn: sv.inFrame, sourceOut: sv.outFrame, mode, placement };
    if (anchor === 'in') args.timelineIn = head;
    else args.timelineOut = head;
  }
  if (trimEdits.resolveThreePoint(args) === null) {
    toast('Drei-Punkt-Schnitt: Quell-In/-Out und einen Timeline-Punkt setzen', 'error');
    return null;
  }
  let clipId: string | null = null;
  const ok = guarded('Drei-Punkt-Schnitt', (d) => {
    const c = trimEdits.threePointEdit(d, args);
    if (!c) throw new Error('Ausschnitt konnte nicht gesetzt werden (Spur gesperrt oder unpassend)');
    clipId = c.id;
  });
  if (!ok || !clipId) return null;
  useUI.getState().select([clipId]);
  return clipId;
}

/* ------------------------------------------------------------ Austauschformate */

import { exportEdlForTrack, exportOtio } from '../model/interchange';

/** EDL (CMX3600) einer Spur herunterladen. startHour 1 = Record-Timecode ab 01:00:00:00. */
export function exportEdlFile(trackId: string, startHour = 1): boolean {
  const f = exportEdlForTrack(project(), trackId, { startHour });
  if (!f || f.events === 0) {
    toast('Diese Spur enthält keine exportierbaren Clips', 'error');
    return false;
  }
  downloadBlob(new Blob([f.text], { type: 'text/plain' }), f.filename);
  toast(`${f.filename}: ${f.events} Ereignisse${f.skipped ? `, ${f.skipped} Clip(s) nicht übertragbar` : ''}`);
  return true;
}

/** OpenTimelineIO (.otio) des ganzen Projekts herunterladen. */
export function exportOtioFile(): boolean {
  const o = exportOtio(project());
  if (o.clips === 0) {
    toast('Keine exportierbaren Clips im Projekt', 'error');
    return false;
  }
  downloadBlob(new Blob([o.text], { type: 'application/json' }), o.filename);
  toast(`${o.filename}: ${o.tracks} Spuren, ${o.clips} Clips${o.skipped ? `, ${o.skipped} nicht übertragbar (Titel, Untertitel …)` : ''}`);
  return true;
}

/* ---------------------------------------------------------- Verknüpfung */

/** Verknüpfung der gewählten Clips lösen (ein Undo-Schritt). Danach bleiben sie einzeln auswählbar. */
export function unlinkSelection(): number {
  const sel = useUI.getState().selection;
  let n = 0;
  commit('Verknüpfung lösen', (d) => {
    for (const id of sel) if (d.clips[id]?.link) {
      delete d.clips[id].link;
      n++;
    }
  });
  return n;
}
/** Die gewählten Clips (mindestens zwei) verknüpfen. */
export function linkSelection(): boolean {
  const sel = useUI.getState().selection;
  if (sel.length < 2) return false;
  const link = newId('link');
  commit('Verknüpfen', (d) => {
    for (const id of sel) if (d.clips[id]) d.clips[id].link = link;
  });
  return true;
}
