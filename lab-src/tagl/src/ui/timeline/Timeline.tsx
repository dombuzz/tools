import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useProject } from '../../store/projectStore';
import { useUI, MAX_PPF, MIN_PPF } from '../../store/uiStore';
import { useTransport } from '../../store/transportStore';
import { useRuntimeVersion, isOnline } from '../../engine/mediaRegistry';
import { engine } from '../../engine/playback';
import * as ops from '../../model/ops';
import { toggleWithLinks } from '../../store/linkSelection';
import { snapPoints, snapRange, snapValue } from '../../model/snap';
import { framesToTimecode } from '../../model/timecode';
import type { Clip, Track } from '../../model/types';
import { dnd } from '../../store/dnd';
import { rollEditAction, slipAction, slideAction,
  addTrack,
  importPicked,
  moveClips,
  payloadDuration,
  payloadFits,
  placeOnTrack,
  splitAtFrame,
  splitAtPlayhead,
  trimClip,
} from '../../store/actions';
import { Icon } from '../Icon';
import { ClipView, type DragPart } from './ClipView';
import * as trimEdits from '../../model/trimEdits';
import { filesFromDrop } from '../../engine/fileHandles';
import { clipReverse, clipSpeed } from '../../model/clipTime';
import { TrackHeader } from './TrackHeader';
import { TransitionMarks } from './TransitionMarks';
import { HEADER_W, RULER_H, TRACK_H } from './constants';

/** Quell-In während des Trim-Ziehens (wie ops.trimClip): vorwärts wirkt die linke, rückwärts die rechte Kante */
function ghostSrcIn(c: Clip, start: number, end: number): number {
  return clipReverse(c) ? c.srcIn + (ops.clipEnd(c) - end) * clipSpeed(c) : c.srcIn + (start - c.start) * clipSpeed(c);
}

type Ghost = { start: number; duration: number; trackId: string; srcIn: number };
type DragState = {
  part: DragPart;
  pointerId: number;
  startX: number;
  startY: number;
  ids: string[];
  primary: string;
  origin: Record<string, Clip>;
  points: number[];
  moved: boolean;
  wasSelected: boolean;
  /** Roll/Slip/Slide: Simulation auf einer Kopie, `delta` = zuletzt gültiger Wert */
  edit?: { kind: 'roll' | 'slip' | 'slide'; left?: string; right?: string; delta: number };
};

/** Imperative Schnittstelle für Kürzel/Toolbar (Zoom, Sichtbarkeit). Wird von <Timeline/> gesetzt. */
export const timelineApi = {
  zoomBy: (_factor: number, _clientX?: number) => {},
  zoomFit: () => {},
};

function PlayheadLine() {
  const f = useTransport((s) => s.frame);
  const ppf = useUI((s) => s.pxPerFrame);
  return <div className="playhead-line" style={{ left: HEADER_W + f * ppf }} />;
}
function PlayheadHead() {
  const f = useTransport((s) => s.frame);
  const ppf = useUI((s) => s.pxPerFrame);
  return <div className="playhead-head" style={{ left: f * ppf }} />;
}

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
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(10, width);
      if (cv.width !== Math.floor(w * dpr)) {
        cv.width = Math.floor(w * dpr);
        cv.height = RULER_H * dpr;
      }
      const ctx = cv.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, RULER_H);
      const left = sc.scrollLeft;
      const candidates = [1, 2, 5, 10, ...STEPS_S.map((s) => Math.round(s * fps))].filter((v, i, a) => v > 0 && a.indexOf(v) === i).sort((a, b) => a - b);
      const step = candidates.find((s) => s * ppf >= 96) ?? candidates[candidates.length - 1];
      const sub = step * ppf >= 60 ? 5 : step * ppf / 4 >= 8 ? 4 : 1;
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textBaseline = 'top';
      const f0 = Math.floor(left / ppf / step) * step;
      for (let f = f0; f * ppf - left < w; f += step) {
        const x = Math.round(f * ppf - left) + 0.5;
        ctx.strokeStyle = '#59627a';
        ctx.beginPath();
        ctx.moveTo(x, 10);
        ctx.lineTo(x, RULER_H);
        ctx.stroke();
        ctx.fillStyle = '#9aa4bc';
        const tc = framesToTimecode(f, fps);
        ctx.fillText(step < fps ? tc : tc.slice(0, 8), x + 4, 2);
        if (sub > 1) {
          ctx.strokeStyle = '#363d4f';
          for (let k = 1; k < sub; k++) {
            const sx = Math.round((f + (step * k) / sub) * ppf - left) + 0.5;
            ctx.beginPath();
            ctx.moveTo(sx, RULER_H - 6);
            ctx.lineTo(sx, RULER_H);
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
    return () => {
      sc.removeEventListener('scroll', schedule);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scrollRef, ppf, width, fps]);

  return <canvas ref={ref} className="ruler-canvas" style={{ width, height: RULER_H, left: HEADER_W }} />;
}

export function Timeline() {
  const project = useProject((s) => s.project);
  const ppf = useUI((s) => s.pxPerFrame);
  const tool = useUI((s) => s.tool);
  const snapping = useUI((s) => s.snapping);
  const linkSel = useUI((s) => s.linkSel);
  const selection = useUI((s) => s.selection);
  useRuntimeVersion((s) => s.v);

  const scrollRef = useRef<HTMLDivElement>(null);
  const rulerCellRef = useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = useState(900);
  const [ghost, setGhostState] = useState<Record<string, Ghost> | null>(null);
  const ghostRef = useRef<Record<string, Ghost> | null>(null);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [dropPrev, setDropPrev] = useState<{ trackId: string; start: number; duration: number; ok: boolean } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const scrubbing = useRef(false);

  const setGhost = (g: Record<string, Ghost> | null) => {
    ghostRef.current = g;
    setGhostState(g);
  };

  const selected = useMemo(() => new Set(selection), [selection]);
  const duration = ops.projectDuration(project);
  const contentW = Math.max(viewW - HEADER_W, Math.ceil((duration + project.fps * 20) * ppf + 240));

  /* ---- Größe / Zoom / Auto-Scroll -------------------------------------------------- */
  useEffect(() => {
    const el = scrollRef.current!;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    setViewW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const sc = scrollRef.current!;
    const viewportLeft = () => sc.getBoundingClientRect().left + HEADER_W;
    const zoomAt = (factor: number, clientX?: number) => {
      const ui = useUI.getState();
      const old = ui.pxPerFrame;
      const next = Math.min(MAX_PPF, Math.max(MIN_PPF, old * factor));
      if (next === old) return;
      const cell = rulerCellRef.current!.getBoundingClientRect();
      const vl = viewportLeft();
      const anchorX = clientX ?? vl + (sc.clientWidth - HEADER_W) / 2;
      const anchorFrame = (anchorX - cell.left) / old;
      ui.setZoom(next);
      requestAnimationFrame(() => {
        sc.scrollLeft = anchorFrame * next - (anchorX - vl);
      });
    };
    timelineApi.zoomBy = zoomAt;
    timelineApi.zoomFit = () => {
      const p = useProject.getState().project;
      const d = Math.max(ops.projectDuration(p), p.fps * 5);
      useUI.getState().setZoom((sc.clientWidth - HEADER_W - 40) / d);
      sc.scrollLeft = 0;
    };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX);
      } else if (e.shiftKey && e.deltaX === 0) {
        e.preventDefault();
        sc.scrollLeft += e.deltaY;
      }
    };
    sc.addEventListener('wheel', onWheel, { passive: false });
    // Auto-Scroll: Während der Wiedergabe nur bei aktivem „Folgen“ (Seitenwechsel, wenn der Playhead den Rand erreicht);
    // im Stillstand (Sprung, Scrubben, Frame-Schritt) wird der Playhead nur sichtbar gehalten.
    const unsub = useTransport.subscribe((s, prev) => {
      if (s.frame === prev.frame) return;
      if (s.playing && !s.follow) return;
      const ppfNow = useUI.getState().pxPerFrame;
      const x = s.frame * ppfNow;
      const view = sc.clientWidth - HEADER_W;
      if (x > sc.scrollLeft + view - 24 || x < sc.scrollLeft) sc.scrollLeft = Math.max(0, x - view * 0.15);
    });
    return () => {
      sc.removeEventListener('wheel', onWheel);
      unsub();
    };
  }, []);

  /* ---- Hilfsfunktionen -------------------------------------------------------------- */
  const frameAt = (clientX: number) => (clientX - rulerCellRef.current!.getBoundingClientRect().left) / useUI.getState().pxPerFrame;

  const trackIndexAt = (clientY: number) => {
    const sc = scrollRef.current!;
    const y = clientY - sc.getBoundingClientRect().top + sc.scrollTop - RULER_H;
    return Math.floor(y / TRACK_H);
  };

  /* ---- Scrubben --------------------------------------------------------------------- */
  const seekFromX = (clientX: number, alt: boolean) => {
    let f = Math.round(frameAt(clientX));
    const ui = useUI.getState();
    let snapTo: number | null = null;
    if (ui.snapping && !alt) {
      const pts = snapPoints(useProject.getState().project, new Set(), -1);
      const r = snapValue(f, pts, 6 / ui.pxPerFrame);
      f = r.value;
      snapTo = r.snapTo;
    }
    setSnapLine(snapTo);
    engine.seek(Math.max(0, f));
  };
  const onRulerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubbing.current = true;
    if (engine.playing) engine.pause();
    useTransport.getState().setScrubbing(true);
    seekFromX(e.clientX, e.altKey);
  };
  const onRulerMove = (e: React.PointerEvent) => {
    if (scrubbing.current) seekFromX(e.clientX, e.altKey);
  };
  const onRulerUp = () => {
    if (!scrubbing.current) return;
    scrubbing.current = false;
    useTransport.getState().setScrubbing(false);
    setSnapLine(null);
    engine.requestRender(); // exaktes Bild für die Endposition, Scrub-Ton aus
  };

  /* ---- Clips ziehen / trimmen / schneiden ------------------------------------------- */
  const onClipDown = useCallback((e: React.PointerEvent, clip: Clip, part: DragPart) => {
    if (e.button !== 0) return;
    const ui = useUI.getState();
    const proj = useProject.getState().project;
    const track = proj.tracks.find((t) => t.id === clip.trackId);
    if (!track) return;

    if (ui.tool === 'razor' && part === 'body') {
      if (track.locked) return ui.toast('Spur ist gesperrt', 'error');
      let f = Math.round(frameAt(e.clientX));
      const head = useTransport.getState().frame;
      if (Math.abs(f - head) <= 6 / ui.pxPerFrame) f = head;
      splitAtFrame(f, [clip.id]);
      return;
    }
    if ((e.shiftKey || e.ctrlKey || e.metaKey) && part === 'body') {
      toggleWithLinks(clip.id);
      return;
    }
    const wasSelected = ui.selection.includes(clip.id);
    if (!wasSelected) ui.select([clip.id]);
    if (track.locked) return;

    if (ui.tool === 'roll' || ui.tool === 'slip' || ui.tool === 'slide') {
      let edit: NonNullable<DragState['edit']> = { kind: ui.tool, delta: 0 };
      if (ui.tool === 'roll') {
        if (part === 'body') return ui.toast('Roll: an der linken oder rechten Clip-Kante ziehen');
        const nb = trimEdits.adjacent(proj, clip);
        const other = part === 'l' ? nb.prev : nb.next;
        if (!other) return ui.toast('Roll: kein anliegender Nachbarclip an dieser Kante');
        edit = { kind: 'roll', left: part === 'l' ? other.id : clip.id, right: part === 'l' ? clip.id : other.id, delta: 0 };
      } else if (clip.kind === 'caption' || (ui.tool === 'slip' && clip.kind !== 'video' && clip.kind !== 'audio')) {
        return ui.toast(ui.tool === 'slip' ? 'Slip wirkt nur auf Video- und Audio-Clips' : 'Slide ist für Untertitel nicht vorgesehen');
      }
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        part, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, ids: [clip.id], primary: clip.id,
        origin: { [clip.id]: clip }, points: snapPoints(proj, new Set([clip.id]), useTransport.getState().frame),
        moved: false, wasSelected, edit,
      };
      return;
    }

    const base = wasSelected ? ui.selection : [clip.id];
    const ids =
      part === 'body'
        ? base.filter((id) => {
            const c = proj.clips[id];
            return c && !proj.tracks.find((t) => t.id === c.trackId)?.locked;
          })
        : [clip.id];
    const origin: Record<string, Clip> = {};
    for (const id of ids) origin[id] = proj.clips[id];
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      part,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      ids,
      primary: clip.id,
      origin,
      points: snapPoints(proj, new Set(ids), useTransport.getState().frame),
      moved: false,
      wasSelected,
    };
  }, []);

  const onClipMove = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    const dx = e.clientX - d.startX;
    if (!d.moved && Math.hypot(dx, e.clientY - d.startY) < 4) return;
    d.moved = true;
    const ui = useUI.getState();
    const proj = useProject.getState().project;
    const useSnap = ui.snapping && !e.altKey;
    const thr = 8 / ui.pxPerFrame;
    const prim = d.origin[d.primary];
    const delta0 = Math.round(dx / ui.pxPerFrame);
    let snapTo: number | null = null;

    if (d.edit) {
      // Simulation auf einer Kopie: die Vorschau zeigt exakt, was beim Loslassen geschieht
      let delta = delta0;
      if (useSnap && d.edit.kind !== 'slip') {
        const ref = d.edit.kind === 'roll' ? (d.part === 'l' ? prim.start : ops.clipEnd(prim)) : prim.start;
        const r = snapValue(ref + delta, d.points, thr);
        if (r.snapTo !== null) {
          delta = r.value - ref;
          snapTo = r.snapTo;
        }
      }
      const sim = structuredClone(proj);
      const applied =
        d.edit.kind === 'roll' ? trimEdits.rollEdit(sim, d.edit.left!, d.edit.right!, delta)
        : d.edit.kind === 'slip' ? trimEdits.slipClip(sim, prim.id, delta)
        : trimEdits.slideClip(sim, prim.id, delta);
      d.edit.delta = applied;
      if (applied !== delta) snapTo = null;
      const next: Record<string, Ghost> = {};
      for (const c of Object.values(sim.clips)) {
        const o = proj.clips[c.id];
        if (!o) continue;
        const srcIn = c.kind === 'video' || c.kind === 'audio' ? c.srcIn : 0;
        const osrc = o.kind === 'video' || o.kind === 'audio' ? o.srcIn : 0;
        if (c.start !== o.start || c.duration !== o.duration || srcIn !== osrc) next[c.id] = { start: c.start, duration: c.duration, trackId: c.trackId, srcIn };
      }
      setGhost(next);
      setSnapLine(snapTo);
      return;
    }

    if (d.part === 'body') {
      let delta = delta0;
      if (useSnap) {
        const r = snapRange(prim.start + delta, prim.duration, d.points, thr);
        if (r.snapTo !== null) {
          delta = r.start - prim.start;
          snapTo = r.snapTo;
        }
      }
      delta = Math.max(delta, -Math.min(...d.ids.map((id) => d.origin[id].start)));
      const next: Record<string, Ghost> = {};
      if (d.ids.length === 1) {
        let target = prim.trackId;
        const t = proj.tracks[trackIndexAt(e.clientY)];
        if (t && !t.locked && ops.canPlace(t.kind, prim.kind)) target = t.id;
        const start = ops.findFreeStart(proj, target, prim.duration, prim.start + delta, new Set([prim.id]));
        if (start !== prim.start + delta) snapTo = null;
        next[prim.id] = { start, duration: prim.duration, trackId: target, srcIn: prim.srcIn };
      } else {
        const moves = d.ids.map((id) => ({ id, start: d.origin[id].start + delta, trackId: d.origin[id].trackId }));
        if (!ops.validateMoves(proj, moves)) return; // letzte gültige Position beibehalten
        for (const m of moves) next[m.id] = { start: m.start, duration: d.origin[m.id].duration, trackId: m.trackId, srcIn: d.origin[m.id].srcIn };
      }
      setGhost(next);
    } else {
      let edge = d.part === 'l' ? prim.start + delta0 : ops.clipEnd(prim) + delta0;
      if (useSnap) {
        const r = snapValue(edge, d.points, thr);
        edge = r.value;
        snapTo = r.snapTo;
      }
      const { start, end } = ops.clampTrim(proj, prim, d.part === 'l' ? { start: edge } : { end: edge });
      if (snapTo !== null && (d.part === 'l' ? start : end) !== edge) snapTo = null;
      const isMedia = prim.kind === 'video' || prim.kind === 'audio';
      setGhost({ [prim.id]: { start, duration: end - start, trackId: prim.trackId, srcIn: isMedia ? ghostSrcIn(prim, start, end) : prim.srcIn } });
    }
    setSnapLine(snapTo);
  }, []);

  const onClipUp = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    dragRef.current = null;
    const g = ghostRef.current;
    setGhost(null);
    setSnapLine(null);
    if (!d.moved) {
      if (d.part === 'body' && d.wasSelected && useUI.getState().selection.length > 1) useUI.getState().select([d.primary]);
      return;
    }
    if (d.edit) {
      if (d.edit.delta === 0) return;
      if (d.edit.kind === 'roll') rollEditAction(d.edit.left!, d.edit.right!, d.edit.delta);
      else if (d.edit.kind === 'slip') slipAction(d.primary, d.edit.delta);
      else slideAction(d.primary, d.edit.delta);
      return;
    }
    if (!g) return;
    if (d.part === 'body') {
      const moves = d.ids.filter((id) => g[id]).map((id) => ({ id, start: g[id].start, trackId: g[id].trackId }));
      if (moves.some((m) => m.start !== d.origin[m.id].start || m.trackId !== d.origin[m.id].trackId)) moveClips(moves);
    } else {
      const gg = g[d.primary];
      if (gg) trimClip(d.primary, d.part === 'l' ? { start: gg.start } : { end: gg.start + gg.duration });
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dragRef.current) {
        dragRef.current = null;
        setGhost(null);
        setSnapLine(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* ---- Drag&Drop aus der Media-Bin / vom Desktop ------------------------------------ */
  const onLaneDragOver = (e: React.DragEvent, track: Track) => {
    const payload = dnd.payload;
    if (payload) {
      const ok = payloadFits(payload, track.kind) && !track.locked;
      const dur = payloadDuration(payload);
      e.preventDefault();
      e.dataTransfer.dropEffect = ok ? 'copy' : 'none';
      const want = Math.max(0, Math.round(frameAt(e.clientX)));
      setDropPrev({ trackId: track.id, start: ops.findFreeStart(project, track.id, dur, want), duration: dur, ok });
    } else if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };
  const onLaneDrop = async (e: React.DragEvent, track: Track) => {
    const payload = dnd.payload;
    const start = Math.max(0, Math.round(frameAt(e.clientX)));
    setDropPrev(null);
    if (payload) {
      e.preventDefault();
      e.stopPropagation();
      dnd.payload = null;
      placeOnTrack(payload, track.id, start);
    } else if (e.dataTransfer.files.length) {
      e.preventDefault();
      e.stopPropagation();
      const added = await importPicked(await filesFromDrop(e.dataTransfer));
      let cursor = start;
      for (const a of added) {
        const id = placeOnTrack({ type: 'asset', assetId: a.id }, track.id, cursor);
        const c = id ? useProject.getState().project.clips[id] : undefined;
        if (c) cursor = ops.clipEnd(c);
      }
    }
  };

  const zoomValue = Math.log(ppf);
  const effective = (c: Clip): Clip => {
    const g = ghost?.[c.id];
    return g ? ({ ...c, start: g.start, duration: g.duration, trackId: g.trackId, srcIn: g.srcIn } as Clip) : c;
  };
  const clipsByTrack = useMemo(() => {
    const m = new Map<string, Clip[]>();
    for (const c of Object.values(project.clips)) {
      const g = ghost?.[c.id];
      const tid = g ? g.trackId : c.trackId;
      (m.get(tid) ?? m.set(tid, []).get(tid)!).push(c);
    }
    return m;
  }, [project.clips, ghost]);

  return (
    <div className="panel timeline">
      <div className="tl-toolbar">
        <button className={`icon-btn ${tool === 'select' ? 'active' : ''}`} title="Auswahl (V)" onClick={() => useUI.getState().setTool('select')}>
          <Icon name="cursor" />
        </button>
        {([['roll', 'Roll (R): Schnittpunkt zwischen zwei Clips verschieben – an der Kante ziehen'], ['slip', 'Slip (Y): Ausschnitt im Clip verschieben, Position und Länge bleiben'], ['slide', 'Slide (U): Clip verschieben, Nachbarn geben nach']] as const).map(([t, title]) => (
          <button key={t} className={`icon-btn tool-txt ${tool === t ? 'active' : ''}`} title={title} onClick={() => useUI.getState().setTool(t)}>
            {t === 'roll' ? 'Roll' : t === 'slip' ? 'Slip' : 'Slide'}
          </button>
        ))}
        <button className={`icon-btn ${tool === 'razor' ? 'active' : ''}`} title="Rasierklinge: Klick auf Clip schneidet (C)" onClick={() => useUI.getState().setTool('razor')}>
          <Icon name="scissors" />
        </button>
        <button className="btn small" title="Clips am Playhead teilen (S)" onClick={splitAtPlayhead}>
          Teilen
        </button>
        <button className={`icon-btn ${snapping ? 'active' : ''}`} title="Magnetisches Einrasten (N) – Alt beim Ziehen = temporär aus" onClick={() => useUI.getState().toggleSnapping()}>
          <Icon name="magnet" />
        </button>
        <button className={`btn ${linkSel ? 'on' : ''}`} title="Verknüpfte Clips (Bild + Ton) gemeinsam wählen, verschieben und schneiden" aria-pressed={linkSel} onClick={() => useUI.getState().toggleLinkSel()}>Verknüpft</button>
        <span className="sep" />
        <button className="btn small" onClick={() => addTrack('graphic')}><Icon name="plus" size={12} /> Grafik</button>
        <button className="btn small" onClick={() => addTrack('caption')}><Icon name="plus" size={12} /> Untertitel</button>
        <button className="btn small" onClick={() => addTrack('video')}><Icon name="plus" size={12} /> Video</button>
        <button className="btn small" onClick={() => addTrack('audio')}><Icon name="plus" size={12} /> Audio</button>
        <div className="spacer" />
        <button className="icon-btn" title="Verkleinern (-)" onClick={() => timelineApi.zoomBy(1 / 1.4)}><Icon name="zoomOut" /></button>
        <input type="range" className="zoom" min={Math.log(MIN_PPF)} max={Math.log(MAX_PPF)} step={0.01} value={zoomValue} onChange={(e) => useUI.getState().setZoom(Math.exp(parseFloat(e.target.value)))} />
        <button className="icon-btn" title="Vergrössern (+)" onClick={() => timelineApi.zoomBy(1.4)}><Icon name="zoomIn" /></button>
        <button className="icon-btn" title="Alles anzeigen (\\)" onClick={() => timelineApi.zoomFit()}><Icon name="fit" /></button>
      </div>

      <div className={`tl-scroll tool-${tool}`} ref={scrollRef}>
        <div
          className="tl-grid"
          style={{
            gridTemplateColumns: `${HEADER_W}px ${contentW}px`,
            gridTemplateRows: `${RULER_H}px repeat(${project.tracks.length}, ${TRACK_H}px) 48px`,
            width: HEADER_W + contentW,
          }}
        >
          <div className="corner" style={{ gridColumn: 1, gridRow: 1 }}>
            <span className="mono dim">{project.fps} fps</span>
          </div>
          <div
            className="ruler"
            ref={rulerCellRef}
            style={{ gridColumn: 2, gridRow: 1 }}
            onPointerDown={onRulerDown}
            onPointerMove={onRulerMove}
            onPointerUp={onRulerUp}
            onPointerCancel={onRulerUp}
          >
            <RulerCanvas scrollRef={scrollRef} width={Math.max(10, viewW - HEADER_W)} fps={project.fps} />
            <PlayheadHead />
          </div>

          {project.tracks.map((t, i) => (
            <TrackRow
              key={t.id}
              track={t}
              row={i + 2}
              clips={clipsByTrack.get(t.id) ?? []}
              effective={effective}
              ghost={ghost}
              selected={selected}
              project={project}
              ppf={ppf}
              dropPrev={dropPrev?.trackId === t.id ? dropPrev : null}
              frameAt={frameAt}
              onClipDown={onClipDown}
              onClipMove={onClipMove}
              onClipUp={onClipUp}
              onDragOver={onLaneDragOver}
              onDragLeave={(e) => {
                if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropPrev(null);
              }}
              onDrop={onLaneDrop}
            />
          ))}
          <div className="tl-tail" style={{ gridColumn: '1 / span 2', gridRow: project.tracks.length + 2 }} onPointerDown={() => useUI.getState().clearSelection()} />
        </div>
        <PlayheadLine />
        {snapLine !== null && <div className="snap-line" style={{ left: HEADER_W + snapLine * ppf }} />}
      </div>
    </div>
  );
}

function TrackRow(props: {
  track: Track;
  row: number;
  clips: Clip[];
  effective: (c: Clip) => Clip;
  ghost: Record<string, Ghost> | null;
  selected: Set<string>;
  project: ReturnType<typeof useProject.getState>['project'];
  ppf: number;
  dropPrev: { start: number; duration: number; ok: boolean } | null;
  frameAt: (clientX: number) => number;
  onClipDown: (e: React.PointerEvent, c: Clip, part: DragPart) => void;
  onClipMove: (e: React.PointerEvent) => void;
  onClipUp: (e: React.PointerEvent) => void;
  onDragOver: (e: React.DragEvent, t: Track) => void;
  onDragLeave: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent, t: Track) => void;
}) {
  const { track, row, project, ppf } = props;
  return (
    <>
      <div style={{ gridColumn: 1, gridRow: row }} className="header-cell">
        <TrackHeader track={track} index={project.tracks.indexOf(track)} count={project.tracks.length} />
      </div>
      <div
        className={`lane kind-${track.kind} ${track.muted ? 'muted' : ''} ${track.locked ? 'locked' : ''}`}
        style={{ gridColumn: 2, gridRow: row }}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget && useUI.getState().tool === 'select') useUI.getState().clearSelection();
        }}
        onDragOver={(e) => props.onDragOver(e, track)}
        onDragLeave={props.onDragLeave}
        onDrop={(e) => void props.onDrop(e, track)}
      >
        {props.clips.map((c) => {
          const eff = props.effective(c);
          const asset = eff.kind === 'video' || eff.kind === 'audio' || eff.kind === 'image' ? project.assets[eff.assetId] : undefined;
          return (
            <ClipView
              key={c.id}
              clip={eff}
              asset={asset}
              ppf={ppf}
              fps={project.fps}
              top={4}
              height={TRACK_H - 8}
              selected={props.selected.has(c.id)}
              locked={track.locked}
              ghost={!!props.ghost?.[c.id]}
              offline={!!asset && !isOnline(asset.id)}
              onPointerDown={props.onClipDown}
              onPointerMove={props.onClipMove}
              onPointerUp={props.onClipUp}
            />
          );
        })}
        {!props.ghost && <TransitionMarks clips={props.clips} project={project} ppf={ppf} height={TRACK_H - 8} frameAt={props.frameAt} />}
        {props.dropPrev && (
          <div
            className={`drop-prev ${props.dropPrev.ok ? 'ok' : 'bad'}`}
            style={{ left: props.dropPrev.start * ppf, width: Math.max(4, props.dropPrev.duration * ppf), top: 4, height: TRACK_H - 8 }}
          />
        )}
      </div>
    </>
  );
}
