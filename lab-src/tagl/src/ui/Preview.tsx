import { useEffect, useRef, useState } from 'react';
import { engine, useBounds } from '../engine/playback';
import { useProject } from '../store/projectStore';
import { useUI } from '../store/uiStore';
import { useTransport } from '../store/transportStore';
import { setTransform } from '../store/actions';
import { resolveTransform } from '../engine/evaluate';
import { Transport } from './Transport';

export function Preview() {
  const width = useProject((s) => s.project.width);
  const height = useProject((s) => s.project.height);
  const bounds = useBounds((s) => s.bounds);
  const selection = useUI((s) => s.selection);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 640, h: 360 });
  const drag = useRef<{ id: string; sx: number; sy: number; x0: number; y0: number; scale: number } | null>(null);

  useEffect(() => {
    engine.attach(canvasRef.current!);
    return () => engine.detach();
  }, []);

  useEffect(() => {
    const el = stageRef.current!;
    const fit = () => {
      const cs = getComputedStyle(el);
      const aw = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const ah = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      const a = width / height;
      let w = aw - 2;
      let h = w / a;
      if (h > ah - 2) {
        h = ah - 2;
        w = h * a;
      }
      setSize({ w: Math.max(40, Math.floor(w)), h: Math.max(40, Math.floor(h)) });
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => ro.disconnect();
  }, [width, height]);

  const s = size.w / width;

  const hit = (px: number, py: number): string | null => {
    const proj = useProject.getState().project;
    const order = [...bounds].reverse(); // oberste Ebene zuerst
    const selFirst = order.sort((a, b) => Number(selection.includes(b.clipId)) - Number(selection.includes(a.clipId)));
    for (const b of selFirst) {
      const clip = proj.clips[b.clipId];
      if (!clip || proj.tracks.find((t) => t.id === clip.trackId)?.locked) continue;
      const th = (-b.rotation * Math.PI) / 180;
      const dx = px - b.cx;
      const dy = py - b.cy;
      const rx = dx * Math.cos(th) - dy * Math.sin(th);
      const ry = dx * Math.sin(th) + dy * Math.cos(th);
      if (Math.abs(rx) <= b.w / 2 && Math.abs(ry) <= b.h / 2) return b.clipId;
    }
    return null;
  };

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const id = hit((e.clientX - r.left) / s, (e.clientY - r.top) / s);
    if (!id) {
      useUI.getState().clearSelection();
      return;
    }
    useUI.getState().select([id]);
    const clip = useProject.getState().project.clips[id];
    const tf = resolveTransform(clip, Math.max(0, Math.min(clip.duration, useTransport.getState().frame - clip.start)));
    drag.current = { id, sx: e.clientX, sy: e.clientY, x0: tf.x, y0: tf.y, scale: s };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    setTransform(d.id, { x: Math.round(d.x0 + (e.clientX - d.sx) / d.scale), y: Math.round(d.y0 + (e.clientY - d.sy) / d.scale) }, `pv:${d.id}`);
  };
  const onUp = () => {
    drag.current = null;
  };

  const selBounds = bounds.filter((b) => selection.includes(b.clipId));

  return (
    <div className="panel preview-panel">
      <div className="stage" ref={stageRef}>
        <div className="canvas-wrap" style={{ width: size.w, height: size.h }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}>
          <canvas ref={canvasRef} width={width} height={height} style={{ width: size.w, height: size.h }} />
          {selBounds.map((b) => (
            <div
              key={b.clipId}
              className="sel-box"
              style={{
                left: (b.cx - b.w / 2) * s,
                top: (b.cy - b.h / 2) * s,
                width: b.w * s,
                height: b.h * s,
                transform: `rotate(${b.rotation}deg)`,
              }}
            />
          ))}
        </div>
      </div>
      <Transport />
    </div>
  );
}
