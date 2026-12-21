import { useRef } from 'react';
import { BEZIER_Y_MAX, BEZIER_Y_MIN, DEFAULT_BEZIER, EASE_PRESETS, clampBezier, interpolationOf, presetIdOf, sampleCurve, specFromPreset } from '../model/keyframes';
import type { BezierPoints, Keyframe } from '../model/types';

const W = 200;
const H = 150;
const PAD = 14;
// y-Bereich der Darstellung: Platz für Überschwingen über 0…1
const Y0 = -0.5;
const Y1 = 1.5;
const sx = (x: number) => PAD + x * (W - 2 * PAD);
const sy = (y: number) => H - PAD - ((y - Y0) / (Y1 - Y0)) * (H - 2 * PAD);
const ix = (px: number) => (px - PAD) / (W - 2 * PAD);
const iy = (py: number) => Y0 + ((H - PAD - py) / (H - 2 * PAD)) * (Y1 - Y0);

export interface CurveChange {
  interpolation: 'linear' | 'hold' | 'bezier';
  bezier?: BezierPoints;
}

/** Kompakter Bézier-Editor für das Segment ab `kf`: zwei ziehbare Kontrollpunkte, Presets, Raster, Referenzdiagonale. */
export function CurveEditor({ kf, onChange }: { kf: Keyframe; onChange: (c: CurveChange, final: boolean) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<0 | 1 | null>(null);
  const it = interpolationOf(kf);
  const bez = clampBezier(kf.bezier ?? DEFAULT_BEZIER);
  const preset = presetIdOf(kf);
  const pts = sampleCurve(kf, 64);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
  // Kontrollpunkte sind nur bei Bézier-Kurven aktiv; bei anderen Kurven startet das Ziehen eine Bézier-Kurve
  const shown: BezierPoints = it === 'bezier' ? bez : it === 'hold' ? [0, 0, 0, 0] : it === 'smooth' ? [0.42, 0, 0.58, 1] : [0.33, 0.33, 0.67, 0.67];

  const move = (e: React.PointerEvent) => {
    if (drag.current === null || !svg.current) return;
    const r = svg.current.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const py = ((e.clientY - r.top) / r.height) * H;
    const next: BezierPoints = [...shown];
    const i = drag.current * 2;
    next[i] = ix(px);
    next[i + 1] = Math.min(BEZIER_Y_MAX, Math.max(BEZIER_Y_MIN, iy(py)));
    onChange({ interpolation: 'bezier', bezier: clampBezier(next) }, false);
  };
  const end = (e: React.PointerEvent) => {
    if (drag.current === null) return;
    drag.current = null;
    (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
  };
  const handle = (i: 0 | 1) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      drag.current = i;
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    },
    onPointerMove: move,
    onPointerUp: end,
    onPointerCancel: end,
  });
  const grid = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="curve-editor">
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} className="curve-svg" role="img" aria-label="Bézier-Kurve">
        {grid.map((g) => (
          <g key={g}>
            <line x1={sx(g)} y1={sy(Y0)} x2={sx(g)} y2={sy(Y1)} className="grid" />
            <line x1={sx(0)} y1={sy(g)} x2={sx(1)} y2={sy(g)} className="grid" />
          </g>
        ))}
        <rect x={sx(0)} y={sy(1)} width={sx(1) - sx(0)} height={sy(0) - sy(1)} className="unit-box" />
        <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(1)} className="diag" />
        {it === 'bezier' && (
          <>
            <line x1={sx(0)} y1={sy(0)} x2={sx(shown[0])} y2={sy(shown[1])} className="arm" />
            <line x1={sx(1)} y1={sy(1)} x2={sx(shown[2])} y2={sy(shown[3])} className="arm" />
          </>
        )}
        <path d={path} className="curve" />
        {it === 'bezier' && (
          <>
            <circle cx={sx(shown[0])} cy={sy(shown[1])} r={6} className="knob" {...handle(0)}>
              <title>P1</title>
            </circle>
            <circle cx={sx(shown[2])} cy={sy(shown[3])} r={6} className="knob" {...handle(1)}>
              <title>P2</title>
            </circle>
          </>
        )}
        <circle cx={sx(0)} cy={sy(0)} r={3} className="end" />
        <circle cx={sx(1)} cy={sy(1)} r={3} className="end" />
      </svg>
      <div className="curve-presets">
        {EASE_PRESETS.map((p) => (
          <button key={p.id} className={`btn small ${preset === p.id ? 'primary' : ''}`} title={p.label} onClick={() => onChange({ interpolation: specFromPreset(p).interpolation, bezier: p.bezier }, true)}>
            {p.label}
          </button>
        ))}
        {it !== 'bezier' && it !== 'hold' && (
          <button className="btn small" title="Als frei einstellbare Bézier-Kurve bearbeiten" onClick={() => onChange({ interpolation: 'bezier', bezier: [...shown] as BezierPoints }, true)}>
            Bézier
          </button>
        )}
      </div>
      {it === 'bezier' && (
        <p className="hint mono">
          cubic-bezier({bez.map((n) => +n.toFixed(2)).join(', ')})
        </p>
      )}
      {it === 'hold' && <p className="hint">Hold: der Wert springt am nächsten Keyframe.</p>}
      {it === 'smooth' && <p className="hint">Ältere Kurve (Smoothstep). Ein Preset oder «Bézier» ersetzt sie.</p>}
    </div>
  );
}
