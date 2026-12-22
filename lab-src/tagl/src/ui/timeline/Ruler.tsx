/** Zeitlineal mit In/Out-Bereich, Marken und Playhead. Mausverhalten: input.ts (data-zone="ruler"). */
import { useEffect, useRef } from 'react';
import { markerHex } from '../../model/markers';
import { projectDuration } from '../../model/ops';
import { framesToTimecode } from '../../model/timecode';
import { useProject } from '../../store/projectStore';
import { useTransport } from '../../store/transportStore';
import { useUI } from '../../store/uiStore';
import { HEADER_W, RULER_H } from './constants';

const STEPS_S = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

function RulerCanvas({ scrollRef, width, fps }: { scrollRef: React.RefObject<HTMLDivElement | null>; width: number; fps: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const ppf = useUI((s) => s.pxPerFrame);
  useEffect(() => {
    const sc = scrollRef.current;
    const cv = ref.current;
    if (!sc || !cv) return;
    let raf = 0;
    const draw = () => {
      raf = 0;
      const css = getComputedStyle(document.documentElement);
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(10, width);
      if (cv.width !== Math.floor(w * dpr) || cv.height !== RULER_H * dpr) {
        cv.width = Math.floor(w * dpr);
        cv.height = RULER_H * dpr;
      }
      const ctx = cv.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, RULER_H);
      const left = sc.scrollLeft;
      const candidates = [1, 2, 5, 10, ...STEPS_S.map((s) => Math.round(s * fps))].filter((v, i, a) => v > 0 && a.indexOf(v) === i).sort((a, b) => a - b);
      const step = candidates.find((s) => s * ppf >= 96) ?? candidates[candidates.length - 1];
      const sub = step * ppf >= 60 ? 5 : (step * ppf) / 4 >= 8 ? 4 : 1;
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textBaseline = 'top';
      const major = css.getPropertyValue('--dim').trim() || '#8a93a8';
      const minor = css.getPropertyValue('--line-2').trim() || '#343b4d';
      for (let f = Math.floor(left / ppf / step) * step; f * ppf - left < w; f += step) {
        const x = Math.round(f * ppf - left) + 0.5;
        ctx.strokeStyle = minor;
        ctx.beginPath();
        ctx.moveTo(x, 4);
        ctx.lineTo(x, 22);
        ctx.stroke();
        ctx.fillStyle = major;
        const tc = framesToTimecode(f, fps);
        ctx.fillText(step < fps ? tc : tc.slice(0, 8), x + 4, 3);
        if (sub > 1) {
          for (let k = 1; k < sub; k++) {
            const sx = Math.round((f + (step * k) / sub) * ppf - left) + 0.5;
            ctx.beginPath();
            ctx.moveTo(sx, 17);
            ctx.lineTo(sx, 22);
            ctx.stroke();
          }
        }
      }
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    schedule();
    sc.addEventListener('scroll', schedule, { passive: true });
    const mo = new MutationObserver(schedule); // Hell/Dunkel gewechselt
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-scheme'] });
    return () => {
      sc.removeEventListener('scroll', schedule);
      mo.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scrollRef, ppf, width, fps]);
  return <canvas ref={ref} className="ruler-canvas" style={{ width, height: RULER_H, left: HEADER_W }} />;
}

function PlayheadHead() {
  const f = useTransport((s) => s.frame);
  const ppf = useUI((s) => s.pxPerFrame);
  return <div className="playhead-head" style={{ left: f * ppf }} />;
}

export function Ruler({ scrollRef, width }: { scrollRef: React.RefObject<HTMLDivElement | null>; width: number }) {
  const ppf = useUI((s) => s.pxPerFrame);
  const fps = useProject((s) => s.project.fps);
  const markers = useProject((s) => s.project.markers);
  const inP = useProject((s) => s.project.inPoint);
  const outP = useProject((s) => s.project.outPoint);
  const end = useProject((s) => projectDuration(s.project));
  const a = inP ?? 0;
  const b = outP ?? Math.max(end, a + 1);
  const marked = inP !== undefined || outP !== undefined;
  return (
    <div className="ruler" data-zone="ruler" style={{ gridColumn: 2, gridRow: 1, height: RULER_H }}>
      <RulerCanvas scrollRef={scrollRef} width={width} fps={fps} />
      {marked && b > a && (
        <div className="io-range" style={{ left: a * ppf, width: (b - a) * ppf }} data-inout={inP !== undefined && outP !== undefined ? 'body' : undefined} title={`In–Out: ${framesToTimecode(b - a, fps)}`}>
          {inP !== undefined && <i className="io in" data-inout="in" title={`In ${framesToTimecode(a, fps)}`} />}
          {outP !== undefined && <i className="io out" data-inout="out" title={`Out ${framesToTimecode(b - 1, fps)}`} />}
        </div>
      )}
      {markers?.map((m) => (
        <div key={m.id} className="marker" data-marker={m.id} style={{ left: m.frame * ppf, ['--mc' as string]: markerHex(m) }} title={`${m.name || 'Marke'} · ${framesToTimecode(m.frame, fps)}${m.note ? `\n${m.note}` : ''}`}>
          <i />
          {m.name && <span>{m.name}</span>}
        </div>
      ))}
      <PlayheadHead />
    </div>
  );
}
