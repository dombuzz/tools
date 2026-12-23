import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { isOnline, useRuntimeVersion } from '../../engine/mediaRegistry';
import { syncOffsets } from '../../model/links';
import { clipEnd, projectDuration } from '../../model/ops';
import { isThroughEdit } from '../../model/sequence';
import type { Clip, Project, Track } from '../../model/types';
import { shownEdges, type DropPlan } from '../../store/editing';
import { useProject } from '../../store/projectStore';
import { useTransport } from '../../store/transportStore';
import { useUI, type TrimType } from '../../store/uiStore';
import { LevelMeter } from '../Meters';
import { Panel } from '../Panel';
import { useAutoLine } from '../trackLevel';
import { TimecodeField } from '../TimecodeField';
import { ClipView, type ViewRange } from './ClipView';
import { CLIP_PAD, HEADER_W, RULER_H, TAIL_H, layoutRows } from './constants';
import { TimelineInput } from './input';
import { Ruler } from './Ruler';
import { SequenceTabs } from './SequenceTabs';
import { Toolbar } from './Toolbar';
import { TrackHeader } from './TrackHeader';
import { TrackLine } from './TrackLine';
import { TransitionMarks } from './TransitionMarks';
import { EMPTY, useTlView } from './view';

function PlayheadLine() {
  const f = useTransport((s) => s.frame);
  const ppf = useUI((s) => s.pxPerFrame);
  return <div className="playhead-line" style={{ left: HEADER_W + f * ppf, top: RULER_H }} />;
}

/** Hilfslinien und Rahmen eines laufenden Mauszugs */
function Overlay({ bottom }: { bottom: number }) {
  const v = useTlView();
  const ppf = useUI((s) => s.pxPerFrame);
  const m = v.marquee;
  const x = (f: number) => HEADER_W + f * ppf;
  return (
    <>
      {v.snap !== null && <div className="snap-line" style={{ left: x(v.snap) }} />}
      {v.insert !== null && <div className="insert-line" style={{ left: x(v.insert), top: RULER_H }} />}
      {v.razor !== null && <div className="razor-line" style={{ left: x(v.razor), top: RULER_H }} />}
      {v.newTrack && <div className={`new-track ${v.newTrack}`} style={{ left: HEADER_W, top: v.newTrack === 'top' ? RULER_H - 2 : RULER_H + bottom + 4 }}>＋ Neue Spur</div>}
      {m && (
        <div
          className={`marquee${m.zoom ? ' zoom' : ''}`}
          style={{ left: HEADER_W + Math.max(0, Math.min(m.x0, m.x1)), width: Math.abs(m.x1 - m.x0), top: RULER_H + (m.zoom ? 0 : Math.max(0, Math.min(m.y0, m.y1))), ...(m.zoom ? { bottom: 0 } : { height: Math.abs(m.y1 - m.y0) }) }}
        />
      )}
      {v.tip && <div className="drag-tip" style={{ left: Math.min(window.innerWidth - 240, v.tip.x + 14), top: v.tip.y - 30 }}>{v.tip.text}</div>}
    </>
  );
}

export function Timeline() {
  const stored = useProject((s) => s.project);
  const sim = useTlView((s) => s.sim);
  const moving = useTlView((s) => s.moving);
  const drop = useTlView((s) => s.drop);
  const replace = useTlView((s) => s.replace);
  const project = sim ?? stored;
  const ppf = useUI((s) => s.pxPerFrame);
  const tool = useUI((s) => s.tool);
  const selection = useUI((s) => s.selection);
  const edges = useUI((s) => s.edges);
  const gap = useUI((s) => s.gap);
  const transition = useUI((s) => s.transition);
  const heightV = useUI((s) => s.heightV);
  const heightA = useUI((s) => s.heightA);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 900, h: 300 });
  const [scroll, setScroll] = useState(0);

  useEffect(() => {
    const el = scrollRef.current!;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    const input = new TimelineInput(el);
    const onScroll = () => setScroll(Math.floor(el.scrollLeft / 300) * 300);
    el.addEventListener('scroll', onScroll, { passive: true });
    // Wiedergabe: bei «Folgen» blättert die Ansicht weiter; im Stillstand bleibt der Playhead sichtbar
    const unsub = useTransport.subscribe((s, prev) => {
      if (s.frame === prev.frame || (s.playing && !s.follow)) return;
      const x = s.frame * useUI.getState().pxPerFrame;
      const view = el.clientWidth - HEADER_W;
      if (s.scrubbing) return; // der Zug rollt selbst
      if (x > el.scrollLeft + view - 8 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - (s.playing ? 0 : view * 0.3));
    });
    return () => {
      ro.disconnect();
      input.dispose();
      el.removeEventListener('scroll', onScroll);
      unsub();
    };
  }, []);

  const rows = useMemo(() => layoutRows(project.tracks, heightV, heightA), [project.tracks, heightV, heightA]);
  const bottom = rows.length ? rows[rows.length - 1].top + rows[rows.length - 1].height : 0;
  const viewW = size.w - HEADER_W;
  const duration = projectDuration(project);
  const contentW = Math.max(viewW, Math.ceil(duration * ppf + viewW * 0.75));
  const view = useMemo<ViewRange>(() => ({ a: (scroll - 500) / ppf, b: (scroll + viewW + 800) / ppf }), [scroll, viewW, ppf]);

  const selected = useMemo(() => new Set(selection), [selection]);
  const edgeMap = useMemo(() => {
    const m = new Map<string, TrimType>();
    if (edges) for (const e of shownEdges(project, edges)) m.set(e.id + e.side, edges.type);
    return m;
  }, [edges, project]);
  const sync = useMemo(() => syncOffsets(project), [project.clips]);
  const byTrack = useMemo(() => {
    const m = new Map<string, Clip[]>();
    for (const c of Object.values(project.clips)) (m.get(c.trackId) ?? m.set(c.trackId, []).get(c.trackId)!).push(c);
    for (const l of m.values()) l.sort((a, b) => a.start - b.start);
    return m;
  }, [project.clips]);

  return (
    <Panel id="timeline" className="timeline">
      <SequenceTabs />
      <Toolbar />
      <div className="tl-body">
        <div className={`tl-scroll tool-${tool}`} ref={scrollRef}>
          <div
            className="tl-grid"
            style={{ gridTemplateColumns: `${HEADER_W}px ${contentW}px`, gridTemplateRows: `${RULER_H}px ${rows.map((r) => `${r.height}px`).join(' ')} minmax(${TAIL_H}px, 1fr)`, width: HEADER_W + contentW, minHeight: size.h }}
          >
            <div className="corner" style={{ gridColumn: 1, gridRow: 1 }}>
              <TimecodeField place="timeline" />
            </div>
            <Ruler scrollRef={scrollRef} width={Math.max(10, viewW)} />
            {rows.map((r, i) => (
              <TrackRow
                key={r.track.id}
                track={r.track}
                row={i + 2}
                height={r.height}
                last={i === rows.length - 1}
                clips={byTrack.get(r.track.id) ?? NO_CLIPS}
                project={project}
                ppf={ppf}
                view={view}
                selected={selected}
                moving={moving}
                edges={edgeMap}
                sync={sync}
                gap={!sim && gap?.trackId === r.track.id ? gap : null}
                transition={transition}
                dragging={!!sim}
                drop={drop}
                replace={replace}
                lines={tool === 'pen' || heightV >= 80}
              />
            ))}
            <div className="tl-tail" data-zone="tail" style={{ gridColumn: '1 / span 2', gridRow: rows.length + 2 }}>
              {duration === 0 && <span className="tl-hint">Clips aus «Medien» oder aus dem Quellmonitor hierher ziehen</span>}
            </div>
          </div>
          <PlayheadLine />
          <Overlay bottom={bottom} />
        </div>
        <LevelMeter />
      </div>
    </Panel>
  );
}

const NO_CLIPS: Clip[] = [];

const TrackRow = memo(function TrackRow(props: {
  track: Track;
  row: number;
  height: number;
  last: boolean;
  clips: Clip[];
  project: Project;
  ppf: number;
  view: ViewRange;
  selected: ReadonlySet<string>;
  moving: ReadonlySet<string>;
  edges: Map<string, TrimType>;
  sync: Map<string, number>;
  gap: { start: number; end: number } | null;
  transition: { clipId: string; side: 'in' | 'out' } | null;
  dragging: boolean;
  drop: DropPlan | null;
  replace: string | null;
  lines: boolean;
}) {
  const { track, row, height, clips, project, ppf, view, moving } = props;
  useRuntimeVersion((s) => s.v);
  const h = height - 2 * CLIP_PAD;
  const auto = useAutoLine(track) && track.kind === 'audio';
  const visible = useMemo(() => clips.filter((c) => clipEnd(c) > view.a && c.start < view.b), [clips, view]);
  return (
    <>
      <div style={{ gridColumn: 1, gridRow: row }} className="header-cell">
        <TrackHeader track={track} height={height - 1} last={props.last} />
      </div>
      <div className={`lane kind-${track.kind}${track.muted ? ' muted' : ''}${track.locked ? ' locked' : ''}`} data-track={track.id} style={{ gridColumn: 2, gridRow: row }}>
        <div className="lane-in" style={{ top: CLIP_PAD, height: h }}>
          {visible.map((c, i) => {
            const asset = 'assetId' in c ? project.assets[c.assetId] : undefined;
            const next = visible[i + 1];
            return (
              <ClipView
                key={c.id}
                clip={c}
                asset={asset}
                ppf={ppf}
                fps={project.fps}
                height={h}
                selected={props.selected.has(c.id)}
                locked={track.locked}
                ghost={(moving !== EMPTY && moving.has(c.id)) || props.replace === c.id}
                offline={!!asset && !isOnline(asset.id)}
                sync={props.sync.get(c.id) ?? 0}
                edgeL={props.edges.get(`${c.id}l`)}
                edgeR={props.edges.get(`${c.id}r`)}
                through={!!next && isThroughEdit(c, next)}
                lines={props.lines}
                covered={auto}
                view={view}
              />
            );
          })}
          {!props.dragging && <TransitionMarks clips={visible} project={project} ppf={ppf} height={h} selected={props.transition} />}
          {auto && <TrackLine track={track} ppf={ppf} h={h} view={view} />}
          {props.gap && <div className="gap-sel" style={{ left: props.gap.start * ppf, width: (props.gap.end - props.gap.start) * ppf, height: h }} />}
          {props.drop?.items.map((d, i) => d.trackId === track.id && <div key={i} className={`drop-prev ${props.drop!.ok ? 'ok' : 'bad'}`} style={{ left: d.start * ppf, width: Math.max(4, d.duration * ppf), height: h }} />)}
        </div>
      </div>
    </>
  );
});
