import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { engine } from '../engine/playback';
import { nudgeSelection, trimSelected } from '../store/editing';
import { useTransport } from '../store/transportStore';
import { useProject } from '../store/projectStore';
import { useSourceViewer } from '../store/sourceViewerStore';
import { useUI } from '../store/uiStore';
import { sourcePlayer } from '../engine/sourcePlayer';
import { framesToTimecode, parseTimecodeInput } from '../model/timecode';

type Place = 'timeline' | 'program' | 'source';

/** Playhead-Position der Sequenz; anklicken und Timecode, Frames oder einen Versatz (+12, −100) eingeben */
export function TimecodeField({ place }: { place: 'timeline' | 'program' }) {
  return <Field place={place} frame={useTransport((s) => s.frame)} label="Playhead-Position" seek={(f) => engine.seek(f)} />;
}
/** Position im Quellmonitor */
export function SourceTimecode() {
  return <Field place="source" frame={useSourceViewer((s) => s.currentFrame)} label="Position in der Quelle" seek={(f) => sourcePlayer.seekFrame(f)} />;
}

function Field({ place, frame, label, seek }: { place: Place; frame: number; label: string; seek: (f: number) => void }) {
  const fps = useProject((s) => s.project.fps);
  const [text, setText] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  /** Eingabe wurde durch Tippen einer Ziffer begonnen (shortcuts.ts), nicht durch Anklicken */
  const typed = useRef(false);
  const entry = useUI((s) => (s.tcEntry !== null && place === (s.focus === 'source' || s.focus === 'program' ? s.focus : 'timeline') ? s.tcEntry : null));
  useLayoutEffect(() => {
    if (entry === null) return;
    typed.current = true;
    setText(entry);
    ref.current?.focus();
    useUI.setState({ tcEntry: null });
  }, [entry]);
  useEffect(() => setText((t) => (typed.current ? t : null)), [frame]);

  const commit = () => {
    if (text === null) return;
    const ui = useUI.getState();
    const rel = /^\s*[+\-−]/.test(text);
    if (typed.current && rel && place === 'timeline' && (ui.edges || ui.selection.length)) {
      // wie in Premiere: + / − und Zahl verschiebt die gewählten Clips bzw. den Schnittpunkt
      const big = 1e7;
      const d = (parseTimecodeInput(text, fps, big) ?? big) - big;
      if (d) ui.edges ? trimSelected(d) : nudgeSelection(d);
    } else {
      const f = parseTimecodeInput(text, fps, frame);
      if (f !== null) seek(f);
    }
    setText(null);
  };
  return (
    <input
      ref={ref}
      className="timecode"
      value={text ?? framesToTimecode(frame, fps)}
      aria-label={label}
      onFocus={(e) => !typed.current && e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (typed.current) setText(null);
        else commit();
        typed.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        else if (e.key === 'Escape') setText(null);
        if (e.key === 'Enter' || e.key === 'Escape') {
          const el = e.currentTarget;
          setTimeout(() => el.blur(), 0); // nach dem Zurücksetzen, damit nichts zweimal gilt
        }
        e.stopPropagation();
      }}
      title="Position – anklicken oder einfach Ziffern tippen: 12:05 = 12 s 5 Frames, 1205 ebenso, +10 oder −10 = Frames ab hier"
    />
  );
}
