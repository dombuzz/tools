/**
 * Pegelautomation einer Tonspur: eine Linie über die ganze Spur, unabhängig von den Clips. Gezeichnet wird nur der sichtbare Teil.
 * Das Verhalten (ziehen, Strg+Klick, Doppelklick, Menü) steckt in input.ts und liest die `data-`Attribute.
 */
import { isAutomated } from '../../model/audioMix';
import type { Track } from '../../model/types';
import type { ViewRange } from './ClipView';
import { TRACK_LINE as L, curvePath, curvePoints } from './lines';

export function TrackLine({ track, ppf, h, view }: { track: Track; ppf: number; h: number; view: ViewRange }) {
  const kfs = track.gainKeyframes ?? [];
  const from = Math.max(0, view.a);
  const w = Math.max(1, (view.b - from) * ppf);
  const y = (v: number) => (1 - L.toH(v)) * h;
  const d = curvePath(curvePoints(kfs, track.gain, from, view.b, { ppf }), ppf, y, from);
  return (
    <svg className="gain-line track-line" width={w} height={h} style={{ left: from * ppf }} data-track-line={track.id}>
      <path d={d} className="hit" data-part="tline">
        <title>{`${L.label} ${isAutomated(track) ? 'mit Automation' : L.fmt(track.gain)} – ziehen ändert, Strg+Klick setzt einen Keyframe`}</title>
      </path>
      <path d={d} className="line" />
      {kfs.map((k, i) => {
        const x = (k.t - from) * ppf;
        if (x < -10 || x > w + 10) return null;
        return (
          <rect key={i} data-part="tkf" data-kf={i} x={x - 4.5} y={y(k.v) - 4.5} width={9} height={9} rx={4.5}>
            <title>{`${L.fmt(k.v)} – ziehen, Doppelklick löscht, Rechtsklick: Verlauf`}</title>
          </rect>
        );
      })}
    </svg>
  );
}
