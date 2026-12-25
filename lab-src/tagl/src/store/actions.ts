/**
 * Anwendungslogik zwischen UI und Modell: übersetzt Benutzerabsichten in commit()-Aufrufe.
 * Hier liegt kein UI-Code und keine Zeichenlogik.
 */
import { TRANSITION_NAMES, isOverlap } from '../model/transitions';
import type { Asset, AnimProp, BusFx, BusId, Clip, KeyProp, Keyframe, LowerThirdTemplateId, Project, Track, TrackCompressor, TrackEq, TrackKind, Transform, Transition } from '../model/types';
import * as ops from '../model/ops';
import { allClips, sequencesOf, titleOf } from '../model/tabs';
import { busOf, isAutomated, trackGainAt } from '../model/audioMix';
import { clearGainKeys, removeGainKey, setGainKey, writeRide, type RidePoint } from '../model/automation';
import { newId } from '../model/ids';
import { isSound } from '../model/clipKinds';
import { audioTrackBelow, detachEmbeddedAudio, hasEmbeddedAudio, linkedPartners } from '../model/links';
import { buildNested } from '../model/nesting';
import { addVideoWithAudio, linkedEdges, splitAt } from '../model/sequence';
import { clampBezier, specFromPreset, type EasePreset } from '../model/keyframes';
import type { BezierPoints, Interpolation } from '../model/types';
import { hasKeyframeAt, removeKeyframe, setKeyframe } from '../model/keyframes';
import { resolveGain, resolveTransform } from '../engine/evaluate';
import { clampGain } from '../model/level';
import { engine } from '../engine/playback';
import { mediaPool } from '../engine/audio';
import { clearRuntime, ensurePeaks, importFile, probeAudio, relinkAssets } from '../engine/mediaRegistry';
import { idbHandleStore, pickMediaFiles, restoreFromHandles, supportsFileSystemAccess, type FileHandleLike, type HandleStore, type PickedFile } from '../engine/fileHandles';
import { createProject, settingsForFirstVideo } from '../model/defaults';
import { parseProject, serializeProject } from '../model/serialize';
import { useProject } from './projectStore';
import { useTransport } from './transportStore';
import { useUI, type TrimType } from './uiStore';
import type { DragPayload } from './dnd';
import { nestRefusal, payloadFrames } from './editing';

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
  const used = allClips(p).filter((c) => ops.usesAsset(c, assetId)).length;
  if (used > 0 && !window.confirm(`Dieses Medium wird von ${used} Clip(s) verwendet${sequencesOf(p).length > 1 ? ' (alle Sequenzen)' : ''}. Medium und Clips entfernen?`)) return;
  commit('Medium entfernen', (d) => void ops.removeAsset(d, assetId));
  if (!p.assets[assetId]?.kept) void idbHandleStore.delete(assetId);   // Ton ohne Datei bleibt vorerst: Strg+Z muss ihn zurückholen können (räumt `dropOldFiles` weg)
}

/**
 * Ältere Projekte: Ton, der noch in Video-Clips steckt, als verknüpfte Clips auf eigene Tonspuren legen (rückgängig machbar).
 */
async function separateOldAudio(assetIds: readonly string[]): Promise<void> {
  const old = Object.values(project().clips).filter((c) => c.kind === 'video' && hasEmbeddedAudio(c) && assetIds.includes(c.assetId));
  if (!old.length) return;
  const sound = new Map<string, boolean | undefined>();
  for (const c of old) if ('assetId' in c && !sound.has(c.assetId)) sound.set(c.assetId, project().assets[c.assetId]?.audio ?? (await probeAudio(c.assetId)));
  let n = 0;
  commit('Ton auf eigene Spuren legen', (d) => {
    for (const [id, a] of sound) if (a !== undefined && d.assets[id]) d.assets[id].audio = a;
    n = detachEmbeddedAudio(d, old.map((c) => c.id));
    // Videos ohne Tonspur sind reine Bild-Clips
    for (const c of old) if ('assetId' in c && sound.get(c.assetId) === false && d.clips[c.id]) d.clips[c.id].gain = 0;
  });
  if (n) toast(`Älteres Projekt: Der Ton von ${n} Video-Clip${n === 1 ? '' : 's'} liegt jetzt auf eigenen Spuren (Strg+Z macht es rückgängig)`);
}

/**
 * Automatisches Relink über gespeicherte File-Handles. `interactive`: Berechtigung ggf. per Dialog anfordern
 * (nur nach Nutzeraktion). Gibt die Zahl der wiederverknüpften Medien zurück; der Rest bleibt für den Relink-Dialog.
 */
export async function autoRelink(interactive = false, store: HandleStore = idbHandleStore): Promise<number> {
  if (typeof indexedDB === 'undefined') return 0;
  const missing = Object.values(project().assets).filter((a) => !isOnlineAsset(a.id));
  if (!missing.length) return 0;
  const r = await restoreFromHandles(missing, store, { requestPermission: interactive });
  let n = 0;
  if (r.files.length) {
    // Das Projekt kann inzwischen gewechselt haben – nur noch fehlende Assets verknüpfen
    const still = Object.values(project().assets).filter((a) => !isOnlineAsset(a.id));
    const back = await relinkAssets(still, r.files);
    n = back.length;
    mediaPool.refreshAssets();
    void separateOldAudio(back);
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
  void separateOldAudio(restored);
  toast(restored.length ? `${restored.length} Medium/Medien verknüpft` : 'Keine passenden Dateien gefunden', restored.length ? 'info' : 'error');
}

import { isOnline } from '../engine/mediaRegistry';
export const isOnlineAsset = isOnline;

/* ------------------------------------------------------------- Platzieren */

/** Inhalt an der nächsten freien Stelle der Spur einfügen (nichts wird überschrieben). */
function placeFree(payload: DragPayload, trackId: string, start: number): string | null {
  let id: string | null = null;
  guarded('Clip einfügen', (d) => {
    const track = d.tracks.find((t) => t.id === trackId);
    if (!track) return;
    if (payload.type === 'asset' || payload.type === 'range') {
      const range = payload.type === 'range' ? payload : null;
      const audioOnly = track.kind === 'audio';
      const c = addVideoWithAudio(d, { assetId: payload.assetId, sourceInFrame: range?.in ?? null, sourceOutFrame: range?.out ?? null, trackId, timelineStartFrame: start, mode: audioOnly ? 'audio' : range?.mode ?? 'both', placement: 'free' });
      if (!c) throw new Error('Clip konnte nicht eingefügt werden (Spur gesperrt oder unpassend)');
      id = c.id;
      return;
    }
    if (payload.type === 'sequence') {
      const [picture, sound] = buildNested(d, payload.sequenceId, start, trackId, trackId);
      ops.insertClip(d, picture, start);
      sound.trackId = audioTrackBelow(d, trackId, picture.start, picture.duration, true);
      ops.insertClip(d, sound, picture.start);
      id = picture.id;
      return;
    }
    const clip = payload.type === 'text' ? ops.createTextClip(trackId, d.fps) : payload.type === 'adjustment' ? ops.createAdjustmentClip(trackId, d.fps) : ops.createLowerThirdClip(payload.template, trackId, d.fps, payload.style);
    id = ops.insertClip(d, clip, start).id;
  });
  if (id) useUI.getState().select([id, ...linkedPartners(project(), id).map((c) => c.id)]);
  return id;
}

function targetTrackKind(payload: DragPayload, p: Project): TrackKind {
  if (payload.type === 'sequence') return 'video';
  if (payload.type !== 'asset' && payload.type !== 'range') return 'graphic';
  const a = p.assets[payload.assetId];
  return a?.kind === 'video' ? 'video' : a?.kind === 'audio' ? 'audio' : 'graphic';
}

/** Fügt Inhalt am Playhead auf der ersten passenden, nicht gesperrten Spur ein (legt bei Bedarf eine Spur an). */
export function appendAtPlayhead(payload: DragPayload): string | null {
  const p = project();
  const refused = payload.type === 'sequence' && nestRefusal(p, payload.sequenceId);
  if (refused) {
    toast(refused, 'error');
    return null;
  }
  const kind = targetTrackKind(payload, p);
  const dur = payloadFrames(p, payload);
  const head = playhead();
  // erste entsperrte Spur dieses Typs, auf der am Playhead Platz ist – sonst neue Spur anlegen
  let track = p.tracks.find((t) => t.kind === kind && !t.locked && ops.isFree(p, t.id, head, dur));
  if (!track) {
    let newId = '';
    commit('Spur hinzufügen', (d) => void (newId = ops.addTrack(d, kind)));
    track = project().tracks.find((t) => t.id === newId);
  }
  return track ? placeFree(payload, track.id, playhead()) : null;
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
    if (useUI.getState().linkSel) for (const o of linkedPartners(d, id)) ops.setClipSpeed(d, o.id, speed);
  }, coalesce);
}
export function setClipReverse(id: string, reverse: boolean) {
  commit(reverse ? 'Rückwärts' : 'Vorwärts', (d) => {
    ops.setClipReverse(d, id, reverse);
    if (useUI.getState().linkSel) for (const o of linkedPartners(d, id)) ops.setClipReverse(d, o.id, reverse);
  });
}

/** Tonhöhe bei anderem Tempo halten; gilt auch für den verknüpften Ton oder das Bild dazu */
export function setHoldPitch(ids: readonly string[], hold: boolean) {
  commit(hold ? 'Tonhöhe halten' : 'Tonhöhe folgt dem Tempo', (d) => {
    for (const id of ids) {
      ops.setHoldPitch(d, id, hold);
      if (useUI.getState().linkSel) for (const o of linkedPartners(d, id)) ops.setHoldPitch(d, o.id, hold);
    }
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
export const setTrackCompressor = (id: string, patch: Partial<TrackCompressor>, coalesce = true) =>
  commit('Kompressor', (d) => ops.setTrackCompressor(d, id, patch), coalesce ? `comp:${id}:${Object.keys(patch).join('')}` : undefined);
/** `gain` linear, 0 = aus */
export const setTrackSend = (id: string, bus: BusId, gain: number, coalesce = true) =>
  commit(`Send ${bus}`, (d) => ops.setTrackSend(d, id, bus, gain), coalesce ? `send:${id}:${bus}` : undefined);
export const setBusGain = (id: BusId, gain: number, coalesce = true) => commit(`Pegel Bus ${id}`, (d) => ops.setBus(d, id, { gain }), coalesce ? `bus:${id}` : undefined);
export const toggleBusMute = (id: BusId) => commit(`Stumm Bus ${id}`, (d) => ops.setBus(d, id, { muted: !busOf(d, id).muted }));
export const setBusFx = (id: BusId, patch: Partial<BusFx>, coalesce = true) =>
  commit(`Effekte Bus ${id}`, (d) => ops.setBusFx(d, id, patch), coalesce ? `busfx:${id}:${Object.keys(patch).join('')}` : undefined);
/** Pegel, Mute und Effekte */
export const resetBus = (id: BusId) => commit(`Bus ${id} zurücksetzen`, (d) => ops.setBus(d, id, { gain: 1, muted: false, fx: undefined }));
/** Spur-Pegel ändern; trägt die Spur eine Automation, entsteht dafür ein Keyframe am Playhead */
export function setTrackGain(id: string, gain: number, coalesce = true) {
  const t0 = project().tracks.find((t) => t.id === id);
  const auto = !!t0 && isAutomated(t0);
  if (auto && t0.locked) return toast('Spur ist gesperrt', 'error');
  const f = playhead();
  commit('Spur-Pegel', (d) => {
    if (auto) setGainKey(d.tracks.find((t) => t.id === id)!, f, gain);
    else ops.setTrackGain(d, id, gain);
  }, coalesce ? `tg:${id}${auto ? `:${f}` : ''}` : undefined);
}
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

/* --------------------------------------------------- Pegelautomation einer Spur */

const onTrack = (label: string, id: string, recipe: (t: Track) => void, coalesce?: string) =>
  commit(label, (d) => {
    const t = d.tracks.find((x) => x.id === id);
    if (t && !t.locked) recipe(t);
  }, coalesce);

/** Keyframe am Frame setzen (Vorgabe: Playhead) oder entfernen; der erste beginnt die Automation */
export function toggleTrackKey(id: string, frame = playhead()) {
  onTrack('Spur-Pegel-Keyframe', id, (t) => (t.gainKeyframes?.some((k) => k.t === frame) ? removeGainKey(t, frame) : setGainKey(t, frame, trackGainAt(t, frame))));
}
/** Keyframe mit Wert (und Verlauf bis zum nächsten) setzen */
export const putTrackKey = (id: string, frame: number, gain: number, curve?: EasePreset) =>
  onTrack('Spur-Pegel-Keyframe', id, (t) => {
    setGainKey(t, frame, gain);
    const k = t.gainKeyframes!.find((x) => x.t === frame);
    if (k && curve) applyCurve(k, curve);
  });
const applyCurve = (k: Keyframe, spec: EasePreset) => {
  delete k.bezier;
  Object.assign(k, specFromPreset(spec));
};
export const deleteTrackKey = (id: string, frame: number) => onTrack('Spur-Pegel-Keyframe löschen', id, (t) => removeGainKey(t, frame));
/** Verlauf vom Keyframe zum nächsten */
export function setTrackKeyCurve(id: string, frame: number, spec: EasePreset) {
  onTrack('Keyframe-Kurve', id, (t) => {
    const k = t.gainKeyframes?.find((x) => x.t === frame);
    if (k) applyCurve(k, spec);
  });
}
/** Playhead auf den vorigen/nächsten Keyframe der Automation setzen */
export function seekTrackKey(id: string, dir: -1 | 1) {
  const list = project().tracks.find((t) => t.id === id)?.gainKeyframes ?? [];
  const f = playhead();
  const k = dir < 0 ? list.findLast((x) => x.t < f) : list.find((x) => x.t > f);
  if (k) engine.seek(k.t);
}
/** Automation löschen; der Pegel am Playhead bleibt als fester Spur-Pegel */
export function clearTrackAutomation(id: string) {
  const f = playhead();
  onTrack('Pegelautomation löschen', id, (t) => clearGainKeys(t, trackGainAt(t, f)));
}
/** Am Regler mitgeschriebenen Verlauf übernehmen (ein Undo-Schritt) */
export const writeTrackRide = (id: string, ride: readonly RidePoint[]) =>
  commit('Pegelautomation schreiben', (d) => {
    const t = d.tracks.find((x) => x.id === id);
    if (t) t.gainKeyframes = writeRide(t, ride, d.fps);
  });

/* ------------------------------------------------------------------ Schnitt */

/** Clips an einem Frame teilen (Verknüpfungen trennen sich mit); ohne `ids` alle Clips an der Stelle. */
export function splitAtFrame(frame: number, ids?: string[]) {
  let n = 0;
  commit('Clip teilen', (d) => {
    n = splitAt(d, ids ?? Object.values(d.clips).filter((c) => c.start < frame && frame < ops.clipEnd(c)).map((c) => c.id), frame).length;
  });
  return n;
}

/** Schnittpunkt per Befehl wählen (Automatisierung, Tests) */
export function selectEdge(id: string, side: 'l' | 'r', type: TrimType) {
  const { linkSel, selectEdges } = useUI.getState();
  selectEdges(linkedEdges(project(), { id, side }, linkSel), type, !linkSel);
}

/* -------------------------------------------------------------- Übergänge */

/** Übergang am Anfang/Ende eines Clips setzen oder (t = null) entfernen. `coalesce` fasst Slider-Änderungen zusammen. */
export function setClipTransition(id: string, side: 'in' | 'out', t: Transition | null, coalesce?: string) {
  let ok = true;
  commit(t ? 'Übergang' : 'Übergang entfernen', (d) => void (ok = ops.setTransition(d, id, side, t)), coalesce);
  if (!ok) toast(t && isOverlap(t.kind) ? `«${TRANSITION_NAMES[t.kind]}» braucht einen direkt angrenzenden Clip auf derselben Spur` : 'Übergang nicht möglich (Spur gesperrt?)', 'error');
  return ok;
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

/** Wirksamer Wert einer animierbaren Eigenschaft (Transform oder Pegel) */
const valueOf = (c: Clip, prop: KeyProp, local: number) => (prop === 'gain' ? resolveGain(c, local) : resolveTransform(c, local)[prop]);
const setStatic = (c: Clip, prop: KeyProp, v: number) => void (prop === 'gain' ? (c.gain = v) : (c.transform[prop] = v));

/** Clip-Pegel am Playhead setzen; mit Keyframes entsteht dort ein Keyframe (Auto-Key). */
export function setGainAtHead(id: string, gain: number, coalesce?: string) {
  const c0 = project().clips[id];
  if (!c0) return;
  const local = localFrame(c0);
  commit('Clip-Pegel', (d) => {
    const c = d.clips[id];
    if (c.keyframes.gain?.length) setKeyframe(c.keyframes, 'gain', local, clampGain(gain));
    else c.gain = clampGain(gain);
  }, coalesce ?? `gain:${id}`);
}

export function toggleKeyframe(id: string, prop: KeyProp) {
  const c0 = project().clips[id];
  if (!c0) return;
  const local = localFrame(c0);
  const current = valueOf(c0, prop, local);
  commit('Keyframe', (d) => {
    const c = d.clips[id];
    if (hasKeyframeAt(c.keyframes, prop, local)) {
      removeKeyframe(c.keyframes, prop, local);
      if (!c.keyframes[prop]) setStatic(c, prop, current); // letzten Wert als statischen Wert übernehmen
    } else setKeyframe(c.keyframes, prop, local, current);
  });
}

/** Kurve des Keyframes bei `t` setzen (Preset oder Bézier); `coalesce` fasst das Ziehen der Kontrollpunkte zusammen. */
export function setKeyframeCurve(id: string, prop: KeyProp, t: number, spec: { interpolation: Interpolation; bezier?: BezierPoints }, coalesce?: string) {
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
export function seekKeyframe(id: string, prop: KeyProp, dir: -1 | 1) {
  const c = project().clips[id];
  const arr = c?.keyframes[prop];
  if (!c || !arr?.length) return;
  const local = localFrame(c);
  const target = dir < 0 ? [...arr].reverse().find((k) => k.t < local) : arr.find((k) => k.t > local);
  if (target) engine.seek(c.start + target.t);
}

export function clearKeyframes(id: string, prop: KeyProp) {
  const c0 = project().clips[id];
  if (!c0) return;
  const current = valueOf(c0, prop, localFrame(c0));
  commit('Keyframes löschen', (d) => {
    delete d.clips[id].keyframes[prop];
    setStatic(d.clips[id], prop, current);
  });
}

/* ------------------------------------------------------------------ Projekt */

export function setProjectSettings(patch: Partial<Pick<Project, 'name' | 'width' | 'height' | 'fps'>>) {
  commit('Projekteinstellungen', (d) => void Object.assign(d, patch), 'settings');
}

/** Mit Licht oder mit kodierten Werten mischen; gilt für die offene Sequenz */
export function setLinearLight(on: boolean) {
  commit('Linear-Light', (d) => {
    if (on) d.colorSpace = 'linear';
    else delete d.colorSpace;
  });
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
    for (const c of allClips(d)) {
      if (c.fx?.lutId === id) {
        const next = compactFx({ ...c.fx, lutId: undefined });
        if (next) c.fx = next;
        else delete c.fx;
      }
    }
  });
}

/* -------------------------------------------------------- Untertitel */

import { exportSrt, exportVtt, normalizeCaptionStyle, parseCaptions, patchCaptionOverride, type CaptionPatch, type CaptionStyle } from '../model/captions';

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
  const base = (titleOf(p) || 'Untertitel').replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'Untertitel';
  downloadBlob(new Blob([body], { type: format === 'srt' ? 'application/x-subrip' : 'text/vtt' }), `${base}.${format}`);
}

/** Neuer Untertitel am Playhead (Spur: Untertitel-Spur des gewählten Clips, sonst erste/neue). */
export function addCaptionAtPlayhead(trackId?: string) {
  let id = '';
  commit('Untertitel anlegen', (d) => {
    let tid = trackId ?? d.tracks.find((t) => t.kind === 'caption')?.id;
    if (!tid) tid = ops.addTrack(d, 'caption');
    id = ops.insertClip(d, ops.createCaptionClip(tid, d.fps), playhead()).id;
  });
  if (id) useUI.getState().select([id]);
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
  }, coalesce);
}

/** Stil nur für diesen Untertitel; `undefined` oder der Wert der Spur gibt ein Feld an den Spurstil zurück. */
export function setCueStyle(id: string, patch: CaptionPatch, coalesce?: string) {
  commit('Stil des Untertitels', (d) => {
    const c = d.clips[id];
    if (c?.kind !== 'caption') return;
    const own = patchCaptionOverride(c.caption.style, patch, d.tracks.find((t) => t.id === c.trackId)?.caption);
    if (own) c.caption.style = own;
    else delete c.caption.style;
  }, coalesce);
}

/** Alle eigenen Werte entfernen: es gilt wieder der Spurstil (ein eigener Undo-Schritt). */
export function resetCueStyle(id: string) {
  commit('Untertitel auf Spurstil zurücksetzen', (d) => {
    const c = d.clips[id];
    if (c?.kind === 'caption') delete c.caption.style;
  });
}


/* -------------------------------------------------------- Gruppen */

import * as groupOps from '../model/groups';
import type { TrackGroup } from '../model/types';

/** Neue Gruppe; Spuren, die schon in einer liegen, bilden darin eine Untergruppe */
export function groupTracksAction(trackIds: string[], name?: string) {
  commit('Spuren gruppieren', (d) => {
    const used = Object.values(d.groups ?? {}).map((g) => g.name);
    let n = 1;
    while (used.includes(`Gruppe ${n}`)) n++;
    groupOps.groupTracks(d, trackIds, name ?? `Gruppe ${n}`);
  });
}
export function ungroupAction(groupId: string) {
  commit('Gruppe auflösen', (d) => void groupOps.ungroup(d, groupId));
}
export function nestGroupAction(groupId: string, parent: string | null) {
  commit('Gruppe verschieben', (d) => void groupOps.nestGroup(d, groupId, parent));
}
export function setGroupAction(groupId: string, patch: Partial<Omit<TrackGroup, 'id' | 'parentGroupId'>>, coalesce?: string) {
  commit('Gruppe ändern', (d) => void groupOps.setGroup(d, groupId, patch), coalesce ?? `grp:${groupId}`);
}
export function assignTrackGroupAction(trackId: string, groupId: string) {
  commit('Spur der Gruppe zuweisen', (d) => void groupOps.assignTrackGroup(d, trackId, groupId));
}
export function leaveGroupAction(trackId: string) {
  commit('Spur aus der Gruppe lösen', (d) => void groupOps.leaveGroup(d, trackId));
}


/* ------------------------------------------------------------ Austauschformate */

import { exportEdlForTrack, exportOtio, type EdlOptions } from '../model/interchange';
import { countLosses, type Loss } from '../model/losses';

const lossText = (l: readonly Loss[]) => {
  const near = countLosses(l, 'near'), left = countLosses(l, 'left');
  return `${near ? `, ${near} angenähert` : ''}${left ? `, ${left} nicht enthalten` : ''}${near || left ? ' (Liste im Export-Dialog)' : ''}`;
};
/** EDL (CMX3600) einer Spur herunterladen, Record-Timecode ab 01:00:00:00 */
export function exportEdlFile(trackId: string, opts: Pick<EdlOptions, 'flat' | 'layer'> = {}): boolean {
  const f = exportEdlForTrack(project(), trackId, opts);
  if (!f || f.events === 0) {
    toast('Auf dieser Spur liegt nichts, was in eine EDL passt', 'error');
    return false;
  }
  downloadBlob(new Blob([f.text], { type: 'text/plain' }), f.filename);
  toast(`${f.filename}: ${f.events} Ereignisse${lossText(f.losses)}${f.layers > 1 && !opts.layer ? `. Die Spur hat ${f.layers} Ebenen, die übrigen gibt es im Export-Dialog` : ''}`);
  return true;
}

/** OpenTimelineIO (.otio) der offenen Sequenz herunterladen, samt allen darin verschachtelten */
export function exportOtioFile(): boolean {
  const o = exportOtio(project());
  if (o.clips === 0) {
    toast('In dieser Sequenz liegt nichts, was in eine Schnittliste passt', 'error');
    return false;
  }
  downloadBlob(new Blob([o.text], { type: 'application/json' }), o.filename);
  toast(`${o.filename}: ${o.tracks} Spuren, ${o.clips} Clips${o.stacks ? ' (samt denen in Sequenzen)' : ''}${lossText(o.losses)}`);
  return true;
}

/** Nächster/voriger Untertitel: wählen und Playhead an seinen Anfang setzen. */
export function goToCaption(dir: -1 | 1) {
  const p = project();
  const cues = Object.values(p.clips).filter((c) => c.kind === 'caption').sort((a, b) => a.start - b.start);
  const f = playhead();
  const c = dir > 0 ? cues.find((x) => x.start > f) : [...cues].reverse().find((x) => x.start < f);
  if (!c) return toast(dir > 0 ? 'Kein weiterer Untertitel' : 'Kein vorheriger Untertitel');
  engine.seek(c.start);
  useUI.getState().select([c.id]);
}

/** Bewegung, Deckkraft, Farbe, Mischmodus, Pegel und Blenden auf Standard setzen; Untertitel zurück auf den Spurstil */
export function resetAttributes(ids: string[]) {
  commit('Attribute zurücksetzen', (d) => {
    for (const id of ids) {
      const c = d.clips[id];
      if (!c || d.tracks.find((t) => t.id === c.trackId)?.locked) continue;
      c.transform = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
      c.keyframes = {};
      delete c.fx;
      delete c.blend;
      if (isSound(c)) c.gain = 1;
      if (c.kind === 'caption') delete c.caption.style;
      c.fadeIn = 0;
      c.fadeOut = 0;
    }
  });
}

export function removeEmptyTracks() {
  let n = 0;
  commit('Leere Spuren löschen', (d) => {
    const used = new Set(Object.values(d.clips).map((c) => c.trackId));
    const keep = (kind: TrackKind) => d.tracks.filter((t) => t.kind === kind).length > 1;
    for (const t of [...d.tracks]) {
      // je Gattung bleibt mindestens eine Bild- und eine Tonspur
      if (used.has(t.id) || ((t.kind === 'video' || t.kind === 'audio') && !keep(t.kind))) continue;
      ops.removeTrack(d, t.id);
      n++;
    }
  });
  toast(n ? `${n} leere ${n === 1 ? 'Spur' : 'Spuren'} gelöscht` : 'Keine leeren Spuren');
}

/* ------------------------------------------------------------ Dateidialoge */

const pick = (accept: string, multiple: boolean) =>
  new Promise<File[]>((resolve) => {
    const el = Object.assign(document.createElement('input'), { type: 'file', accept, multiple });
    el.onchange = () => resolve([...(el.files ?? [])]);
    el.oncancel = () => resolve([]);
    el.click();
  });
export const MEDIA_ACCEPT = 'video/*,audio/*,image/*,.mkv,.mov,.m4a,.flac,.svg,.webp';

export async function pickProjectFile() {
  const [f] = await pick('.json,application/json', false);
  if (f) await openProjectFile(f);
}
/** Medien wählen; mit File System Access merkt sich der Browser den Zugriff fürs nächste Mal. */
export async function pickAndImport() {
  if (supportsFileSystemAccess()) {
    try {
      const picked = await pickMediaFiles();
      if (picked?.length) await importPicked(picked);
      return;
    } catch {
      /* Dialog nicht erlaubt: normaler Dateidialog */
    }
  }
  const files = await pick(MEDIA_ACCEPT, true);
  if (files.length) await importFiles(files);
}
