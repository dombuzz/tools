import { memo, useEffect, useState } from 'react';
import { useProject } from '../../store/projectStore';
import type { Track } from '../../model/types';
import { assignTrackGroupAction, groupTracksAction, moveTrack, removeTrack, updateTrack } from '../../store/actions';
import { Icon, type IconName } from '../Icon';
import { TRACK_H } from './constants';

const KIND_ICON: Record<Track['kind'], IconName> = { video: 'film', audio: 'music', graphic: 'type', caption: 'type' };
const dB = (g: number) => (g <= 0.0001 ? '-∞' : (20 * Math.log10(g)).toFixed(1));

const DRAG_TYPE = 'application/x-nle-track';

export const TrackHeader = memo(function TrackHeader({ track, index, count }: { track: Track; index: number; count: number }) {
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [menu]);
  const [over, setOver] = useState<'above' | 'below' | null>(null);
  const isAudio = track.kind === 'audio';
  const groups = useProject((st) => st.project.groups);
  return (
    <div
      className={`track-header kind-${track.kind} ${track.groupId ? 'in-group' : ''} ${track.locked ? 'locked' : ''} ${over ? 'drop-' + over : ''}`}
      style={{ height: TRACK_H }}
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
        // Ziel = Index dieser Spur (+1 darunter); nach dem Herausnehmen der gezogenen Spur verschiebt sich er ggf. um 1
        const all = useProject.getState().project.tracks;
        const from = all.findIndex((t) => t.id === id);
        let to = index + (side === 'below' ? 1 : 0);
        if (from < to) to -= 1;
        moveTrack(id, to);
      }}
    >
      <div className="row1">
        <span
          className="grip"
          draggable
          title="Ziehen, um die Spur zu verschieben"
          onDragStart={(e) => {
            e.dataTransfer.setData(DRAG_TYPE, track.id);
            e.dataTransfer.effectAllowed = 'move';
          }}
        >
          ⋮⋮
        </span>
        <Icon name={KIND_ICON[track.kind]} size={13} />
        {editing ? (
          <input
            autoFocus
            defaultValue={track.name}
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
          <span className="tname" onDoubleClick={() => setEditing(true)} title="Doppelklick zum Umbenennen">
            {track.name}
          </span>
        )}
        <button
          className={`icon-btn ${menu ? 'active' : ''}`}
          title="Mehr: Reihenfolge und Gruppe"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu(menu ? null : { x: r.left, y: r.bottom + 2 });
          }}
        >
          ⋯
        </button>
        {menu && (
          <>
            <div className="track-menu-back" onClick={() => setMenu(null)} />
            <div className="track-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
              <button disabled={index === 0} onClick={() => { moveTrack(track.id, index - 1); setMenu(null); }}>
                <Icon name="chevronUp" size={13} /> Spur nach oben (weiter nach vorn)
              </button>
              <button disabled={index === count - 1} onClick={() => { moveTrack(track.id, index + 1); setMenu(null); }}>
                <Icon name="chevronDown" size={13} /> Spur nach unten (weiter nach hinten)
              </button>
              <label title="Spurgruppe: Inhalt isoliert rendern (Mischmodi wirken nur innerhalb)">
                Gruppe
                <select
                  className="grp-select"
                  value={track.groupId ?? ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === '__new') groupTracksAction([track.id]);
                    else assignTrackGroupAction(track.id, v || null);
                    setMenu(null);
                  }}
                >
                  <option value="">–</option>
                  {Object.values(groups ?? {}).map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                  <option value="__new">+ Neue Gruppe</option>
                </select>
              </label>
            </div>
          </>
        )}
        <button className="icon-btn danger-hover" title="Spur löschen" onClick={() => removeTrack(track.id)}>
          <Icon name="trash" size={13} />
        </button>
      </div>
      <div className="row2">
        <button
          className={`icon-btn ${track.muted ? 'active warn' : ''}`}
          title={isAudio ? (track.muted ? 'Stummschaltung aufheben' : 'Stummschalten') : track.muted ? 'Einblenden (Spur ist ausgeblendet)' : 'Spur ausblenden (inkl. Ton)'}
          onClick={() => updateTrack(track.id, { muted: !track.muted })}
        >
          <Icon name={isAudio ? (track.muted ? 'volumeOff' : 'volume') : track.muted ? 'eyeOff' : 'eye'} size={14} />
        </button>
        {isAudio && (
          <button className={`icon-btn solo ${track.solo ? 'active' : ''}`} title="Solo" onClick={() => updateTrack(track.id, { solo: !track.solo })}>
            S
          </button>
        )}
        <button className={`icon-btn ${track.locked ? 'active' : ''}`} title={track.locked ? 'Spur entsperren' : 'Spur sperren'} onClick={() => updateTrack(track.id, { locked: !track.locked })}>
          <Icon name={track.locked ? 'lock' : 'unlock'} size={14} />
        </button>
        {isAudio && (
          <>
            <input
              className="gain"
              type="range"
              min={0}
              max={2}
              step={0.01}
              value={track.gain}
              title="Spur-Pegel (Doppelklick: 0 dB)"
              onChange={(e) => updateTrack(track.id, { gain: parseFloat(e.target.value) }, `tg:${track.id}`)}
              onDoubleClick={() => updateTrack(track.id, { gain: 1 })}
            />
            <span className="db">{dB(track.gain)}</span>
          </>
        )}
      </div>
    </div>
  );
});
