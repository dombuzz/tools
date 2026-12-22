/**
 * Übergänge auf einer Spur. Überblendungen am Schnitt liegen als Kasten auf dem Schnitt, Fades als Keil am Clip-Rand.
 * Klick wählt den Übergang (Entf löscht, Inspector zeigt die Einstellungen), Ziehen am Rand ändert die Dauer; das
 * Verhalten steckt in input.ts und liest die `data-`Attribute.
 */
import type { ReactElement } from 'react';
import type { Clip, Project, Transition } from '../../model/types';
import { headFrames } from '../../model/transitions';
import { clipEnd } from '../../model/ops';

interface Props {
  /** Clips der Spur, nach Anfang sortiert */
  clips: Clip[];
  project: Project;
  ppf: number;
  height: number;
  selected: { clipId: string; side: 'in' | 'out' } | null;
}

const LABEL: Record<Transition['kind'], string> = { fade: 'Blende', dissolve: 'Überblendung', dipToBlack: 'Über Schwarz' };

function Mark({ id, side, t, left, width, paired, height, on, fps }: { id: string; side: 'in' | 'out'; t: Transition; left: number; width: number; paired: boolean; height: number; on: boolean; fps: number }) {
  const w = Math.max(6, width);
  return (
    <div
      className={`tr-mark tr-${t.kind} ${paired ? 'paired' : `edge edge-${side}`}${on ? ' on' : ''}`}
      data-tr={`${id}:${side}`}
      data-paired={paired ? 1 : 0}
      style={{ left, width: w, height }}
      title={`${LABEL[t.kind]} · ${t.duration} Frames (${(t.duration / fps).toFixed(2).replace('.', ',')} s)`}
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        {t.kind === 'dissolve' && <path d="M0 100 L100 0" />}
        {t.kind === 'dipToBlack' && paired && <path d="M0 0 L50 100 L100 0 Z M0 100 L50 0 L100 100 Z" className="dip" />}
        {(t.kind === 'fade' || (t.kind === 'dipToBlack' && !paired)) && <path d={side === 'in' ? 'M0 100 L100 0 L0 0 Z' : 'M100 100 L0 0 L100 0 Z'} className="wedge" />}
      </svg>
      {w > 50 && height > 24 && <span className="tr-name">{LABEL[t.kind]}</span>}
      {(paired || side === 'out') && <div className="tr-handle l" data-part="trh" />}
      {(paired || side === 'in') && <div className="tr-handle r" data-part="trh" />}
    </div>
  );
}

export function TransitionMarks({ clips, project, ppf, height, selected }: Props) {
  const marks: ReactElement[] = [];
  const isOn = (id: string, side: 'in' | 'out') => selected?.clipId === id && selected.side === side;
  clips.forEach((c, i) => {
    const prev = clips[i - 1] && clipEnd(clips[i - 1]) === c.start ? clips[i - 1] : undefined;
    const next = clips[i + 1] && clips[i + 1].start === clipEnd(c) ? clips[i + 1] : undefined;
    const paired = (t: Transition) => t.kind === 'dissolve' || t.kind === 'dipToBlack';
    const tin = c.transitionIn;
    if (tin) {
      const pair = paired(tin) && !!prev;
      const len = pair ? tin.duration : Math.min(tin.duration, c.duration);
      marks.push(<Mark key={`${c.id}:in`} id={c.id} side="in" t={tin} paired={pair} left={(c.start - (pair ? headFrames(tin.duration) : 0)) * ppf} width={len * ppf} height={height} on={isOn(c.id, 'in')} fps={project.fps} />);
    }
    const tout = c.transitionOut;
    // gepaarte Übergänge zeichnet der rechte Clip; hier nur Rand-Übergänge
    if (tout && !(paired(tout) && next?.transitionIn)) {
      const d = Math.min(tout.duration, c.duration);
      marks.push(<Mark key={`${c.id}:out`} id={c.id} side="out" t={tout} paired={false} left={(clipEnd(c) - d) * ppf} width={d * ppf} height={height} on={isOn(c.id, 'out')} fps={project.fps} />);
    }
  });
  return <>{marks}</>;
}
