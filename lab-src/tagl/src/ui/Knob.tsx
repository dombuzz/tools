/** Drehregler des Mixers: senkrecht ziehen, Umschalt = fein, Doppelklick = zurücksetzen */
import { useRef } from 'react';

export interface KnobSpec<K> {
  k: K;
  label: string;
  title: string;
  log?: boolean;
  format?: (v: number) => string;
}
export const db1 = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
export const ms = (s: number) => `${s < 0.01 ? (s * 1000).toFixed(1) : Math.round(s * 1000)} ms`;
export const percent = (v: number) => `${Math.round(v * 100)} %`;

export function Knob({ label, value, min, max, center = 0, log = false, unit, decimals = 1, format, onChange, onReset, title }: {
  label: string; value: number; min: number; max: number; center?: number; unit?: string; decimals?: number; format?: (v: number) => string;
  /** gleiche Wege = gleiche Verhältnisse (Zeiten, Ratio) */
  log?: boolean;
  onChange: (v: number) => void; onReset: () => void; title?: string;
}) {
  /** Reglerstellung 0…1 */
  const pos = (v: number) => (log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min));
  const at = (p: number) => {
    const t = Math.min(1, Math.max(0, p));
    return log ? min * (max / min) ** t : min + t * (max - min);
  };
  const drag = useRef<{ y: number; p: number } | null>(null);
  const ang = (v: number) => -135 + pos(v) * 270;
  const pt = (a: number, r: number) => [16 + r * Math.sin((a * Math.PI) / 180), 16 - r * Math.cos((a * Math.PI) / 180)];
  const [x0, y0] = pt(ang(center), 12);
  const [x1, y1] = pt(ang(value), 12);
  const [nx, ny] = pt(ang(value), 7);
  const sweep = ang(value) >= ang(center);
  const large = Math.abs(ang(value) - ang(center)) > 180 ? 1 : 0;
  const text = format ? format(value) : `${value > 0 && min < 0 ? '+' : ''}${value.toFixed(decimals)}${unit ?? ''}`;
  return (
    <div className="knob" title={title ?? `${label}: ${text} (Doppelklick: zurücksetzen, Umschalt: fein)`}>
      <svg
        width="32" height="32" viewBox="0 0 32 32" role="slider" tabIndex={0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={text}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, p: pos(value) }; }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          onChange(at(drag.current.p + (drag.current.y - e.clientY) / (e.shiftKey ? 600 : 120)));
        }}
        onPointerUp={() => (drag.current = null)}
        onDoubleClick={onReset}
        onKeyDown={(e) => {
          const st = 1 / (e.shiftKey ? 200 : 40);
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); onChange(at(pos(value) + st)); }
          if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); onChange(at(pos(value) - st)); }
          if (e.key === 'Home' || e.key === 'Delete') onReset();
        }}
      >
        <path d={`M ${pt(-135, 12)} A 12 12 0 1 1 ${pt(135, 12)}`} className="k-track" />
        {Math.abs(value - center) > 1e-6 && <path d={`M ${x0} ${y0} A 12 12 0 ${large} ${sweep ? 1 : 0} ${x1} ${y1}`} className="k-val" />}
        <line x1="16" y1="16" x2={nx} y2={ny} className="k-needle" />
      </svg>
      <span className="k-label">{label}</span>
      <span className="k-text">{text}</span>
    </div>
  );
}
