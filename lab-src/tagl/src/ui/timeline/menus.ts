/** Kontextmenüs der Timeline. Einträge mit Kürzel kommen aus dem Befehlsregister, damit Menü und Taste dasselbe tun. */
import { engine } from '../../engine/playback';
import { isAutomated } from '../../model/audioMix';
import { isSound, isTimed } from '../../model/clipKinds';
import { EASE_PRESETS, presetIdOf } from '../../model/keyframes';
import { syncOffset } from '../../model/links';
import { MARKER_COLORS } from '../../model/markers';
import { hasSound } from '../../model/sound';
import { CUT_TRANSITIONS, TRANSITION_LABELS } from '../../model/transitions';
import type { MediaClip, Track, TransitionKind } from '../../model/types';
import * as A from '../../store/actions';
import { commands } from '../../store/commands';
import * as E from '../../store/editing';
import { hasTranscript } from '../../store/handoff';
import { keyLabel } from '../../store/keys';
import { useProject } from '../../store/projectStore';
import { openNested } from '../../store/sequences';
import { openClipInSource } from '../../store/sourceActions';
import { useSourceViewer } from '../../store/sourceViewerStore';
import { useTransport } from '../../store/transportStore';
import { useUI, type MenuItem } from '../../store/uiStore';
import { LINES, type LineProp } from './lines';

const P = () => useProject.getState().project;
export const SEP: MenuItem = { sep: true };

/** Menüeintrag aus einem Befehl */
export function cmd(id: string, label?: string): MenuItem {
  const c = commands.get(id);
  return { label: label ?? c?.label ?? id, keys: keyLabel(c?.key), disabled: !!c?.enabled && !c.enabled(), run: () => {
    const r = commands.exec(id);
    if (!r.ok) useUI.getState().toast(r.error, 'error');
  } };
}
const at = (frame: number, run: () => void) => () => {
  engine.seek(frame);
  run();
};

export function deleteKeyframe(id: string, prop: LineProp, i: number) {
  const L = LINES[prop];
  useProject.getState().commit(`${L.label}-Keyframe löschen`, (d) => {
    const c = d.clips[id];
    const k = c?.keyframes[prop];
    if (!c || !k?.[i]) return;
    const v = k[i].v;
    k.splice(i, 1);
    if (!k.length) {
      delete c.keyframes[prop];
      L.set(c, v);
    }
  });
}
/** Verlauf vom Keyframe zum nächsten */
const CURVES = [['linear', 'Linear'], ['easeInOut', 'Weich'], ['hold', 'Halten']] as const;
function keyframeItems(id: string, prop: LineProp, i: number): MenuItem[] {
  const k = P().clips[id]?.keyframes[prop]?.[i];
  if (!k) return [];
  return [
    { label: `${LINES[prop].label}-Keyframe löschen`, run: () => deleteKeyframe(id, prop, i) },
    ...CURVES.map(([preset, label]) => ({ label: `Verlauf danach: ${label}`, checked: presetIdOf(k) === preset, run: () => A.setKeyframeCurve(id, prop, k.t, EASE_PRESETS.find((x) => x.id === preset)!) })),
    SEP,
  ];
}

/** Menü der Pegelautomation einer Spur; `kf` = Keyframe unter dem Zeiger */
export function autoMenu(trackId: string, frame: number, kf?: number): MenuItem[] {
  const t = P().tracks.find((x) => x.id === trackId);
  if (!t) return [];
  const k = kf === undefined ? undefined : t.gainKeyframes?.[kf];
  const off = t.locked;
  return [
    ...(k
      ? [
          { label: 'Spur-Pegel-Keyframe löschen', disabled: off, run: () => A.deleteTrackKey(trackId, k.t) },
          ...CURVES.map(([preset, label]) => ({ label: `Verlauf danach: ${label}`, disabled: off, checked: presetIdOf(k) === preset, run: () => A.setTrackKeyCurve(trackId, k.t, EASE_PRESETS.find((x) => x.id === preset)!) })),
        ]
      : [{ label: 'Spur-Pegel-Keyframe hier setzen', keys: 'Strg+Klick', disabled: off, run: () => A.toggleTrackKey(trackId, frame) }]),
    SEP,
    { label: 'Pegelautomation löschen', disabled: off || !isAutomated(t), run: () => A.clearTrackAutomation(trackId) },
    { label: 'Pegelautomation ausblenden', run: () => useUI.setState({ autoLines: { ...useUI.getState().autoLines, [trackId]: false } }) },
  ];
}

export function clipMenu(id: string, frame: number, kf?: { prop: LineProp; index: number }): MenuItem[] {
  const p = P();
  const c = p.clips[id];
  if (!c) return [];
  const media = c.kind === 'video' || c.kind === 'audio';
  const off = syncOffset(p, id);
  const cutHere = { label: 'Hier schneiden', run: () => void E.razorAt(id, frame) };
  const out: MenuItem[] = kf ? keyframeItems(id, kf.prop, kf.index) : [];
  if (off) {
    out.push(
      { label: `In Sync verschieben (${Math.abs(off)} Frame${Math.abs(off) === 1 ? '' : 's'})`, run: () => E.fixSync(id, 'move') },
      { label: 'In Sync unterschieben (Slip)', run: () => E.fixSync(id, 'slip') },
      SEP,
    );
  }
  out.push(cmd('edit.cut'), cmd('edit.copy'), cmd('edit.pasteAttributes'), cmd('clip.resetAttributes'), SEP, cmd('edit.delete', 'Löschen'), cmd('edit.rippleDelete', 'Löschen und Lücke schliessen'), SEP);
  out.push({ ...cmd('clip.enable', 'Aktivieren'), checked: !c.disabled }, cmd('clip.link', c.link ? 'Verknüpfung aufheben' : 'Verknüpfen'), cmd('clip.group'), cmd('clip.ungroup'), SEP);
  if (isTimed(c)) out.push(cmd('clip.speed'));
  if (isTimed(c) && hasSound(c) && c.speed !== 1) out.push({ ...cmd('clip.holdPitch', 'Tonhöhe halten'), checked: c.holdPitch === true });
  if (isSound(c) || c.gain > 0) out.push(cmd('clip.gain'));
  if (hasTranscript(c)) out.push(cmd('caption.fromText'));
  if (c.kind === 'video' && c.gain > 0) out.push({ label: 'Ton auf eigene Spur legen', run: () => void E.detachAudio([id]) });
  out.push(cmd('seq.transitions'), cmd('clip.join'));
  if (media || c.kind === 'image') out.push(SEP, { label: 'Im Quellmonitor öffnen', keys: 'Doppelklick', run: () => void openClipInSource(id) }, { label: 'In den Medien zeigen', run: () => useUI.getState().set({ revealAsset: (c as MediaClip).assetId }) }, { label: 'Durch Quelle ersetzen', disabled: !useSourceViewer.getState().activeAssetId, run: () => void E.replaceWith(id) }, cutHere);
  if (c.kind === 'sequence') out.push(SEP, { label: 'Sequenz öffnen', keys: 'Doppelklick', run: () => void openNested(id) }, { label: 'Sequenz an dieser Stelle öffnen', run: () => void openNested(id, frame) }, cutHere);
  return out;
}

export const gapMenu = (): MenuItem[] => [cmd('edit.delete', 'Lücke schliessen'), cmd('mark.selection', 'Lücke mit In/Out markieren'), SEP, cmd('seq.closeGaps')];

export const trackItems = (): MenuItem[] => [cmd('track.addVideo'), cmd('track.addAudio'), cmd('track.addGraphic'), cmd('seq.addCaptionTrack'), cmd('track.removeEmpty')];

export function laneMenu(frame: number, track?: Track): MenuItem[] {
  return [
    { ...cmd('edit.paste', 'Hier einfügen'), disabled: !E.hasClipboard(), run: at(frame, () => E.pasteClips(false)) },
    { ...cmd('edit.pasteInsert', 'Hier einfügen mit Verschieben'), disabled: !E.hasClipboard(), run: at(frame, () => E.pasteClips(true)) },
    ...(track?.kind === 'caption' ? [{ label: 'Untertitel hier einfügen', run: at(frame, () => A.addCaptionAtPlayhead(track.id)) }] : []),
    SEP, cmd('seq.closeGaps'), cmd('seq.addEditAll'), SEP, ...trackItems(),
  ];
}

export function rulerMenu(frame: number, markerId?: string): MenuItem[] {
  const p = P();
  const m = markerId ? p.markers?.find((x) => x.id === markerId) : undefined;
  if (m) {
    return [
      { label: 'Marke bearbeiten …', keys: 'Doppelklick', run: () => useUI.setState({ dialog: { kind: 'marker', id: m.id } }) },
      { label: 'Marke löschen', run: () => E.deleteMarker(m.id) },
      SEP,
      ...MARKER_COLORS.map((c) => ({ label: c.label, checked: (m.color ?? 'green') === c.id, run: () => E.updateMarker(m.id, { color: c.id }) })),
      SEP, cmd('marker.deleteAll'),
    ];
  }
  const range = p.inPoint !== undefined || p.outPoint !== undefined;
  return [
    { ...cmd('mark.in', 'In hier setzen'), run: at(frame, () => E.setMark('in')) },
    { ...cmd('mark.out', 'Out hier setzen'), run: at(frame, () => E.setMark('out')) },
    { ...cmd('mark.clear'), disabled: !range },
    SEP,
    { ...cmd('marker.add', 'Marke hier setzen'), run: at(frame, () => E.markerAtPlayhead()) },
    cmd('marker.next'), cmd('marker.prev'), { ...cmd('marker.deleteAll'), disabled: !p.markers?.length },
    SEP, cmd('seq.lift', 'Heben'), cmd('seq.extract', 'Extrahieren'), SEP, { ...cmd('transport.scrubAudio', 'Ton beim Scrubben'), checked: useTransport.getState().scrubAudio }, { ...cmd('view.snapping', 'Einrasten'), checked: useUI.getState().snapping }, cmd('view.zoomFit', 'Ganze Sequenz zeigen'),
  ];
}

export function transitionMenu(clipId: string, side: 'in' | 'out'): MenuItem[] {
  const c = P().clips[clipId];
  const t = side === 'in' ? c?.transitionIn : c?.transitionOut;
  if (!c || !t) return [];
  const kinds: TransitionKind[] = isSound(c) ? ['dissolve', 'fade'] : [...CUT_TRANSITIONS, 'fade'];
  const fps = P().fps;
  return [
    ...kinds.map((k) => ({ label: TRANSITION_LABELS[k], checked: t.kind === k, run: () => A.setClipTransition(clipId, side, { kind: k, duration: t.duration }) })),
    SEP,
    ...[0.2, 0.5, 1, 2].map((s) => ({ label: `Dauer ${String(s).replace('.', ',')} s`, checked: t.duration === Math.round(s * fps), run: () => A.setClipTransition(clipId, side, { kind: t.kind, duration: Math.max(1, Math.round(s * fps)) }) })),
    SEP, cmd('edit.delete', 'Übergang löschen'),
  ];
}
