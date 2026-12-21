import { useEffect, useState } from 'react';
import { engine } from '../engine/playback';
import { useTransport } from '../store/transportStore';
import { useProject } from '../store/projectStore';
import { framesToTimecode, parseTimecode } from '../model/timecode';
import { projectDuration } from '../model/ops';
import { Icon } from './Icon';

function TimecodeField() {
  const frame = useTransport((s) => s.frame);
  const fps = useProject((s) => s.project.fps);
  const [text, setText] = useState<string | null>(null);
  useEffect(() => setText(null), [frame]);
  const commit = () => {
    if (text === null) return;
    const f = parseTimecode(text, fps);
    if (f !== null) engine.seek(f);
    setText(null);
  };
  return (
    <input
      className="timecode"
      value={text ?? framesToTimecode(frame, fps)}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setText(null);
          (e.target as HTMLInputElement).blur();
        }
        e.stopPropagation();
      }}
      title="Timecode (HH:MM:SS:FF) – anklicken und eingeben, um zu springen"
    />
  );
}

export function Transport() {
  const playing = useTransport((s) => s.playing);
  const loop = useTransport((s) => s.loop);
  const rate = useTransport((s) => s.rate);
  const follow = useTransport((s) => s.follow);
  const scrubAudio = useTransport((s) => s.scrubAudio);
  const vol = useTransport((s) => s.masterVolume);
  const fps = useProject((s) => s.project.fps);
  const duration = useProject((s) => projectDuration(s.project));
  return (
    <div className="transport">
      <TimecodeField />
      <span className="mono dim">/ {framesToTimecode(duration, fps)}</span>
      <div className="spacer" />
      <button className="icon-btn" title="Zum Anfang (Pos1)" onClick={() => engine.seek(0)}>
        <Icon name="toStart" />
      </button>
      <button className="icon-btn" title="Ein Frame zurück (←)" onClick={() => engine.step(-1)}>
        <Icon name="stepBack" />
      </button>
      <button className="icon-btn play" title="Wiedergabe / Pause (Leertaste)" onClick={() => engine.toggle()}>
        <Icon name={playing ? 'pause' : 'play'} size={18} />
      </button>
      <button className="icon-btn" title="Ein Frame vor (→)" onClick={() => engine.step(1)}>
        <Icon name="stepFwd" />
      </button>
      <button className="icon-btn" title="Zum Ende (Ende)" onClick={() => engine.seek(duration)}>
        <Icon name="toEnd" />
      </button>
      <button className={`icon-btn ${loop ? 'active' : ''}`} title="Schleife (Umschalt+L)" onClick={() => useTransport.getState().toggleLoop()}>
        <Icon name="loop" />
      </button>
      {playing && rate !== 1 && <span className="rate-badge mono">{rate < 0 ? '◀' : '▶'} {Math.abs(rate)}x</span>}
      <button className={`btn small ${follow ? 'active' : ''}`} title="Timeline folgt dem Playhead (F)" onClick={() => useTransport.getState().toggleFollow()}>
        Folgen
      </button>
      <button className={`btn small ${scrubAudio ? 'active' : ''}`} title="Beim Scrubben kurze Tonschnipsel abspielen (sonst stumm)" onClick={() => useTransport.getState().toggleScrubAudio()}>
        Scrub-Ton
      </button>
      <div className="spacer" />
      <Icon name={vol === 0 ? 'volumeOff' : 'volume'} />
      <input type="range" className="vol" min={0} max={1} step={0.01} value={vol} onChange={(e) => useTransport.getState().setMasterVolume(parseFloat(e.target.value))} title="Monitor-Lautstärke" />
    </div>
  );
}
