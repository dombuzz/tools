/** Suchleiste unter Quell- und Programmmonitor: Playhead, In/Out-Bereich (ziehbar), Marken. */
import { useRef } from 'react';
import { markerHex } from '../model/markers';
import type { Marker } from '../model/types';

interface Props {
  total: number;
  frame: number;
  inF: number | null;
  outF: number | null;
  markers?: Marker[];
  disabled?: boolean;
  onScrub: (f: number, phase: 'start' | 'move' | 'end') => void;
  /** In/Out verschieben (Out exklusiv); `key` bleibt während eines Zugs gleich (ein Undo-Schritt) */
  onRange: (a: number | null, b: number | null, key: string) => void;
}

export function MonitorBar({ total, frame, inF, outF, markers, disabled, onScrub, onRange }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const n = Math.max(1, total);
  const pct = (f: number) => `${(Math.max(0, Math.min(n, f)) / n) * 100}%`;

  const down = (e: React.PointerEvent) => {
    if (disabled || e.button !== 0) return;
    const el = ref.current!;
    const r = el.getBoundingClientRect();
    const at = (x: number) => Math.max(0, Math.min(n - 1, Math.floor(((x - r.left) / r.width) * n)));
    const what = (e.target as HTMLElement).dataset.h as 'in' | 'out' | 'body' | undefined;
    const x0 = e.clientX;
    const key = `drag:io:${Date.now()}`;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      if (!what) return onScrub(at(ev.clientX), 'move');
      const d = Math.round(((ev.clientX - x0) / r.width) * n);
      let a = inF;
      let b = outF;
      if (what !== 'out' && a !== null) a = Math.max(0, Math.min(n - 1, a + d));
      if (what !== 'in' && b !== null) b = Math.max(1, Math.min(n, b + d));
      if (what === 'body' && inF !== null && outF !== null) {
        const dd = Math.max(-inF, Math.min(n - outF, d));
        a = inF + dd;
        b = outF + dd;
      }
      if (a !== null && b !== null && b <= a) return;
      onRange(a, b, key);
    };
    const up = () => {
      el.onpointermove = el.onpointerup = el.onpointercancel = null;
      if (!what) onScrub(-1, 'end');
    };
    el.onpointermove = move;
    el.onpointerup = el.onpointercancel = up;
    if (!what) {
      onScrub(at(e.clientX), 'start');
      onScrub(at(e.clientX), 'move');
    }
  };

  const marked = inF !== null || outF !== null;
  return (
    <div className={`mon-bar${disabled ? ' off' : ''}`} ref={ref} onPointerDown={down}>
      {marked && (
        <div className="mb-range" data-h={inF !== null && outF !== null ? 'body' : undefined} style={{ left: pct(inF ?? 0), right: `calc(100% - ${pct(outF ?? n)})` }}>
          {inF !== null && <i className="in" data-h="in" title="In ziehen" />}
          {outF !== null && <i className="out" data-h="out" title="Out ziehen" />}
        </div>
      )}
      {markers?.map((m) => <span key={m.id} className="mb-marker" style={{ left: pct(m.frame), background: markerHex(m) }} title={m.name || 'Marke'} />)}
      {!disabled && <div className="mb-head" style={{ left: pct(frame) }} />}
    </div>
  );
}
