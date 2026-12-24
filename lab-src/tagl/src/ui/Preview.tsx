import { useEffect, useRef, useState } from 'react';
import { engine, useBounds } from '../engine/playback';
import type { LayerBounds } from '../engine/compositor';
import { useProject } from '../store/projectStore';
import { useProgramWindow } from '../store/programWindow';
import { useUI, type MenuItem } from '../store/uiStore';
import { useTransport } from '../store/transportStore';
import { setTransform } from '../store/actions';
import { addTextAt, fitClip } from '../store/editing';
import { resolveTransform } from '../engine/evaluate';
import type { Clip, Transform } from '../model/types';
import { Transport } from './Transport';
import { cmd, SEP } from './timeline/menus';

type DragMode = 'move' | 'scale' | 'rotate';
interface Drag {
  id: string;
  mode: DragMode;
  sx: number;
  sy: number;
  t0: Transform;
  b0: LayerBounds;
  /** Mittelpunkt des Rahmens auf dem Bildschirm */
  cx: number;
  cy: number;
  scale: number;
  moved: boolean;
}

const localOf = (c: Clip) => Math.max(0, Math.min(c.duration, useTransport.getState().frame - c.start));

export function Preview() {
  const width = useProject((s) => s.project.width);
  const height = useProject((s) => s.project.height);
  const bounds = useBounds((s) => s.bounds);
  const selection = useUI((s) => s.selection);
  const safe = useUI((s) => s.safeMargins);
  const tool = useUI((s) => s.tool);
  const zoom = useUI((s) => s.monitorZoom);
  const playing = useTransport((s) => s.playing);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 640, h: 360 });
  const [guides, setGuides] = useState<{ x: number | null; y: number | null }>({ x: null, y: null });
  const drag = useRef<Drag | null>(null);

  useEffect(() => {
    engine.attach(canvasRef.current!);
    return () => engine.detach();
  }, []);

  useEffect(() => {
    const el = stageRef.current!;
    const apply = (w: number, h: number) => {
      setSize({ w, h });
      engine.setViewWidth(w * (window.devicePixelRatio || 1));
    };
    const fit = () => {
      if (zoom) {
        const k = zoom / (window.devicePixelRatio || 1);
        return apply(Math.round(width * k), Math.round(height * k));
      }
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
      apply(Math.max(40, Math.floor(w)), Math.max(40, Math.floor(h)));
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => ro.disconnect();
  }, [width, height, zoom]);

  const s = size.w / width;

  /** Oberste Ebene unter dem Zeiger; bereits gewählte Clips haben Vorrang */
  const hit = (px: number, py: number): LayerBounds | null => {
    const proj = useProject.getState().project;
    const order = [...bounds].reverse().sort((a, b) => Number(selection.includes(b.clipId)) - Number(selection.includes(a.clipId)));
    for (const b of order) {
      const clip = proj.clips[b.clipId];
      if (!clip || proj.tracks.find((t) => t.id === clip.trackId)?.locked) continue;
      const th = (-b.rotation * Math.PI) / 180;
      const dx = px - b.cx;
      const dy = py - b.cy;
      if (Math.abs(dx * Math.cos(th) - dy * Math.sin(th)) <= b.w / 2 && Math.abs(dx * Math.sin(th) + dy * Math.cos(th)) <= b.h / 2) return b;
    }
    return null;
  };

  const begin = (e: React.PointerEvent<HTMLElement>, b: LayerBounds, mode: DragMode) => {
    const clip = useProject.getState().project.clips[b.clipId];
    if (!clip) return;
    const r = canvasRef.current!.getBoundingClientRect();
    drag.current = { id: b.clipId, mode, sx: e.clientX, sy: e.clientY, t0: resolveTransform(clip, localOf(clip)), b0: b, cx: r.left + b.cx * s, cy: r.top + b.cy * s, scale: s, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - r.left) / s;
    const py = (e.clientY - r.top) / s;
    if (tool === 'text') {
      const id = addTextAt(px - width / 2, py - height / 2);
      useUI.getState().setTool('select');
      // Textfeld im Inspector gleich zum Schreiben öffnen
      if (id) setTimeout(() => document.querySelector<HTMLTextAreaElement>('.inspector textarea')?.select(), 60);
      return;
    }
    const b = hit(px, py);
    if (!b) return useUI.getState().clearSelection();
    const clip = useProject.getState().project.clips[b.clipId];
    const was = selection.includes(b.clipId);
    if (!was) useUI.getState().select([b.clipId]);
    // Vollbild-Videos nicht beim ersten Klick verschieben: erst wählen, dann ziehen. Titel und Grafiken lassen sich sofort ziehen.
    if (was || clip.kind === 'text' || clip.kind === 'lowerThird') begin(e, b, 'move');
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.sx) / d.scale;
    const dy = (e.clientY - d.sy) / d.scale;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
    d.moved = true;
    if (d.mode === 'scale') {
      const from = Math.hypot(d.sx - d.cx, d.sy - d.cy);
      const to = Math.hypot(e.clientX - d.cx, e.clientY - d.cy);
      const v = Math.max(0.01, Math.min(8, (d.t0.scale * to) / Math.max(4, from)));
      return setTransform(d.id, { scale: Math.round(v * 1000) / 1000 }, `drag:pv:${d.id}:s`);
    }
    if (d.mode === 'rotate') {
      let deg = d.t0.rotation + ((Math.atan2(e.clientY - d.cy, e.clientX - d.cx) - Math.atan2(d.sy - d.cy, d.sx - d.cx)) * 180) / Math.PI;
      if (e.shiftKey) deg = Math.round(deg / 15) * 15;
      deg = ((((deg + 180) % 360) + 360) % 360) - 180;
      return setTransform(d.id, { rotation: Math.round(deg * 10) / 10 }, `drag:pv:${d.id}:r`);
    }
    let x = d.t0.x + dx;
    let y = d.t0.y + dy;
    if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (y = d.t0.y) : (x = d.t0.x);
    // Einrasten an Bildmitte und -rändern (Strg gedrückt: aus)
    const g: typeof guides = { x: null, y: null };
    if (!e.ctrlKey && !e.metaKey && d.b0.rotation === 0) {
      const near = 7 / d.scale;
      const c = d.b0.cx + x - d.t0.x;
      const m = d.b0.cy + y - d.t0.y;
      for (const [at, off] of [[width / 2, 0], [0, -d.b0.w / 2], [width, d.b0.w / 2]] as const) if (g.x === null && Math.abs(c + off - at) < near) {
        x += at - c - off;
        g.x = at;
      }
      for (const [at, off] of [[height / 2, 0], [0, -d.b0.h / 2], [height, d.b0.h / 2]] as const) if (g.y === null && Math.abs(m + off - at) < near) {
        y += at - m - off;
        g.y = at;
      }
    }
    setGuides(g);
    setTransform(d.id, { x: Math.round(x), y: Math.round(y) }, `drag:pv:${d.id}:m`);
  };
  const onUp = () => {
    if (drag.current?.moved) useProject.getState().breakCoalesce();
    drag.current = null;
    setGuides({ x: null, y: null });
  };

  const onMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const b = hit((e.clientX - r.left) / s, (e.clientY - r.top) / s);
    const items: MenuItem[] = [];
    if (b) {
      if (!selection.includes(b.clipId)) useUI.getState().select([b.clipId]);
      const clip = useProject.getState().project.clips[b.clipId];
      const k = resolveTransform(clip, localOf(clip)).scale || 1;
      const natural = { w: b.w / k, h: b.h / k };
      if (clip.kind === 'video' || clip.kind === 'image' || clip.kind === 'sequence') {
        items.push({ label: 'In Rahmen einpassen', run: () => fitClip(clip.id, 'fit', natural) }, { label: 'Rahmen füllen', run: () => fitClip(clip.id, 'fill', natural) });
      }
      items.push({ label: 'Zentrieren', run: () => setTransform(clip.id, { x: 0, y: 0 }) }, cmd('clip.resetAttributes'), SEP);
    }
    items.push(cmd('project.exportFrame'), { ...cmd('ui.scopes', 'Video-Scopes'), checked: useUI.getState().side === 'scopes' }, { ...cmd('view.safeMargins', 'Sichere Ränder'), checked: safe }, { ...cmd('transport.scrubAudio', 'Ton beim Scrubben'), checked: useTransport.getState().scrubAudio }, SEP, cmd('panel.maximize'), cmd('view.fullscreen'), { ...cmd('view.programWindow', 'In eigenem Fenster zeigen'), checked: !!useProgramWindow.getState().win });
    useUI.setState({ menu: { x: e.clientX, y: e.clientY, items } });
  };

  const selBounds = playing ? [] : bounds.filter((b) => selection.includes(b.clipId));

  return (
    <>
      <div className={`stage${zoom ? ' zoomed' : ''}`} ref={stageRef}>
        <div className={`canvas-wrap${tool === 'text' ? ' text-tool' : ''}`} style={{ width: size.w, height: size.h }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onContextMenu={onMenu}>
          <canvas ref={canvasRef} width={width} height={height} style={{ width: size.w, height: size.h }} />
          {safe && (
            <div className="safe" aria-hidden>
              <i className="action" />
              <i className="title" />
            </div>
          )}
          {guides.x !== null && <div className="guide v" style={{ left: guides.x * s }} />}
          {guides.y !== null && <div className="guide h" style={{ top: guides.y * s }} />}
          {selBounds.map((b) => (
            <div key={b.clipId} className="sel-box" style={{ left: (b.cx - b.w / 2) * s, top: (b.cy - b.h / 2) * s, width: b.w * s, height: b.h * s, transform: `rotate(${b.rotation}deg)` }}>
              {selBounds.length === 1 && (
                <>
                  {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
                    <i key={c} className={`h ${c}`} title="Skalieren" onPointerDown={(e) => { e.stopPropagation(); begin(e, b, 'scale'); }} />
                  ))}
                  <i className={`h rot${(b.cy - b.h / 2) * s > 30 ? ' out' : ''}`} title="Drehen (Umschalt: 15°-Schritte)" onPointerDown={(e) => { e.stopPropagation(); begin(e, b, 'rotate'); }} />
                </>
              )}
            </div>
          ))}
        </div>
      </div>
      <Transport />
    </>
  );
}
