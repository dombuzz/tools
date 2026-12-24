import { memo, useState, type CSSProperties } from 'react';
import { groupLabel, groupList, groupPath, MAX_GROUP_DEPTH } from '../../model/groups';
import { fmtDb } from '../../model/level';
import { isSyncLocked, isTargeted, resolvePatch, trackLabel } from '../../model/tracks';
import type { Track } from '../../model/types';
import { isAutomated } from '../../model/audioMix';
import { assignTrackGroupAction, clearTrackAutomation, exportEdlFile, groupTracksAction, leaveGroupAction, moveTrack, removeTrack, setTrackGain, updateTrack } from '../../store/actions';
import { toggleTarget, togglePatch, toggleSync, toggleTrackFlag } from '../../store/editing';
import { useProject } from '../../store/projectStore';
import { useSourceViewer } from '../../store/sourceViewerStore';
import { TRACK_H_MAX, TRACK_H_MIN, useUI, type MenuItem } from '../../store/uiStore';
import { Icon } from '../Icon';
import { showAutoLine, useAutoLine, useTrackLevel } from '../trackLevel';
import { SEP, trackItems } from './menus';

const DRAG_TYPE = 'application/x-nle-track';

function headerMenu(track: Track, shown: boolean, rename: () => void): MenuItem[] {
  const p = useProject.getState().project;
  const i = p.tracks.findIndex((t) => t.id === track.id);
  const own = track.groupId;
  const named = (id: string) => `«${groupLabel(p.groups, id)}»`;
  const visual = track.kind !== 'audio';
  return [
    { label: 'Umbenennen …', keys: 'Doppelklick', run: rename },
    { label: 'Spur nach oben', disabled: i <= 0, run: () => moveTrack(track.id, i - 1) },
    { label: 'Spur nach unten', disabled: i >= p.tracks.length - 1, run: () => moveTrack(track.id, i + 1) },
    ...(track.kind !== 'caption' ? [{ label: 'Spur als EDL exportieren', run: () => void exportEdlFile(track.id) }] : []),
    { label: 'Spur löschen', run: () => removeTrack(track.id) },
    SEP,
    ...(track.kind === 'audio'
      ? [
          { label: 'Pegelautomation zeigen', checked: shown, run: () => showAutoLine(track, !shown) },
          { label: 'Pegelautomation löschen', disabled: !isAutomated(track) || track.locked, run: () => clearTrackAutomation(track.id) },
          SEP,
        ]
      : []),
    ...(visual
      ? [
          own
            ? { label: `Untergruppe in ${named(own)} anlegen`, disabled: groupPath(p.groups, own).length >= MAX_GROUP_DEPTH, run: () => groupTracksAction([track.id]) }
            : { label: 'Eigene Spurgruppe (isoliert rendern)', run: () => groupTracksAction([track.id]) },
          ...(own ? [{ label: `Aus Gruppe ${named(own)} lösen`, run: () => leaveGroupAction(track.id) }] : []),
          ...groupList(p).filter((g) => g !== own).map((g) => ({ label: `Zu Gruppe ${named(g)} hinzufügen`, run: () => assignTrackGroupAction(track.id, g) })),
          SEP,
        ]
      : []),
    ...trackItems(),
  ];
}

function HeaderGain({ track }: { track: Track }) {
  const lvl = useTrackLevel(track);
  return (
    <>
      <input
        className="gain"
        type="range"
        min={0}
        max={2}
        step={0.01}
        value={lvl.gain}
        disabled={track.locked && lvl.auto}
        title={lvl.auto ? 'Spur-Pegel am Playhead: ziehen setzt einen Keyframe, während der Wiedergabe schreibt der Regler mit' : 'Spur-Pegel (Doppelklick: 0 dB)'}
        onPointerDown={lvl.grab}
        onPointerUp={lvl.release}
        onPointerCancel={lvl.release}
        onChange={(e) => lvl.change(parseFloat(e.target.value))}
        onDoubleClick={() => setTrackGain(track.id, 1, false)}
      />
      <span className={`db${lvl.auto ? ' auto' : ''}`}>{fmtDb(lvl.gain, false)}</span>
    </>
  );
}

export const TrackHeader = memo(function TrackHeader({ track, height, last }: { track: Track; height: number; last: boolean }) {
  const [editing, setEditing] = useState(false);
  const [over, setOver] = useState<'above' | 'below' | null>(null);
  const label = useProject((s) => trackLabel(s.project, track.id));
  const target = useProject((s) => isTargeted(s.project, track));
  const groups = useProject((s) => s.project.groups);
  const depth = groupPath(groups, track.groupId).length;
  const patchV = useUI((s) => s.patchV);
  const patchA = useUI((s) => s.patchA);
  const patched = useProject((s) => {
    const r = resolvePatch(s.project, patchV, patchA);
    return r.video === track.id || r.audio === track.id;
  });
  // Quell-Zuordnung nur zeigen, was die geöffnete Quelle auch hat (Bild, Ton)
  const srcId = useSourceViewer((s) => s.activeAssetId);
  const src = useProject((s) => (srcId ? s.project.assets[srcId] : undefined));
  const isAudio = track.kind === 'audio';
  const caption = track.kind === 'caption';
  const srcHas = !src || (isAudio ? src.kind === 'audio' || (src.kind === 'video' && src.audio !== false) : src.kind !== 'audio');
  const sync = isSyncLocked({ ...track, locked: false });
  const autoLine = useAutoLine(track);
  const two = height >= 52;

  const resize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const key = isAudio ? 'heightA' : 'heightV';
    const h0 = useUI.getState()[key];
    const y0 = e.clientY;
    el.onpointermove = (ev) => useUI.setState({ [key]: Math.round(Math.max(TRACK_H_MIN, Math.min(TRACK_H_MAX, h0 + ev.clientY - y0))) });
    el.onpointerup = el.onpointercancel = () => {
      el.onpointermove = el.onpointerup = el.onpointercancel = null;
    };
  };

  const name = editing ? (
    <input
      autoFocus
      defaultValue={track.name}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        updateTrack(track.id, { name: e.target.value.trim() || track.name });
        setEditing(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setEditing(false);
        e.stopPropagation();
      }}
    />
  ) : (
    <span
      className="tname"
      title={`${track.name}${depth ? `, in Gruppe «${groupLabel(groups, track.groupId!)}»` : ''} – Doppelklick zum Umbenennen, Ziehen ändert die Reihenfolge`}
      draggable
      onDoubleClick={() => setEditing(true)}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, track.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      {track.name}
    </span>
  );

  return (
    <div
      className={`track-header kind-${track.kind}${depth ? ' in-group' : ''}${track.locked ? ' locked' : ''}${over ? ` drop-${over}` : ''}`}
      style={{ height, ...(depth ? { '--groups': depth } : {}) } as CSSProperties}
      onContextMenu={(e) => {
        e.preventDefault();
        useUI.setState({ menu: { x: e.clientX, y: e.clientY, items: headerMenu(track, autoLine, () => setEditing(true)) } });
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        setOver(e.clientY < r.top + r.height / 2 ? 'above' : 'below');
      }}
      onDragLeave={() => setOver(null)}
      onDrop={(e) => {
        const id = e.dataTransfer.getData(DRAG_TYPE);
        const side = over;
        setOver(null);
        if (!id || !side) return;
        e.preventDefault();
        e.stopPropagation();
        // Ziel = Index dieser Spur (+1 darunter); nach dem Herausnehmen der gezogenen Spur verschiebt er sich ggf. um 1
        const all = useProject.getState().project.tracks;
        const from = all.findIndex((t) => t.id === id);
        let to = all.findIndex((t) => t.id === track.id) + (side === 'below' ? 1 : 0);
        if (from < to) to -= 1;
        moveTrack(id, to);
      }}
    >
      <div className="row1">
        {caption ? (
          <span className="patch none" />
        ) : (
          <button
            className={`patch${patched && srcHas ? ' on' : ''}`}
            title={patched ? `Quelle ${isAudio ? 'A1' : 'V1'} geht auf ${label}. Klick: Zuordnung aus` : `Quelle ${isAudio ? 'A1' : 'V1'} auf ${label} legen`}
            onClick={() => togglePatch(track)}
          >
            {patched && srcHas ? (isAudio ? 'A1' : 'V1') : ''}
          </button>
        )}
        <button className={`icon-btn${track.locked ? ' active' : ''}`} title={`${track.locked ? 'Spur entsperren' : 'Spur sperren'} (Umschalt: alle)`} onClick={(e) => toggleTrackFlag(track.id, 'locked', e.shiftKey)}>
          <Icon name={track.locked ? 'lock' : 'unlock'} size={13} />
        </button>
        <button className={`target${target ? ' on' : ''}`} title={`Zielspur ${label}: gilt für Einfügen, Schnitt am Playhead, Heben/Extrahieren und ↑/↓`} aria-pressed={target} onClick={() => toggleTarget(track.id)}>
          {label}
        </button>
        <button className={`icon-btn${sync ? '' : ' off'}`} title={`Sync-Sperre ${sync ? 'ein: Spur rückt bei Einfügen und Ripple mit' : 'aus: Spur bleibt bei Einfügen und Ripple stehen'} (Umschalt: alle)`} aria-pressed={sync} onClick={(e) => toggleSync(track.id, e.shiftKey)}>
          <Icon name={sync ? 'sync' : 'syncOff'} size={13} />
        </button>
        {isAudio ? (
          <>
            <button className={`ms${track.muted ? ' m-on' : ''}`} title="Spur stummschalten (Umschalt: alle)" aria-pressed={track.muted} onClick={(e) => toggleTrackFlag(track.id, 'muted', e.shiftKey)}>M</button>
            <button className={`ms${track.solo ? ' s-on' : ''}`} title="Solo (Umschalt: alle)" aria-pressed={!!track.solo} onClick={(e) => toggleTrackFlag(track.id, 'solo', e.shiftKey)}>S</button>
            <button className={`icon-btn auto${autoLine ? ' active' : ''}${isAutomated(track) ? ' has' : ''}`} title={`Pegelautomation der Spur ${autoLine ? 'ausblenden (zeigt wieder die Clip-Pegel)' : 'zeigen: ein Pegel über alle Clips hinweg'}`} aria-pressed={autoLine} onClick={() => showAutoLine(track, !autoLine)}>
              <Icon name="automation" size={13} />
            </button>
          </>
        ) : (
          <button className={`icon-btn${track.muted ? ' off' : ''}`} title={`${track.muted ? 'Spur einblenden' : 'Spur ausblenden'} (Umschalt: alle)`} aria-pressed={!track.muted} onClick={(e) => toggleTrackFlag(track.id, 'muted', e.shiftKey)}>
            <Icon name={track.muted ? 'eyeOff' : 'eye'} size={14} />
          </button>
        )}
        {!two && name}
        {two && <span className="grow" />}
        <button
          className="icon-btn"
          title="Spurmenü"
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            useUI.setState({ menu: { x: r.left, y: r.bottom + 2, items: headerMenu(track, autoLine, () => setEditing(true)) } });
          }}
        >
          ⋯
        </button>
      </div>
      {two && (
        <div className="row2">
          {name}
          {isAudio && (
            <HeaderGain track={track} />
          )}
        </div>
      )}
      {!caption && <div className="resize" onPointerDown={resize} onMouseDown={(e) => e.preventDefault() /* sonst beginnt der Browser, den Spurnamen zu ziehen */} title={isAudio ? 'Höhe der Audiospuren ziehen' : 'Höhe der Bildspuren ziehen'} style={last ? { bottom: 0 } : undefined} />}
    </div>
  );
});
