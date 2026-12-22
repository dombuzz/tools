import { useEffect, useState } from 'react';
import { engine } from '../engine/playback';
import { useTransport } from '../store/transportStore';
import { useProject } from '../store/projectStore';
import { useSourceViewer } from '../store/sourceViewerStore';
import { sourcePlayer } from '../engine/sourcePlayer';
import { framesToTimecode, parseTimecodeInput } from '../model/timecode';

/** Playhead-Position der Sequenz; anklicken und Timecode, Frames oder einen Versatz (+12, −100) eingeben */
export function TimecodeField() {
  return <Field frame={useTransport((s) => s.frame)} label="Playhead-Position" seek={(f) => engine.seek(f)} />;
}
/** Position im Quellmonitor */
export function SourceTimecode() {
  return <Field frame={useSourceViewer((s) => s.currentFrame)} label="Position in der Quelle" seek={(f) => sourcePlayer.seekFrame(f)} />;
}

function Field({ frame, label, seek }: { frame: number; label: string; seek: (f: number) => void }) {
  const fps = useProject((s) => s.project.fps);
  const [text, setText] = useState<string | null>(null);
  useEffect(() => setText(null), [frame]);
  const commit = () => {
    if (text === null) return;
    const f = parseTimecodeInput(text, fps, frame);
    if (f !== null) seek(f);
    setText(null);
  };
  return (
    <input
      className="timecode"
      value={text ?? framesToTimecode(frame, fps)}
      aria-label={label}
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
      title="Position – anklicken und eingeben: 12:05 = 12 s 5 Frames, 1205 ebenso, +10 oder −10 = Frames ab hier"
    />
  );
}
