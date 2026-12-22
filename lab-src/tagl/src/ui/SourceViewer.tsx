import { useEffect, useRef } from 'react';
import { useProject } from '../store/projectStore';
import { useSourceViewer } from '../store/sourceViewerStore';
import { useUI } from '../store/uiStore';
import { useRuntimeVersion, getRuntime } from '../engine/mediaRegistry';
import { sourcePlayer } from '../engine/sourcePlayer';
import { clampSourceRange, assetDurationFrames, type RangeMode } from '../model/ops';
import { framesToTimecode } from '../model/timecode';
import { dnd, DND_MIME, type DragPayload } from '../store/dnd';
import { Icon, type IconName } from './Icon';
import { MonitorBar } from './MonitorBar';
import { SourceTimecode } from './TimecodeField';
import { cmd, SEP } from './timeline/menus';
import { CmdButton } from './timeline/Toolbar';

/** Wellenform des ganzen Mediums mit markiertem Bereich und Abspielposition. */
function Wave({ assetId, total, inF, outF, cur }: { assetId: string; total: number; inF: number; outF: number; cur: number }) {
  useRuntimeVersion((s) => s.v);
  const ref = useRef<HTMLCanvasElement>(null);
  const peaks = getRuntime(assetId)?.peaks;
  const fps = useProject((s) => s.project.fps);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const w = cv.clientWidth || 300;
    const h = cv.clientHeight || 60;
    cv.width = w;
    cv.height = h;
    const g = cv.getContext('2d')!;
    g.clearRect(0, 0, w, h);
    if (!peaks) return;
    const dur = total / fps;
    for (let x = 0; x < w; x++) {
      const t0 = (x / w) * dur;
      const t1 = ((x + 1) / w) * dur;
      const i0 = Math.floor(t0 * peaks.perSec);
      const i1 = Math.min(peaks.data.length - 1, Math.max(i0, Math.ceil(t1 * peaks.perSec)));
      let m = 0;
      for (let i = i0; i <= i1; i++) if (peaks.data[i] > m) m = peaks.data[i];
      const inRange = (x / w) * total >= inF && (x / w) * total < outF;
      g.fillStyle = inRange ? '#7fb7ff' : '#4a5570';
      const bh = Math.max(1, m * h);
      g.fillRect(x, (h - bh) / 2, 1, bh);
    }
    g.fillStyle = '#fff';
    g.fillRect(Math.round((cur / total) * w), 0, 1, h);
  }, [peaks, total, inF, outF, cur, fps]);
  return <canvas ref={ref} className="sv-wave" />;
}

const MODES: { id: RangeMode; icon: IconName; label: string }[] = [
  { id: 'both', icon: 'link', label: 'Bild und Ton' },
  { id: 'video', icon: 'film', label: 'Nur Video' },
  { id: 'audio', icon: 'music', label: 'Nur Audio' },
];

export function SourceViewer() {
  const fps = useProject((s) => s.project.fps);
  const activeId = useSourceViewer((s) => s.activeAssetId);
  const asset = useProject((s) => (activeId ? s.project.assets[activeId] : undefined));
  const sv = useSourceViewer();
  useRuntimeVersion((s) => s.v);
  const rt = asset ? getRuntime(asset.id) : undefined;
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    sourcePlayer.init();
  }, []);
  // <video> nur für Video/Audio verbinden
  const isImage = asset?.kind === 'image';
  useEffect(() => {
    sourcePlayer.bind(asset && !isImage ? videoRef.current : null);
    return () => sourcePlayer.bind(null);
  }, [asset?.id, isImage, sv.open]);

  const total = asset ? (isImage ? null : assetDurationFrames(asset, fps)) : null;
  const hasTime = total !== null && total > 0;
  const range = hasTime ? clampSourceRange(total, sv.inFrame, sv.outFrame) : null;
  const rangeLen = range ? range.out - range.in : 0;
  const canSend = !!asset && !!rt && (isImage || hasTime);
  const audioOnly = asset?.kind === 'audio';

  /** Ausschnitt in die Timeline ziehen: aus dem Bild (nach Einstellung) oder über «Nur Video» / «Nur Audio» */
  const dragProps = (mode: RangeMode) =>
    canSend
      ? {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            const payload: DragPayload = range ? { type: 'range', assetId: asset!.id, in: range.in, out: range.out, mode } : { type: 'asset', assetId: asset!.id };
            dnd.payload = payload;
            e.dataTransfer.setData(DND_MIME, JSON.stringify(payload));
            e.dataTransfer.effectAllowed = 'copy';
            if (rt?.thumb) {
              const img = document.createElement('div');
              img.className = 'drag-img';
              img.textContent = `${asset!.name} · ${framesToTimecode(range ? rangeLen : 5 * fps, fps)}`;
              document.body.appendChild(img);
              e.dataTransfer.setDragImage(img, 10, 10);
              setTimeout(() => img.remove(), 0);
            }
          },
          onDragEnd: () => void (dnd.payload = null),
        }
      : {};

  const onMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (!asset) return;
    useUI.setState({ menu: { x: e.clientX, y: e.clientY, items: [cmd('mark.in'), cmd('mark.out'), cmd('mark.clear'), SEP, cmd('source.insert', 'Einfügen'), cmd('source.overwrite', 'Überschreiben'), cmd('seq.reverseMatchFrame'), SEP, cmd('project.exportFrame'), cmd('panel.maximize')] } });
  };

  return (
    <>
      <div className="stage sv-stage" onContextMenu={onMenu} {...dragProps(sv.mode)} title={canSend ? 'In die Timeline ziehen' : undefined}>
        {!asset && <div className="sv-empty">Medium in «Medien» doppelklicken, um es hier zu öffnen.</div>}
        {asset && !rt && <div className="sv-empty">«{asset.name}» fehlt – Medien verknüpfen.</div>}
        {asset && isImage && rt?.url && <img className="sv-media" src={rt.url} alt={asset.name} draggable={false} />}
        {asset && !isImage && <video ref={videoRef} className="sv-media" style={{ display: audioOnly ? 'none' : undefined }} playsInline preload="auto" />}
        {asset && audioOnly && hasTime && <Wave assetId={asset.id} total={total!} inF={range!.in} outF={range!.out} cur={sv.currentFrame} />}
      </div>

      <div className="mon-tc">
        {hasTime ? <SourceTimecode /> : <span className="timecode">{isImage ? framesToTimecode(0, fps) : '--:--:--:--'}</span>}
        {sv.isPlaying && Math.abs(sv.rate) !== 1 && <span className="rate-badge mono">{sv.rate < 0 ? '◀' : '▶'} {Math.abs(sv.rate)}×</span>}
        <span className="spacer" />
        {asset?.kind === 'video' && (
          <span className="seg" role="group" aria-label="Was übernommen wird">
            {MODES.map((m) => (
              <button key={m.id} className={`icon-btn${sv.mode === m.id ? ' active' : ''}`} aria-pressed={sv.mode === m.id} disabled={m.id !== 'video' && asset.audio === false} title={`${m.label} übernehmen – lässt sich auch direkt in die Timeline ziehen`} onClick={() => sv.setMode(m.id)} {...dragProps(m.id)}>
                <Icon name={m.icon} size={14} />
              </button>
            ))}
          </span>
        )}
        <span className="mono dim" title={hasTime ? `Dauer In–Out (Medium: ${framesToTimecode(total!, fps)})` : undefined}>{hasTime ? framesToTimecode(rangeLen, fps) : isImage ? 'Standbild' : ''}</span>
      </div>
      <MonitorBar
        total={total ?? 0}
        frame={sv.currentFrame}
        inF={sv.inFrame}
        outF={sv.outFrame}
        disabled={!hasTime}
        onScrub={(f, phase) => {
          if (phase === 'start') sourcePlayer.pause();
          else if (phase === 'move') sourcePlayer.seekFrame(f);
        }}
        onRange={(a, b) => {
          if (a !== null) sv.setIn(a);
          if (b !== null) sv.setOut(b, total);
        }}
      />
      <div className="transport">
        <CmdButton id="mark.in" icon="markIn" disabled={!hasTime} />
        <CmdButton id="mark.out" icon="markOut" disabled={!hasTime} />
        <CmdButton id="mark.goIn" opt icon="goIn" disabled={!hasTime} />
        <CmdButton id="transport.frameBack" icon="stepBack" disabled={!hasTime} />
        <button className="icon-btn play" title="Wiedergabe/Stopp (Leertaste)" disabled={!hasTime} onClick={() => sourcePlayer.toggle()}>
          <Icon name={sv.isPlaying ? 'pause' : 'play'} size={18} />
        </button>
        <CmdButton id="transport.frameForward" icon="stepFwd" disabled={!hasTime} />
        <CmdButton id="mark.goOut" opt icon="goOut" disabled={!hasTime} />
        <CmdButton id="source.insert" icon="insert" disabled={!canSend} />
        <CmdButton id="source.overwrite" icon="overwrite" disabled={!canSend} />
        <CmdButton id="project.exportFrame" opt icon="camera" disabled={!canSend || audioOnly} />
      </div>
    </>
  );
}
