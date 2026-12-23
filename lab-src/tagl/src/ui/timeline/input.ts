/**
 * Maus- und Zugverhalten der Timeline, nach dem Vorbild von Premiere Pro. Ein Zug (`Drag`) rechnet bei jeder Bewegung das
 * Ergebnis auf einer Kopie des Projekts durch (Immer, geteilte Struktur) und zeigt es an; erst beim Loslassen wird es mit
 * derselben Funktion festgeschrieben. Was man sieht, ist also genau das, was geschieht.
 *
 * Alle Ereignisse laufen über den Rollbereich; Clips tragen nur `data-`Attribute (clip, part, tr, marker …).
 */
import { produce } from 'immer';
import { engine } from '../../engine/playback';
import { filesFromDrop } from '../../engine/fileHandles';
import { evalKeyframes } from '../../model/keyframes';
import { expandSelection } from '../../model/links';
import { clipEnd } from '../../model/ops';
import * as seq from '../../model/sequence';
import { snapPoints, snapValue } from '../../model/snap';
import { framesToTimecode } from '../../model/timecode';
import { familyOf, familyTracks, trackNumber } from '../../model/tracks';
import type { Clip, Keyframe, Project, Track } from '../../model/types';
import { deleteTrackKey, importPicked, setClipTransition } from '../../store/actions';
import { dnd } from '../../store/dnd';
import * as E from '../../store/editing';
import { useProject } from '../../store/projectStore';
import { openClipInSource } from '../../store/sourceActions';
import { timelineApi } from '../../store/timelineApi';
import { useTransport } from '../../store/transportStore';
import { MAX_PPF, MIN_PPF, TRACK_H_MAX, TRACK_H_MIN, useUI, type TrimType } from '../../store/uiStore';
import { CLIP_PAD, HEADER_W, RULER_H, layoutRows, type Row } from './constants';
import { LINES, TRACK_LINE, lineBox, type LineProp, type LineScale } from './lines';
import { autoMenu, clipMenu, deleteKeyframe, gapMenu, laneMenu, rulerMenu, transitionMenu } from './menus';
import { resetView, setView, useTlView } from './view';

/** Zu welcher Linie (Pegel/Deckkraft) gehört dieses Element? */
const propOf = (t: HTMLElement) => t.closest<SVGElement>('[data-prop]')!.dataset.prop as LineProp;

/** Träger einer Wertelinie: ein Clip (Pegel, Deckkraft) oder eine Spur (Pegelautomation) */
interface LineOwner {
  scale: LineScale;
  list: readonly Keyframe[];
  /** Wert, der ohne Keyframes gilt */
  base: number;
  /** Frame der Sequenz, an dem die Zeit der Keyframes beginnt, und ihr spätester Wert */
  origin: number;
  length: number;
  trackId: string;
  box: { top: number; h: number };
  /** Bezeichnung des Undo-Schritts, wenn die Linie als Ganzes bewegt wird */
  label: string;
  /** Punkte, an denen Keyframes einrasten */
  snap?: readonly number[];
  read: (p: Project) => { list: readonly Keyframe[] | undefined; base: number } | null;
  write: (d: Project, next: { list?: Keyframe[]; base?: number }) => void;
}

interface Ptr {
  x: number;
  y: number;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
}
interface Drag {
  /** Pixel bis zum Beginn des Zugs */
  threshold: number;
  /** am Rand automatisch weiterrollen */
  scroll?: boolean;
  move(p: Ptr): void;
  up(p: Ptr, moved: boolean): void;
  cancel?(): void;
}

const P = (): Project => useProject.getState().project;
const UI = () => useUI.getState();
const head = () => useTransport.getState().frame;
const ptr = (e: MouseEvent): Ptr => ({ x: e.clientX, y: e.clientY, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey });
const signed = (f: number, fps: number) => `${f < 0 ? '−' : '+'}${framesToTimecode(Math.abs(f), fps)}`;
const isMac = /Mac|iPhone|iPad/.test(navigator.platform ?? '');

export class TimelineInput {
  private drag: Drag | null = null;
  private down: Ptr = { x: 0, y: 0, shift: false, ctrl: false, alt: false };
  private last: Ptr = this.down;
  private moved = false;
  private pointerId = -1;
  private raf = 0;
  private scrollRaf = 0;
  /** physisch gehaltene Strg-Taste: unterscheidet Strg+Mausrad von der Zoomgeste des Trackpads (meldet nur ctrlKey) */
  private ctrlDown = false;
  private beforeFit: { ppf: number; left: number } | null = null;
  private off: (() => void)[] = [];

  constructor(private sc: HTMLElement) {
    const on = <K extends keyof HTMLElementEventMap>(t: HTMLElement | Window, k: K | string, f: (e: never) => void, o?: AddEventListenerOptions) => {
      t.addEventListener(k, f as EventListener, o);
      this.off.push(() => t.removeEventListener(k, f as EventListener, o));
    };
    on(sc, 'pointerdown', this.onDown);
    on(sc, 'pointermove', this.onMove);
    on(sc, 'pointerup', this.onUp);
    on(sc, 'pointercancel', this.onCancel);
    on(sc, 'pointerleave', () => !this.drag && setView({ razor: null }));
    on(sc, 'dblclick', this.onDouble);
    on(sc, 'contextmenu', this.onMenu);
    on(sc, 'wheel', this.onWheel, { passive: false });
    on(sc, 'dragover', this.onDragOver);
    on(sc, 'dragleave', this.onDragLeave);
    on(sc, 'drop', (e: DragEvent) => void this.onDrop(e));
    on(window, 'dragend', () => useTlView.getState().drop && resetView()); // mit Esc abgebrochen
    on(window, 'keydown', this.onKey);
    on(window, 'keyup', this.onKey);
    on(window, 'blur', () => (this.ctrlDown = false));
    // Mittlere Maustaste schiebt die Ansicht; der Autoscroll des Browsers stört dabei
    on(sc, 'mousedown', (e: MouseEvent) => e.button === 1 && e.preventDefault());
    timelineApi.zoomBy = (f, x) => this.zoomBy(f, x);
    timelineApi.zoomFit = () => this.zoomFit();
    timelineApi.zoomTo = (a, b) => this.zoomTo(a, b);
    timelineApi.page = (d) => void (sc.scrollLeft += d * (sc.clientWidth - HEADER_W) * 0.9);
    timelineApi.view = () => ({ ppf: this.ppf, left: sc.scrollLeft, top: sc.scrollTop });
    timelineApi.setView = (v) => {
      this.cancel(); // ein laufender Zug gehört zur bisherigen Sequenz
      this.beforeFit = null;
      this.setZoom(v.ppf, v.left, v.top);
    };
  }
  dispose() {
    this.cancel();
    this.off.forEach((f) => f());
  }

  /* ------------------------------------------------------------- Geometrie */

  private get ppf() {
    return UI().pxPerFrame;
  }
  private get rect() {
    return this.sc.getBoundingClientRect();
  }
  /** Frame (mit Nachkommastellen) unter einer Bildschirm-X-Koordinate */
  frameAt = (x: number) => (x - this.rect.left - HEADER_W + this.sc.scrollLeft) / this.ppf;
  /** Abstand zur ersten Spur in px */
  private laneY = (y: number) => y - this.rect.top - RULER_H + this.sc.scrollTop;
  private rows = (): Row[] => layoutRows(P().tracks, UI().heightV, UI().heightA);
  private rowAt(y: number): Row | null {
    const ly = this.laneY(y);
    return this.rows().find((r) => ly >= r.top && ly < r.top + r.height) ?? null;
  }
  /** Lage gegenüber den Spuren: im Lineal, darunter oder dazwischen */
  private side(y: number): 'above' | 'below' | 'rows' {
    if (y < this.rect.top + RULER_H) return 'above';
    const last = this.rows().at(-1);
    return !last || this.laneY(y) >= last.top + last.height ? 'below' : 'rows';
  }

  /* -------------------------------------------------------------- Einrasten */

  private points(exclude: ReadonlySet<string> = new Set(), playhead = true): number[] {
    const p = P();
    const pts = snapPoints(p, exclude, playhead ? head() : 0);
    for (const m of p.markers ?? []) pts.push(m.frame);
    if (p.inPoint !== undefined) pts.push(p.inPoint);
    if (p.outPoint !== undefined) pts.push(p.outPoint);
    return pts;
  }
  /** `delta` so korrigieren, dass die nächstgelegene der Kanten auf einem Punkt einrastet. */
  private snap(delta: number, edges: readonly number[], points: readonly number[]): { delta: number; to: number | null } {
    if (!UI().snapping) return { delta, to: null };
    let best: { delta: number; to: number; d: number } | null = null;
    for (const e of edges) {
      const r = snapValue(e + delta, points, 8 / this.ppf);
      if (r.snapTo === null) continue;
      const d = Math.abs(r.value - e - delta);
      if (!best || d < best.d) best = { delta: r.value - e, to: r.snapTo, d };
    }
    return best ? { delta: best.delta, to: best.to } : { delta, to: null };
  }

  /* --------------------------------------------------------- Zoom und Rollen */

  /** Zoomt um den Faktor; Fixpunkt ist der Mauszeiger, sonst der sichtbare Playhead, sonst die Mitte. */
  private zoomBy(factor: number, clientX?: number) {
    const old = this.ppf;
    const next = Math.min(MAX_PPF, Math.max(MIN_PPF, old * factor));
    if (next === old) return;
    this.beforeFit = null;
    const vl = this.rect.left + HEADER_W;
    const view = this.sc.clientWidth - HEADER_W;
    const hx = head() * old - this.sc.scrollLeft;
    const anchor = clientX !== undefined ? clientX - vl : hx >= 0 && hx <= view ? hx : view / 2;
    const frame = (anchor + this.sc.scrollLeft) / old;
    this.setZoom(next, frame * next - anchor);
  }
  private setZoom(ppf: number, left: number, top = this.sc.scrollTop) {
    UI().setZoom(ppf);
    // Breite des Inhalts passt sich erst mit dem nächsten Bild an; vorher würde scrollLeft begrenzt
    requestAnimationFrame(() => {
      this.sc.scrollLeft = Math.max(0, left);
      this.sc.scrollTop = top;
    });
  }
  /** Ganze Sequenz zeigen, nochmals = zurück zum vorigen Ausschnitt */
  private zoomFit() {
    if (this.beforeFit) {
      const b = this.beforeFit;
      this.beforeFit = null;
      return this.setZoom(b.ppf, b.left);
    }
    const p = P();
    let end = 0;
    for (const c of Object.values(p.clips)) end = Math.max(end, clipEnd(c));
    this.beforeFit = { ppf: this.ppf, left: this.sc.scrollLeft };
    this.setZoom((this.sc.clientWidth - HEADER_W - 30) / Math.max(end, p.fps * 5), 0);
  }
  private zoomTo(a: number, b: number) {
    this.beforeFit = null;
    const ppf = Math.min(MAX_PPF, (this.sc.clientWidth - HEADER_W) / Math.max(1, b - a));
    this.setZoom(ppf, a * ppf);
  }

  private onWheel = (e: WheelEvent) => {
    const overHeader = e.clientX < this.rect.left + HEADER_W;
    const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? this.sc.clientHeight : 1;
    const dy = e.deltaY * unit;
    if (e.altKey || (e.ctrlKey && !this.ctrlDown)) {
      // Alt+Rad oder Zweifinger-Zoom
      e.preventDefault();
      if (overHeader) {
        const row = this.rowAt(e.clientY);
        const key = row?.track.kind === 'audio' ? 'heightA' : 'heightV';
        UI().set({ [key]: Math.round(Math.max(TRACK_H_MIN, Math.min(TRACK_H_MAX, UI()[key] - dy * 0.15))) });
      } else this.zoomBy(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0025)), e.clientX);
      return;
    }
    if (e.deltaX !== 0 || overHeader) return; // Trackpad bzw. Spurköpfe: normales Rollen
    // Windows/Linux: Rad rollt waagrecht, Strg senkrecht. Mac: umgekehrt. Umschalt kehrt die Richtung um.
    const horizontal = (isMac ? e.ctrlKey || e.metaKey : !e.ctrlKey) !== e.shiftKey;
    e.preventDefault();
    if (horizontal) this.sc.scrollLeft += dy;
    else this.sc.scrollTop += dy;
  };

  /* ---------------------------------------------------------- Ablauf der Züge */

  private start(e: PointerEvent, d: Drag | null) {
    if (!d) return;
    this.drag = d;
    this.moved = d.threshold === 0;
    this.pointerId = e.pointerId;
    try {
      this.sc.setPointerCapture(e.pointerId);
    } catch {
      /* Zeiger schon weg */
    }
    if (d.scroll) this.scrollRaf = requestAnimationFrame(this.autoScroll);
    if (d.threshold === 0) d.move(this.last);
  }
  private onMove = (e: PointerEvent) => {
    if (!this.drag) {
      this.hover(e);
      return;
    }
    if (e.pointerId !== this.pointerId) return;
    this.last = ptr(e);
    if (!this.moved && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) < this.drag.threshold) return;
    this.moved = true;
    this.schedule();
  };
  /** höchstens eine Berechnung je Bild */
  private schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (this.moved) this.drag?.move(this.last);
    });
  }
  private onUp = (e: PointerEvent) => {
    if (!this.drag || e.pointerId !== this.pointerId) return;
    this.last = ptr(e);
    const d = this.drag;
    if (this.moved) d.move(this.last); // letzte Position noch einrechnen
    const moved = this.moved;
    this.finish();
    d.up(this.last, moved);
  };
  private onCancel = (e: PointerEvent) => {
    if (e.pointerId === this.pointerId) this.cancel();
  };
  private finish() {
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.scrollRaf);
    this.raf = 0;
    this.drag = null;
    engine.setPeek(null);
    resetView();
    try {
      this.sc.releasePointerCapture(this.pointerId);
    } catch {
      /* schon freigegeben */
    }
  }
  private cancel() {
    const d = this.drag;
    if (!d) return;
    this.finish();
    d.cancel?.();
  }
  private autoScroll = () => {
    if (!this.drag?.scroll) return;
    if (this.moved) {
      const r = this.rect;
      const l = r.left + HEADER_W;
      const { x, y } = this.last;
      const dx = x > r.right - 36 ? x - (r.right - 36) : x < l + 24 ? x - (l + 24) : 0;
      const dy = y > r.bottom - 20 ? y - (r.bottom - 20) : y < r.top + RULER_H + 6 && this.sc.scrollTop > 0 ? y - (r.top + RULER_H + 6) : 0;
      const before = this.sc.scrollLeft + this.sc.scrollTop;
      if (dx) this.sc.scrollLeft += Math.max(-40, Math.min(40, dx * 0.5));
      if (dy) this.sc.scrollTop += Math.max(-20, Math.min(20, dy * 0.4));
      if (this.sc.scrollLeft + this.sc.scrollTop !== before) this.schedule();
    }
    this.scrollRaf = requestAnimationFrame(this.autoScroll);
  };
  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Control') this.ctrlDown = e.type === 'keydown';
    if (!this.drag) return;
    if (e.key === 'Escape' && e.type === 'keydown') {
      e.stopImmediatePropagation();
      return this.cancel();
    }
    if (!['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
    if (e.key === 'Alt') e.preventDefault();
    // Umschalten zwischen Überschreiben/Einfügen/Kopieren wirkt sofort, ohne Mausbewegung
    this.last = { ...this.last, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey };
    if (this.moved) this.schedule();
  };

  /* ----------------------------------------------------------------- Drücken */

  private onDown = (e: PointerEvent) => {
    if (this.drag) return;
    const t = e.target as HTMLElement;
    if (t.closest('.header-cell, .corner')) return;
    this.down = this.last = ptr(e);
    if (e.button === 1) return this.start(e, this.hand());
    if (e.button !== 0) return;
    // Rollbalken: Klicks ausserhalb der Inhaltsfläche nicht abfangen
    const r = this.rect;
    if (e.clientX > r.left + this.sc.clientWidth || e.clientY > r.top + this.sc.clientHeight) return;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();

    if (t.closest('[data-zone="ruler"]')) return this.start(e, this.rulerDrag(t));
    const tool = UI().tool;
    if (tool === 'hand') return this.start(e, this.hand());
    if (tool === 'zoom') return this.start(e, this.zoomRect());

    const auto = t.closest<HTMLElement>('[data-track-line]')?.dataset.trackLine;
    if (auto && (tool === 'select' || tool === 'pen')) return this.start(e, this.trackLineDrag(auto, t.dataset.part === 'tkf' ? Number(t.dataset.kf) : -1));

    const tr = t.closest<HTMLElement>('[data-tr]');
    if (tr && (tool === 'select' || t.dataset.part === 'trh')) return this.start(e, this.transitionDrag(tr, t));

    const el = t.closest<HTMLElement>('[data-clip]');
    const clip = el ? P().clips[el.dataset.clip!] : undefined;
    const track = clip && P().tracks.find((x) => x.id === clip.trackId);
    const f = Math.max(0, Math.round(this.frameAt(e.clientX)));

    if (tool === 'razor') {
      const at = this.razorFrame(e.clientX);
      if (this.down.shift) return void E.razorAt('', at, { all: true });
      if (!clip) return;
      if (track?.locked) return UI().toast('Spur ist gesperrt', 'error');
      return void E.razorAt(clip.id, at, { single: this.down.alt });
    }
    if (tool === 'trackFwd' || tool === 'trackBack') return this.start(e, this.trackSelect(tool === 'trackFwd', f, clip, e.clientY));

    if (!clip || !track) return this.start(e, this.marquee(e));
    const part = (t.closest<HTMLElement>('[data-part]')?.dataset.part ?? 'body') as string;
    if (track.locked) {
      UI().clearSelection();
      return;
    }
    if (part === 'line' || part === 'kf') return this.start(e, this.lineDrag(clip, propOf(t), part === 'kf' ? Number(t.dataset.kf) : -1));
    if (part === 'fi' || part === 'fo') return this.start(e, this.fadeDrag(clip, part));
    if (tool === 'pen') return;
    if (tool === 'slip' || tool === 'slide') return this.start(e, this.slipDrag(clip, tool));

    const edge = this.edgeOf(clip, part, e.clientX, tool);
    if (edge) return this.start(e, this.edgeDrag(clip, edge.side, edge.type));
    this.start(e, this.clipDrag(clip));
  };

  /** Welche Kante trifft der Zeiger, und mit welcher Trimmart? */
  private edgeOf(clip: Clip, part: string, x: number, tool: string): { side: 'l' | 'r'; type: TrimType | 'stretch' } | null {
    let side = part === 'l' || part === 'r' ? (part as 'l' | 'r') : null;
    const px = (f: number) => Math.abs(this.frameAt(x) - f) * this.ppf;
    if (!side) {
      if (tool !== 'ripple' && tool !== 'roll' && tool !== 'stretch') return null;
      // Trimmwerkzeuge greifen auch neben der Kante
      const l = px(clip.start);
      const r = px(clipEnd(clip));
      if (Math.min(l, r) > 28) return null;
      side = l < r ? 'l' : 'r';
    }
    if (tool === 'ripple' || tool === 'roll' || tool === 'stretch') return { side, type: tool };
    if (!this.down.ctrl) return { side, type: 'trim' };
    const at = side === 'l' ? clip.start : clipEnd(clip);
    const touching = Object.values(P().clips).some((c) => c.trackId === clip.trackId && c.id !== clip.id && (side === 'l' ? clipEnd(c) : c.start) === at);
    return { side, type: touching && px(at) <= 3 ? 'roll' : 'ripple' };
  }

  /* ------------------------------------------------------------ Clips bewegen */

  private clipDrag(clip: Clip): Drag {
    const ui = UI();
    const was = ui.selection.includes(clip.id);
    const { shift, ctrl, alt } = this.down;
    if (!was) {
      if (shift) ui.toggle(clip.id, alt);
      else ui.select([clip.id], alt);
    }
    const move = this.moveDrag(clip, ctrl);
    return {
      threshold: 4,
      scroll: true,
      move: move.move,
      up: (p, moved) => {
        if (moved) return move.up();
        if (!was) return;
        if (shift || ctrl) UI().toggle(clip.id, alt);
        else if (alt) UI().select([clip.id], true);
        else UI().select([clip.id]); // einzelner Clip samt verknüpftem Partner
        void p;
      },
    };
  }

  /** Auswahl verschieben (überschreibt) · Strg: einfügen · Alt: kopieren · Strg+Alt: umordnen · Umschalt: Zeit halten */
  private moveDrag(clip: Clip, closeOrigin: boolean) {
    const p0 = P();
    const trackOf = new Map(p0.tracks.map((t) => [t.id, t]));
    const list = UI().selection.map((id) => p0.clips[id]).filter((c) => c && !trackOf.get(c.trackId)?.locked);
    const fam = familyOf(trackOf.get(clip.trackId)!.kind);
    const own = list.filter((c) => familyOf(trackOf.get(c.trackId)!.kind) === fam);
    const nums = own.map((c) => trackNumber(p0, c.trackId));
    const tracks = familyTracks(p0, fam);
    const n0 = trackNumber(p0, clip.trackId);
    const [lo, hi] = [Math.min(...nums), Math.max(...nums)];
    const first = Math.min(...list.map((c) => c.start));
    const last = Math.max(...list.map(clipEnd));
    const ids = new Set(list.map((c) => c.id));
    const grab = this.frameAt(this.down.x);
    let commit: (() => void) | null = null;

    const move = (q: Ptr) => {
      if (!list.length) return;
      const copy = q.alt && !q.ctrl;
      const insert = q.ctrl;
      let delta = q.shift ? 0 : Math.round(this.frameAt(q.x) - grab);
      const s = this.snap(delta, [clip.start, clipEnd(clip), first, last], this.points(copy ? new Set() : ids));
      if (!q.shift) delta = s.delta;
      if (first + delta < 0) delta = -first;
      // Zielspur: nur die Gattung des angefassten Clips wandert senkrecht, der verknüpfte Ton bleibt auf seiner Spur
      const side = this.side(q.y);
      const row = side === 'rows' ? this.rowAt(q.y) : null;
      let num = n0;
      if (row && familyOf(row.track.kind) === fam) num = trackNumber(p0, row.track.id);
      else if (side === 'above' && fam !== 'A') num = tracks.length + 1;
      else if (side === 'below' && fam === 'A') num = tracks.length + 1;
      else if (row) {
        // Zeiger über einer fremden Gattung: nächstgelegene eigene Spur
        const above = row.top < this.rows().find((r) => familyOf(r.track.kind) === fam)!.top;
        num = above === (fam === 'A') ? 1 : tracks.length;
      }
      let dt = Math.max(1 - lo, num - n0);
      const make = hi + dt > tracks.length && num > tracks.length && fam !== 'C';
      dt = Math.min(dt, tracks.length + (make ? 1 : 0) - hi);
      const how: seq.Placement & { closeOrigin?: boolean } = { mode: insert ? 'insert' : 'overwrite', onlyDest: q.ctrl && q.alt, closeOrigin: (closeOrigin || (q.ctrl && q.alt)) && !copy };
      const target = (c: Clip, real: boolean) => {
        if (familyOf(trackOf.get(c.trackId)!.kind) !== fam) return c.trackId;
        const n = trackNumber(p0, c.trackId) + dt;
        return n > tracks.length ? (real ? E.NEW_TRACK + fam : tracks[tracks.length - 1].id) : tracks[n - 1].id;
      };
      const items = (real: boolean) => list.map((c) => ({ id: c.id, start: c.start + delta, trackId: target(c, real) }));
      let ok = false;
      let ghosts: ReadonlySet<string> = ids;
      const sim = produce(p0, (d) => {
        if (copy) {
          const made = seq.placeCopies(d, items(false).map((i) => ({ clip: p0.clips[i.id], start: i.start, trackId: i.trackId })), how);
          ok = made.length > 0;
          ghosts = new Set(made);
        } else ok = seq.moveClipsTo(d, items(false), how);
      });
      const idle = !copy && !make && delta === 0 && dt === 0;
      commit = ok || make ? () => void (copy ? E.copyClipsTo(items(true), how) : E.moveClips(items(true), how)) : null;
      setView({
        sim: ok ? sim : null, moving: ghosts, snap: q.shift || first + delta === 0 ? null : s.to, insert: insert ? first + delta : null,
        newTrack: make ? (fam === 'A' ? 'bottom' : 'top') : null,
        tip: { x: q.x, y: q.y, text: `${signed(delta, p0.fps)}${copy ? ' · Kopie' : insert ? (q.alt ? ' · umordnen' : ' · einfügen') : ''}${!ok && !idle ? ' · hier nicht möglich' : ''}` },
      });
    };
    return { move, up: () => commit?.() };
  }

  private slipDrag(clip: Clip, kind: 'slip' | 'slide'): Drag {
    const ui = UI();
    if (!ui.selection.includes(clip.id)) ui.select([clip.id], this.down.alt);
    const ids = UI().selection;
    const p0 = P();
    const grab = this.frameAt(this.down.x);
    const pts = this.points(new Set(ids));
    let applied = 0;
    return {
      threshold: 3,
      move: (q) => {
        const raw = Math.round(this.frameAt(q.x) - grab);
        // Slip: das Material folgt der Maus unter dem stehenden Fenster hindurch, nach links = späterer Ausschnitt
        const s = kind === 'slide' ? this.snap(raw, [clip.start, clipEnd(clip)], pts) : { delta: -raw, to: null };
        const sim = produce(p0, (d) => void (applied = kind === 'slip' ? seq.slipClips(d, ids, s.delta) : seq.slideClips(d, ids, s.delta)));
        const c = sim.clips[clip.id];
        engine.setPeek({ project: sim, frames: kind === 'slip' ? [c.start, clipEnd(c) - 1] : [Math.max(0, c.start - 1), clipEnd(c)] });
        setView({ sim, moving: new Set(ids), snap: applied === s.delta ? s.to : null, tip: { x: q.x, y: q.y, text: `${kind === 'slip' ? 'Slip' : 'Slide'} ${signed(kind === 'slip' ? -applied : applied, p0.fps)}` } });
      },
      up: (_, moved) => {
        if (moved && applied) E.commitSlipSlide(kind, ids, applied);
      },
    };
  }

  /* ------------------------------------------------------------ Kanten ziehen */

  private edgeDrag(clip: Clip, side: 'l' | 'r', type: TrimType | 'stretch'): Drag {
    const ui = UI();
    const p0 = P();
    const exact = this.down.alt || !ui.linkSel;
    const mine = seq.linkedEdges(p0, { id: clip.id, side }, !exact);
    const sel = ui.edges;
    const has = !!sel?.refs.some((r) => r.id === clip.id && r.side === side);
    if (this.down.shift && sel) {
      // Umschalt+Klick: Schnittpunkt zur Auswahl hinzufügen bzw. entfernen
      const refs = has ? sel.refs.filter((r) => !mine.some((m) => m.id === r.id && m.side === r.side)) : seq.dedupeEdges([...sel.refs, ...mine]);
      ui.selectEdges(refs, sel.type, sel.exact);
    } else {
      // Mehrere gewählte Schnittpunkte bleiben beisammen und behalten ihre Trimmart; sonst gilt Werkzeug bzw. Strg
      const unit = seq.linkedEdges(p0, { id: clip.id, side }).length;
      const many = has && sel && !this.down.alt && sel.refs.length > unit ? sel : null;
      ui.selectEdges(many?.refs ?? mine, type === 'stretch' ? 'trim' : many && type === 'trim' ? many.type : type, many ? many.exact : exact);
    }
    const e = UI().edges;
    const refs = e?.refs.length ? e.refs : mine;
    const kind = type === 'stretch' ? 'stretch' : e?.type ?? type;
    const at = side === 'l' ? clip.start : clipEnd(clip);
    const grab = this.frameAt(this.down.x);
    const pts = this.points(new Set(refs.map((r) => r.id))).filter((x) => x !== at);
    let applied = 0;
    return {
      threshold: 3,
      scroll: true,
      move: (q) => {
        const s = this.snap(Math.round(this.frameAt(q.x) - grab), [at], pts);
        const sim = produce(p0, (d) => void (applied = kind === 'stretch' ? seq.stretchEdges(d, refs, s.delta) : E.applyEdges(d, refs, kind, s.delta, e?.exact)));
        const c = sim.clips[clip.id];
        const cut = side === 'l' ? c.start : clipEnd(c);
        engine.setPeek({ project: sim, frames: kind === 'roll' ? [Math.max(0, cut - 1), cut] : [side === 'l' ? c.start : clipEnd(c) - 1] });
        setView({ sim, snap: applied === s.delta ? s.to : null, tip: { x: q.x, y: q.y, text: `${signed(applied, p0.fps)} · Dauer ${framesToTimecode(c.duration, p0.fps)}` } });
      },
      up: (_, moved) => {
        if (moved && applied) E.commitEdgeDrag(kind, refs, applied, e?.exact);
      },
    };
  }

  private transitionDrag(el: HTMLElement, target: HTMLElement): Drag | null {
    const [clipId, side] = el.dataset.tr!.split(':') as [string, 'in' | 'out'];
    const c = P().clips[clipId];
    const t = side === 'in' ? c?.transitionIn : c?.transitionOut;
    if (!c || !t) return null;
    useUI.setState({ selection: [], edges: null, gap: null, transition: { clipId, side } });
    if (target.dataset.part !== 'trh' || P().tracks.find((x) => x.id === c.trackId)?.locked) return { threshold: 4, move: () => {}, up: () => {} };
    const paired = el.dataset.paired === '1';
    const anchor = side === 'in' ? c.start : clipEnd(c);
    const key = `drag:tr:${clipId}:${side}:${Date.now()}`;
    let any = false;
    return {
      threshold: 2,
      move: (q) => {
        const f = this.frameAt(q.x);
        const d = Math.max(1, Math.round(paired ? 2 * Math.abs(f - anchor) : side === 'in' ? f - anchor : anchor - f));
        setClipTransition(clipId, side, { kind: t.kind, duration: d }, key);
        any = true;
        const now = P().clips[clipId]?.[side === 'in' ? 'transitionIn' : 'transitionOut'];
        setView({ tip: { x: q.x, y: q.y, text: `Übergang ${framesToTimecode(now?.duration ?? d, P().fps)}` } });
      },
      up: () => {},
      cancel: () => any && useProject.getState().undo(),
    };
  }

  /* -------------------------------------------- Pegel- und Deckkraftlinie, Fades */

  private lineDrag(clip: Clip, prop: LineProp, kf: number): Drag {
    const L = LINES[prop];
    if (!UI().selection.includes(clip.id)) UI().select([clip.id]);
    const row = this.rows().find((r) => r.track.id === clip.trackId)!;
    return this.valueDrag({
      scale: L, list: clip.keyframes[prop] ?? [], base: L.get(clip), origin: clip.start, length: clip.duration, trackId: clip.trackId,
      box: lineBox(prop, row.height - 2 * CLIP_PAD), label: prop === 'gain' ? 'Clip-Pegel' : 'Deckkraft',
      read: (p) => (p.clips[clip.id] ? { list: p.clips[clip.id].keyframes[prop], base: L.get(p.clips[clip.id]) } : null),
      write: (d, { list, base }) => {
        const c = d.clips[clip.id];
        if (!c) return;
        if (list) c.keyframes[prop] = list;
        if (base !== undefined) L.set(c, base);
      },
    }, kf);
  }

  /** Pegelautomation einer Spur; ihre Keyframes rasten wie Clips an Schnitten, Marken und am Playhead ein */
  private trackLineDrag(trackId: string, kf: number): Drag | null {
    const row = this.rows().find((r) => r.track.id === trackId);
    if (!row || row.track.locked) return null;
    const at = (p: Project) => p.tracks.find((t) => t.id === trackId);
    return this.valueDrag({
      scale: TRACK_LINE, list: row.track.gainKeyframes ?? [], base: row.track.gain, origin: 0, length: Infinity, trackId,
      box: { top: 0, h: row.height - 2 * CLIP_PAD }, label: 'Spur-Pegel', snap: this.points(),
      read: (p) => ({ list: at(p)?.gainKeyframes, base: at(p)?.gain ?? 1 }),
      write: (d, { list, base }) => {
        const t = at(d);
        if (!t) return;
        if (list) t.gainKeyframes = list;
        if (base !== undefined) t.gain = base;
      },
    }, kf);
  }

  /** Wertelinie bearbeiten: `kf` ≥ 0 verschiebt diesen Keyframe, Zeichenstift oder Strg setzt einen neuen, sonst wandert die Linie */
  private valueDrag(o: LineOwner, kf: number): Drag {
    const p0 = P();
    const L = o.scale;
    const { list, box } = o;
    const row = this.rows().find((r) => r.track.id === o.trackId)!;
    const heightAt = (y: number) => 1 - (this.laneY(y) - row.top - CLIP_PAD - box.top) / box.h;
    const local = (x: number) => Math.max(0, Math.min(o.length, Math.round(this.frameAt(x) - o.origin)));
    const add = kf < 0 && (UI().tool === 'pen' || this.down.ctrl);
    const at0 = local(this.down.x);
    const valueAt = (t: number) => evalKeyframes(list, t, o.base);
    /** Wert, um so viel verschoben wie der Zeiger seit dem Drücken */
    const pull = (v: number, y: number) => L.fromH(L.toH(v) + heightAt(y) - heightAt(this.down.y));
    let snapped: number | null = null;
    /** Wert des bewegten Keyframes (Anzeige am Zeiger) */
    let shown: number | null = null;
    /** Ergebnis für eine Zeigerposition */
    const apply = (d: Project, q: Ptr, drag: boolean) => {
      if (add || kf >= 0) {
        // Keyframe setzen oder verschieben: zwischen seinen Nachbarn, Umschalt hält die Zeit
        const rest: Keyframe[] = kf >= 0 ? list.filter((_, i) => i !== kf) : [...list];
        const from = kf >= 0 ? list[kf] : { t: at0, v: L.clamp(valueAt(at0)), ease: 'linear' as const };
        let t = drag && !q.shift ? local(q.x) - (local(this.down.x) - from.t) : from.t;
        snapped = null;
        if (o.snap && drag && t !== from.t) {
          const s = this.snap(0, [t + o.origin], o.snap);
          t += s.delta;
          snapped = s.to;
        }
        const prev = [...rest].reverse().find((k) => k.t < from.t);
        const next = rest.find((k) => k.t > from.t);
        t = Math.max(prev ? prev.t + 1 : 0, Math.min(next ? next.t - 1 : o.length, t));
        if (snapped !== null && snapped !== t + o.origin) snapped = null;
        const v = drag ? L.clamp(pull(from.v, q.y)) : from.v;
        shown = v;
        o.write(d, { list: [...rest.filter((k) => k.t !== t), { ...from, t, v }].sort((x, y) => x.t - y.t) });
        return;
      }
      if (!drag) return;
      // Linie ziehen: alles bzw. das Stück zwischen zwei Keyframes
      const base = valueAt(at0);
      const to = pull(base, q.y);
      if (!list.length) o.write(d, { base: L.shift(o.base, base, to) });
      else {
        const i = list.findIndex((k) => k.t > at0);
        const near = i === -1 ? [list.length - 1] : i === 0 ? [0] : [i - 1, i];
        o.write(d, { list: list.map((k, j) => (near.includes(j) ? { ...k, v: L.shift(k.v, base, to) } : k)) });
      }
    };
    const label = add ? `${L.label}-Keyframe setzen` : kf >= 0 ? `${L.label}-Keyframe verschieben` : o.label;
    return {
      threshold: 3,
      move: (q) => {
        const sim = produce(p0, (d) => apply(d, q, true));
        const now = o.read(sim);
        setView({ sim, snap: snapped, tip: { x: q.x, y: q.y, text: L.fmt(shown ?? (now ? evalKeyframes(now.list, at0, now.base) : 0)) } });
      },
      up: (q, moved) => {
        if (moved || add) useProject.getState().commit(label, (d) => apply(d, q, moved));
      },
    };
  }

  /** Ein-/Ausblende eines Clips an der oberen Ecke ziehen */
  private fadeDrag(clip: Clip, part: 'fi' | 'fo'): Drag {
    const p0 = P();
    const key = part === 'fi' ? 'fadeIn' : 'fadeOut';
    const ids = expandSelection(p0, [clip.id], false).filter((id) => p0.clips[id].kind === clip.kind);
    let value = clip[key];
    const grab = this.frameAt(this.down.x);
    const apply = (d: Project) => {
      for (const id of ids) {
        const c = d.clips[id];
        if (!c) continue;
        const other = part === 'fi' ? c.fadeOut : c.fadeIn;
        c[key] = Math.max(0, Math.min(c.duration - other, value));
      }
    };
    return {
      threshold: 2,
      move: (q) => {
        const d = this.frameAt(q.x) - grab;
        value = Math.max(0, Math.min(clip.duration, Math.round(clip[key] + (part === 'fi' ? d : -d))));
        const sim = produce(p0, apply);
        setView({ sim, tip: { x: q.x, y: q.y, text: `${part === 'fi' ? 'Einblenden' : 'Ausblenden'} ${framesToTimecode(sim.clips[clip.id][key], p0.fps)}` } });
      },
      up: (_, moved) => {
        if (moved && value !== clip[key]) useProject.getState().commit(part === 'fi' ? 'Einblenden' : 'Ausblenden', apply);
      },
    };
  }

  /* -------------------------------------------------------- Auswahl, Hand, Zoom */

  private marquee(e: PointerEvent): Drag {
    const ui = UI();
    const base = this.down.shift ? ui.selection : [];
    const f0 = this.frameAt(this.down.x);
    const y0 = this.laneY(this.down.y);
    const row = this.rowAt(e.clientY);
    return {
      threshold: 4,
      scroll: true,
      move: (q) => {
        const [a, b] = [f0, this.frameAt(q.x)].sort((m, n) => m - n);
        const [t, u] = [y0, this.laneY(q.y)].sort((m, n) => m - n);
        const on = new Set(this.rows().filter((r) => !r.track.locked && r.top < u && r.top + r.height > t).map((r) => r.track.id));
        const hit = Object.values(P().clips).filter((c) => on.has(c.trackId) && c.start < b && clipEnd(c) > a).map((c) => c.id);
        const next = [...new Set([...base, ...hit])];
        const cur = UI().selection;
        const full = q.alt ? next : expandSelection(P(), next, UI().linkSel);
        if (full.length !== cur.length || full.some((id) => !cur.includes(id))) UI().select(next, q.alt);
        setView({ marquee: { x0: f0 * this.ppf, y0, x1: this.frameAt(q.x) * this.ppf, y1: this.laneY(q.y) } });
      },
      up: (_, moved) => {
        if (moved || this.down.shift) return;
        // Klick auf eine Leerstelle zwischen zwei Clips wählt die Lücke
        const g = row && !row.track.locked ? seq.gapAt(P(), row.track.id, Math.floor(f0)) : null;
        UI().clearSelection();
        if (g) useUI.setState({ gap: { trackId: row!.track.id, ...g } });
      },
    };
  }

  /** Spurauswahl: alles ab dem angeklickten Clip nach rechts bzw. links; danach lässt es sich gleich ziehen. */
  private trackSelect(fwd: boolean, f: number, clip: Clip | undefined, y: number): Drag {
    const p = P();
    const only = this.down.shift ? this.rowAt(y)?.track.id : undefined;
    const open = (t?: Track) => !!t && !t.locked && (!only || t.id === only);
    const ids = Object.values(p.clips).filter((c) => open(p.tracks.find((t) => t.id === c.trackId)) && (fwd ? clipEnd(c) > f : c.start <= f)).map((c) => c.id);
    UI().select(ids);
    const lead = clip && ids.includes(clip.id) ? clip : ids.length ? p.clips[ids[0]] : undefined;
    const move = lead ? this.moveDrag(lead, false) : null;
    return { threshold: 4, scroll: true, move: (q) => move?.move(q), up: (_, moved) => void (moved && move?.up()) };
  }

  private hand(): Drag {
    const { scrollLeft, scrollTop } = this.sc;
    return {
      threshold: 0,
      move: (q) => {
        this.sc.scrollLeft = scrollLeft - (q.x - this.down.x);
        this.sc.scrollTop = scrollTop - (q.y - this.down.y);
      },
      up: () => {},
    };
  }
  private zoomRect(): Drag {
    const f0 = this.frameAt(this.down.x);
    return {
      threshold: 6,
      move: (q) => setView({ marquee: { x0: f0 * this.ppf, y0: 0, x1: this.frameAt(q.x) * this.ppf, y1: 1e5, zoom: true } }),
      up: (q, moved) => {
        const f1 = this.frameAt(q.x);
        if (moved) this.zoomTo(Math.max(0, Math.min(f0, f1)), Math.max(f0, f1));
        else this.zoomBy(q.alt ? 1 / 1.6 : 1.6, q.x);
      },
    };
  }

  /* ----------------------------------------------- Lineal: Playhead, In/Out, Marken */

  private rulerDrag(t: HTMLElement): Drag {
    const p0 = P();
    const id = t.closest<HTMLElement>('[data-marker]')?.dataset.marker;
    const marker = id && p0.markers?.find((m) => m.id === id);
    const grab = this.frameAt(this.down.x);
    if (marker) {
      const key = `drag:marker:${Date.now()}`;
      const pts = this.points().filter((x) => x !== marker.frame);
      return {
        threshold: 4,
        scroll: true,
        move: (q) => {
          const s = this.snap(Math.round(this.frameAt(q.x) - grab), [marker.frame], pts);
          const f = Math.max(0, marker.frame + s.delta);
          E.updateMarker(marker.id, { frame: f }, key);
          setView({ snap: s.to, tip: { x: q.x, y: q.y, text: framesToTimecode(f, p0.fps) } });
        },
        up: (_, moved) => {
          if (!moved) engine.seek(marker.frame);
        },
        cancel: () => useProject.getState().coalesceKey === key && useProject.getState().undo(),
      };
    }
    const io = t.closest<HTMLElement>('[data-inout]')?.dataset.inout as 'in' | 'out' | 'body' | undefined;
    if (io) {
      const a0 = p0.inPoint;
      const b0 = p0.outPoint;
      const pts = this.points().filter((x) => x !== a0 && x !== b0);
      const key = `drag:io:${Date.now()}`;
      return {
        threshold: 3,
        scroll: true,
        move: (q) => {
          const edges = [io !== 'out' ? a0 : undefined, io !== 'in' ? b0 : undefined].filter((x): x is number => x !== undefined);
          const s = this.snap(Math.round(this.frameAt(q.x) - grab), edges, pts);
          useProject.getState().commit('In/Out verschieben', (d) => {
            if (io !== 'out' && a0 !== undefined) d.inPoint = Math.max(0, Math.min((io === 'in' ? b0 ?? Infinity : Infinity) - 1, a0 + s.delta));
            if (io !== 'in' && b0 !== undefined) d.outPoint = Math.max((io === 'out' ? a0 ?? 0 : 0) + 1, b0 + s.delta);
          }, { coalesce: key });
          setView({ snap: s.to });
        },
        up: () => {},
        cancel: () => useProject.getState().coalesceKey === key && useProject.getState().undo(),
      };
    }
    // Playhead ziehen; mit Umschalt rastet er an Schnitten und Marken ein
    if (engine.playing) engine.pause();
    useTransport.getState().setScrubbing(true);
    const done = () => {
      useTransport.getState().setScrubbing(false);
      engine.requestRender();
    };
    return {
      threshold: 0,
      scroll: true,
      move: (q) => {
        let f = Math.max(0, Math.round(this.frameAt(q.x)));
        let to: number | null = null;
        if (q.shift) {
          const r = snapValue(f, this.points(undefined, false), 10 / this.ppf);
          f = r.value;
          to = r.snapTo;
        }
        if (f !== head()) engine.seek(f);
        setView({ snap: to });
      },
      up: done,
      cancel: done,
    };
  }

  /* ----------------------------------------------------- Überfahren, Doppelklick, Menü */

  private razorFrame(x: number): number {
    const f = this.frameAt(x);
    const r = UI().snapping ? snapValue(f, [head()], 7 / this.ppf) : { value: f };
    return Math.max(0, Math.round(r.value));
  }
  private hover(e: PointerEvent) {
    const razor = UI().tool === 'razor' && !(e.target as HTMLElement).closest('.header-cell, .corner, [data-zone="ruler"]') ? this.razorFrame(e.clientX) : null;
    if (useTlView.getState().razor !== razor) setView({ razor });
  }

  private onDouble = (e: MouseEvent) => {
    // Während eines Drückens hält der Rollbereich den Zeiger; das Ereignis nennt darum ihn statt des Clips als Ziel
    const t = (document.elementFromPoint(e.clientX, e.clientY) ?? e.target) as HTMLElement;
    if (t.closest('.header-cell, .corner')) return;
    const m = t.closest<HTMLElement>('[data-marker]');
    if (m) return useUI.setState({ dialog: { kind: 'marker', id: m.dataset.marker! } });
    const line = t.closest<HTMLElement>('[data-track-line]')?.dataset.trackLine;
    if (line) {
      const k = t.dataset.part === 'tkf' ? P().tracks.find((x) => x.id === line)?.gainKeyframes?.[Number(t.dataset.kf)] : undefined;
      if (k) deleteTrackKey(line, k.t);
      return;
    }
    const el = t.closest<HTMLElement>('[data-clip]');
    const tool = UI().tool;
    if (!el || (tool !== 'select' && tool !== 'pen')) return; // bei Zoom, Hand, Rasierklinge … sind es einfach zwei Klicks
    if (t.dataset.part === 'kf') return deleteKeyframe(el.dataset.clip!, propOf(t), Number(t.dataset.kf));
    if (tool === 'select') openClipInSource(el.dataset.clip!);
  };
  private onMenu = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest('.header-cell, .corner')) return; // Spurkopf hat ein eigenes Menü
    e.preventDefault();
    const at = { x: e.clientX, y: e.clientY };
    const f = Math.max(0, Math.round(this.frameAt(e.clientX)));
    const open = (items: ReturnType<typeof clipMenu>) => useUI.setState({ menu: { ...at, items } });
    const m = t.closest<HTMLElement>('[data-marker]');
    if (t.closest('[data-zone="ruler"]')) return open(rulerMenu(f, m?.dataset.marker));
    const line = t.closest<HTMLElement>('[data-track-line]')?.dataset.trackLine;
    if (line) return open(autoMenu(line, f, t.dataset.part === 'tkf' ? Number(t.dataset.kf) : undefined));
    const tr = t.closest<HTMLElement>('[data-tr]');
    if (tr) {
      const [clipId, side] = tr.dataset.tr!.split(':') as [string, 'in' | 'out'];
      useUI.setState({ selection: [], edges: null, gap: null, transition: { clipId, side } });
      return open(transitionMenu(clipId, side));
    }
    const el = t.closest<HTMLElement>('[data-clip]');
    if (el) {
      const id = el.dataset.clip!;
      if (!UI().selection.includes(id)) UI().select([id], e.altKey);
      return open(clipMenu(id, f, t.dataset.part === 'kf' ? { prop: propOf(t), index: Number(t.dataset.kf) } : undefined));
    }
    const row = this.rowAt(e.clientY);
    const g = row && seq.gapAt(P(), row.track.id, Math.floor(this.frameAt(e.clientX)));
    if (row && g) {
      UI().clearSelection();
      useUI.setState({ gap: { trackId: row.track.id, ...g } });
      return open(gapMenu());
    }
    open(laneMenu(f, row?.track));
  };

  /* -------------------------------------------- Ablegen aus Media-Bin, Quelle, Desktop */

  private dropAt(e: DragEvent, len: number): { trackId: string | null; start: number; snap: number | null } {
    const row = this.side(e.clientY) === 'rows' ? this.rowAt(e.clientY) : null;
    const f = Math.max(0, Math.round(this.frameAt(e.clientX)));
    const s = this.snap(0, len ? [f, f + len] : [f], this.points());
    const start = f + s.delta;
    return { trackId: row?.track.id ?? null, start: Math.max(0, start), snap: start < 0 ? null : s.to };
  }
  /** Übergang über einem Clip: welche Kante bekommt ihn? */
  private transitionTarget(e: DragEvent) {
    const row = this.side(e.clientY) === 'rows' ? this.rowAt(e.clientY) : null;
    if (!row) return null;
    const f = this.frameAt(e.clientX);
    const near = 12 / this.ppf;
    // Nach Lage statt nach Element: über dem Schnitt kann schon ein Übergang liegen
    const list = Object.values(P().clips).filter((c) => c.trackId === row.track.id && f >= c.start - near && f <= clipEnd(c) + near);
    const c = list.find((x) => f >= x.start && f < clipEnd(x)) ?? list[0];
    return c ? E.transitionDrop(c.id, f) : null;
  }
  private onDragOver = (e: DragEvent) => {
    const payload = dnd.payload;
    if (dnd.transition) {
      const t = this.transitionTarget(e);
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = t ? 'copy' : 'none';
      return setView({ drop: t && { items: [{ trackId: t.trackId, start: t.start, duration: t.duration }], ok: true } });
    }
    if (!payload) {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        const { trackId, start, snap } = this.dropAt(e, 0);
        setView({ snap, insert: start, newTrack: trackId ? null : 'bottom' });
      }
      return;
    }
    e.preventDefault();
    const over = this.replaceTarget(e, payload);
    if (over) {
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      return setView({ replace: over, drop: null, insert: null, snap: null, newTrack: null, tip: { x: e.clientX, y: e.clientY, text: 'Clip ersetzen' } });
    }
    const len = E.payloadFrames(P(), payload);
    const { trackId, start, snap } = this.dropAt(e, len);
    const plan = E.planDrop(payload, trackId, start);
    const insert = e.ctrlKey || e.metaKey;
    // «link» ist als Zeigerform für Einfügen bei effectAllowed «copy» nicht erlaubt; die Linie zeigt den Unterschied
    if (e.dataTransfer) e.dataTransfer.dropEffect = plan.ok ? 'copy' : 'none';
    setView({ replace: null, drop: plan, snap, insert: insert && plan.ok ? start : null, newTrack: plan.ok && plan.items.length < (plan.parts ?? plan.items.length) ? 'bottom' : null, tip: plan.ok ? null : { x: e.clientX, y: e.clientY, text: plan.why ?? 'Hier nicht möglich' } });
  };
  /** Alt über einem passenden Clip: sein Inhalt wird ersetzt */
  private replaceTarget(e: DragEvent, payload: NonNullable<typeof dnd.payload>): string | null {
    if (!e.altKey) return null;
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-clip]')?.dataset.clip;
    return id && E.canReplace(id, payload) ? id : null;
  }
  private onDragLeave = (e: DragEvent) => {
    if (!this.sc.contains(e.relatedTarget as Node | null)) resetView();
  };
  private onDrop = async (e: DragEvent) => {
    const payload = dnd.payload;
    resetView();
    if (dnd.transition) {
      const t = this.transitionTarget(e);
      e.preventDefault();
      e.stopPropagation();
      if (t) E.dropTransition(t.edge, dnd.transition.kind);
      dnd.transition = null;
      return UI().setFocus('timeline');
    }
    const insert = e.ctrlKey || e.metaKey;
    if (payload) {
      e.preventDefault();
      e.stopPropagation();
      dnd.payload = null;
      const over = this.replaceTarget(e, payload);
      if (over) {
        E.replaceWith(over, payload);
        UI().select([over]);
        return UI().setFocus('timeline');
      }
      const { trackId, start } = this.dropAt(e, E.payloadFrames(P(), payload));
      E.dropOnTrack(payload, trackId, start, insert);
      UI().setFocus('timeline');
      return;
    }
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    const { trackId, start } = this.dropAt(e, 0);
    const added = await importPicked(await filesFromDrop(e.dataTransfer));
    let at = start;
    for (const a of added) at = E.dropOnTrack({ type: 'asset', assetId: a.id }, trackId, at, insert) ?? at;
  };
}
