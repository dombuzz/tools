/**
 * Übergänge in der Timeline sichtbar machen und per Ziehen einstellbar.
 *
 *  - Cross-Dissolve / „Über Schwarz“ am Schnitt: Kasten, zentriert auf den Schnitt, mit gekreuzten Diagonalen
 *    (Dissolve) bzw. zwei gegenläufigen Dreiecken (Dip). Der Griff am rechten Rand verändert die Dauer symmetrisch
 *    um den Schnitt.
 *  - Fade am Clip-Rand (oder Dip ohne Nachbar): schräge Eck-Dreiecke am Clip-Anfang/-Ende. Der Griff an der
 *    Innenkante verändert die Dauer.
 * Klick auf eine Marke wählt den betroffenen Clip (Inspector zeigt die Einstellungen).
 */
import type { ReactElement } from 'react';
import type { Clip, Project, Transition } from '../../model/types';
import { buildAdjacency, headFrames, prevOf } from '../../model/transitions';
import { clipEnd } from '../../model/ops';
import { useUI } from '../../store/uiStore';
import { setClipTransition } from '../../store/actions';

interface Props {
  clips: Clip[];
  project: Project;
  ppf: number;
  height: number;
  /** Timeline-Frame (mit Nachkommastellen) unter einer Bildschirm-X-Koordinate */
  frameAt: (clientX: number) => number;
}

const LABEL: Record<Transition['kind'], string> = {
  fade: 'Fade',
  dissolve: 'Cross-Dissolve',
  dipToBlack: 'Über Schwarz',
};

function Mark(props: {
  clip: Clip;
  side: 'in' | 'out';
  t: Transition;
  left: number;
  width: number;
  paired: boolean;
  /** Timeline-Frame des Schnitts (nur gepaart) bzw. des Clip-Randes */
  anchor: number;
  height: number;
  frameAt: Props['frameAt'];
}) {
  const { clip, side, t, left, width, paired, anchor, height, frameAt } = props;
  const w = Math.max(6, width);

  const drag = (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    useUI.getState().select([clip.id]);
    const move = (ev: PointerEvent) => {
      const f = frameAt(ev.clientX);
      // gepaart: symmetrisch um den Schnitt; am Rand: Abstand zum Clip-Rand
      const d = paired ? 2 * Math.abs(f - anchor) : side === 'in' ? f - anchor : anchor - f;
      setClipTransition(clip.id, side, { kind: t.kind, duration: Math.max(1, Math.round(d)) }, `trd:${clip.id}:${side}`);
    };
    const up = (ev: PointerEvent) => {
      el.releasePointerCapture(ev.pointerId);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  return (
    <div
      className={`tr-mark tr-${t.kind} ${paired ? 'paired' : `edge edge-${side}`}`}
      style={{ left, width: w, top: 4, height }}
      title={`${LABEL[t.kind]} · ${t.duration} Frames${paired ? '' : side === 'in' ? ' (Clip-Anfang)' : ' (Clip-Ende)'} – ziehen am Griff ändert die Dauer`}
      onPointerDown={(e) => {
        e.stopPropagation();
        useUI.getState().select([clip.id]);
      }}
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        {t.kind === 'dissolve' && (
          <>
            <path d="M0 100 L100 0" />
            <path d="M0 0 L100 100" />
          </>
        )}
        {t.kind === 'dipToBlack' && paired && <path d="M0 0 L50 100 L100 0 Z M0 100 L50 0 L100 100 Z" className="dip" />}
        {(t.kind === 'fade' || (t.kind === 'dipToBlack' && !paired)) && (
          <path d={side === 'in' ? 'M0 100 L100 0 L0 0 Z' : 'M100 100 L0 0 L100 0 Z'} className="wedge" />
        )}
      </svg>
      <div
        className="tr-handle"
        style={!paired && side === 'out' ? { left: 0, right: 'auto' } : undefined}
        onPointerDown={drag}
      />
    </div>
  );
}

export function TransitionMarks({ clips, project, ppf, height, frameAt }: Props) {
  const idx = buildAdjacency(project);
  const marks: ReactElement[] = [];
  for (const c of clips) {
    const tin = c.transitionIn;
    if (tin) {
      const paired = (tin.kind === 'dissolve' || tin.kind === 'dipToBlack') && !!prevOf(idx, c);
      if (paired) {
        const left = (c.start - headFrames(tin.duration)) * ppf;
        marks.push(
          <Mark key={`${c.id}:in`} clip={c} side="in" t={tin} paired left={left} width={tin.duration * ppf} anchor={c.start} height={height} frameAt={frameAt} />,
        );
      } else {
        const d = Math.min(tin.duration, c.duration);
        marks.push(
          <Mark key={`${c.id}:in`} clip={c} side="in" t={tin} paired={false} left={c.start * ppf} width={d * ppf} anchor={c.start} height={height} frameAt={frameAt} />,
        );
      }
    }
    const tout = c.transitionOut;
    // gepaarte Übergänge zeichnet der rechte Clip (transitionIn); hier nur Rand-Übergänge
    if (tout && !((tout.kind === 'dissolve' || tout.kind === 'dipToBlack') && clips.some((o) => o.start === clipEnd(c) && o.transitionIn))) {
      const d = Math.min(tout.duration, c.duration);
      marks.push(
        <Mark key={`${c.id}:out`} clip={c} side="out" t={tout} paired={false} left={(clipEnd(c) - d) * ppf} width={d * ppf} anchor={clipEnd(c)} height={height} frameAt={frameAt} />,
      );
    }
  }
  return <>{marks}</>;
}
