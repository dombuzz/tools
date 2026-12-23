import { engine } from '../engine/playback';
import { useTransport } from '../store/transportStore';
import { useProject } from '../store/projectStore';
import { useProgramWindow } from '../store/programWindow';
import { useUI } from '../store/uiStore';
import { framesToTimecode } from '../model/timecode';
import { projectDuration } from '../model/ops';
import { rangeOf } from '../model/markers';
import { Icon } from './Icon';
import { MonitorBar } from './MonitorBar';
import { TimecodeField } from './TimecodeField';
import { CmdButton } from './timeline/Toolbar';

function ProgramBar() {
  const frame = useTransport((s) => s.frame);
  const total = useProject((s) => projectDuration(s.project));
  const inP = useProject((s) => s.project.inPoint);
  const outP = useProject((s) => s.project.outPoint);
  const markers = useProject((s) => s.project.markers);
  return (
    <MonitorBar
      total={total}
      frame={frame}
      inF={inP ?? null}
      outF={outP ?? null}
      markers={markers}
      disabled={total === 0}
      onScrub={(f, phase) => {
        if (phase === 'start') {
          engine.pause();
          useTransport.getState().setScrubbing(true);
        } else if (phase === 'move') engine.seek(f);
        else {
          useTransport.getState().setScrubbing(false);
          engine.requestRender();
        }
      }}
      onRange={(a, b, key) =>
        useProject.getState().commit('In/Out verschieben', (d) => {
          if (a !== null) d.inPoint = a;
          if (b !== null) d.outPoint = b;
        }, { coalesce: key })
      }
    />
  );
}

/** Lautstärke vor dem Stummschalten */
let lastVol = 1;
const ZOOMS = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 4];

export function Transport() {
  const playing = useTransport((s) => s.playing);
  const loop = useTransport((s) => s.loop);
  const rate = useTransport((s) => s.rate);
  const vol = useTransport((s) => s.masterVolume);
  const safe = useUI((s) => s.safeMargins);
  const zoom = useUI((s) => s.monitorZoom);
  const external = useProgramWindow((s) => !!s.win);
  const fps = useProject((s) => s.project.fps);
  const duration = useProject((s) => projectDuration(s.project));
  const marked = useProject((s) => {
    const r = rangeOf(s.project, projectDuration(s.project));
    return r ? r.b - r.a : null;
  });
  return (
    <>
      <div className="mon-tc">
        <TimecodeField place="program" />
        {playing && rate !== 1 && <span className="rate-badge mono">{rate < 0 ? '◀' : '▶'} {Math.abs(rate)}×</span>}
        <span className="spacer" />
        <span className="mon-opts">
          <select className="mon-zoom" aria-label="Zoomstufe" title="Zoomstufe des Programmmonitors" value={zoom} onChange={(e) => useUI.getState().set({ monitorZoom: Number(e.target.value) })}>
            {ZOOMS.map((z) => <option key={z} value={z}>{z ? `${z * 100} %` : 'Einpassen'}</option>)}
          </select>
          <CmdButton id="transport.loop" icon="loop" on={loop} title="Schleife (zwischen In und Out, wenn der Playhead darin läuft)" />
          <CmdButton id="view.safeMargins" opt icon="safe" on={safe} />
          <CmdButton id="view.fullscreen" icon="fit" title={external ? 'Eigenes Programmfenster im Vollbild' : undefined} />
          <CmdButton id="view.programWindow" icon="popout" on={external} title={external ? 'Eigenes Programmfenster schliessen' : 'Programm zusätzlich in einem eigenen Fenster öffnen, z. B. auf dem zweiten Monitor'} />
          <button className="icon-btn" aria-pressed={vol === 0} title="Abhören stumm schalten (wirkt nicht auf den Export)" onClick={() => {
            const t = useTransport.getState();
            if (vol > 0) lastVol = vol;
            t.setMasterVolume(vol > 0 ? 0 : lastVol);
          }}>
            <Icon name={vol === 0 ? 'volumeOff' : 'volume'} />
          </button>
          <input type="range" className="vol" min={0} max={1} step={0.01} value={vol} onChange={(e) => useTransport.getState().setMasterVolume(parseFloat(e.target.value))} title="Abhörlautstärke (wirkt nicht auf den Export)" />
        </span>
        <span className="mono dim" title={marked !== null ? `Dauer In–Out (Sequenz: ${framesToTimecode(duration, fps)})` : 'Dauer der Sequenz'}>{framesToTimecode(marked ?? duration, fps)}</span>
      </div>
      <ProgramBar />
      <div className="transport">
        <CmdButton id="marker.add" icon="marker" title="Marke setzen" />
        <CmdButton id="mark.in" icon="markIn" />
        <CmdButton id="mark.out" icon="markOut" />
        <CmdButton id="mark.goIn" opt icon="goIn" />
        <CmdButton id="transport.frameBack" icon="stepBack" />
        <button className="icon-btn play" title="Wiedergabe/Stopp (Leertaste)" onClick={() => engine.toggle()}>
          <Icon name={playing ? 'pause' : 'play'} size={18} />
        </button>
        <CmdButton id="transport.frameForward" icon="stepFwd" />
        <CmdButton id="mark.goOut" opt icon="goOut" />
        <CmdButton id="seq.lift" opt icon="lift" />
        <CmdButton id="seq.extract" opt icon="extract" />
        <CmdButton id="project.exportFrame" opt icon="camera" />
      </div>
    </>
  );
}
