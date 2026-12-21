import { useEffect, useRef } from 'react';
import { useProject } from '../store/projectStore';
import { useSourceViewer } from '../store/sourceViewerStore';
import { useRuntimeVersion, getRuntime } from '../engine/mediaRegistry';
import { sourcePlayer } from '../engine/sourcePlayer';
import { sendRangeToTimeline } from '../store/actions';
import { clearMarks, markIn, markOut } from '../store/sourceActions';
import { clampSourceRange, assetDurationFrames } from '../model/ops';
import { framesToTimecode } from '../model/timecode';
import { Icon } from './Icon';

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

export function SourceViewer() {
  const fps = useProject((s) => s.project.fps);
  const asset = useProject((s) => {
    const id = useSourceViewer.getState().activeAssetId;
    return id ? s.project.assets[id] : undefined;
  });
  const sv = useSourceViewer();
  useRuntimeVersion((s) => s.v);
  const rt = asset ? getRuntime(asset.id) : undefined;
  const videoRef = useRef<HTMLVideoElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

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
  const tc = (f: number) => framesToTimecode(f, fps);

  const scrub = (e: React.PointerEvent) => {
    if (!hasTime || !barRef.current) return;
    const r = barRef.current.getBoundingClientRect();
    sourcePlayer.pause();
    sourcePlayer.seekFrame(Math.round(((e.clientX - r.left) / r.width) * (total! - 1)));
  };
  const onDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    scrub(e);
  };
  const onMove = (e: React.PointerEvent) => {
    if (e.buttons & 1) scrub(e);
  };

  const pct = (f: number) => (hasTime ? `${(f / Math.max(1, total! - 1)) * 100}%` : '0%');
  const isPlaying = sv.isPlaying;
  const canSend = !!asset && (isImage || hasTime);
  const audioOnlyAsset = asset?.kind === 'audio';

  return (
    <div
      className={`panel source-panel ${sv.focused ? 'focused' : ''}`}
      tabIndex={0}
      onFocus={() => sv.setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) sv.setFocused(false);
      }}
      onPointerDown={(e) => (e.currentTarget as HTMLElement).focus({ preventScroll: true })}
    >
      <div className="stage sv-stage">
        {!asset && <div className="sv-empty">Medium im Media-Bin doppelklicken, um es hier zu öffnen.</div>}
        {asset && isImage && rt?.url && <img className="sv-media" src={rt.url} alt={asset.name} />}
        {asset && !isImage && (
          <video ref={videoRef} className="sv-media" style={{ display: audioOnlyAsset ? 'none' : undefined }} playsInline preload="auto" />
        )}
        {asset && audioOnlyAsset && hasTime && <Wave assetId={asset.id} total={total!} inF={range!.in} outF={range!.out} cur={sv.currentFrame} />}
        {asset && <div className="sv-name">{asset.name}</div>}
      </div>

      <div className="sv-bar" ref={barRef} onPointerDown={onDown} onPointerMove={onMove} title="Klicken oder ziehen zum Suchen">
        {range && <div className="sv-range" style={{ left: pct(range.in), width: `calc(${pct(range.out)} - ${pct(range.in)})`, opacity: sv.inFrame === null && sv.outFrame === null ? 0.12 : 0.45 }} />}
        {sv.inFrame !== null && <div className="sv-mark in" style={{ left: pct(sv.inFrame) }} />}
        {sv.outFrame !== null && <div className="sv-mark out" style={{ left: pct(Math.max(0, sv.outFrame - 1)) }} />}
        {hasTime && <div className="sv-head" style={{ left: pct(sv.currentFrame) }} />}
      </div>

      <div className="transport sv-transport">
        <button className="icon-btn" title="Ein Frame zurück (←)" disabled={!hasTime} onClick={() => sourcePlayer.step(-1)}>
          <Icon name="stepBack" />
        </button>
        <button className="icon-btn" title="Wiedergabe / Pause (Leertaste)" disabled={!hasTime} onClick={() => sourcePlayer.toggle()}>
          <Icon name={isPlaying ? 'pause' : 'play'} />
        </button>
        <button className="icon-btn" title="Ein Frame vor (→)" disabled={!hasTime} onClick={() => sourcePlayer.step(1)}>
          <Icon name="stepFwd" />
        </button>
        <span className="sv-tc" title="Position in der Quelle">{hasTime || isImage ? tc(isImage ? 0 : sv.currentFrame) : '--:--:--:--'}</span>
        <span className="sv-tc dim" title="Länge des markierten Bereichs / Gesamtdauer">
          {hasTime ? `Bereich ${tc(rangeLen)} · ${tc(total!)}` : isImage ? 'Standbild' : ''}
        </span>
        {isPlaying && Math.abs(sv.rate) !== 1 && <span className="sv-rate">{sv.rate}x</span>}
      </div>

      <div className="sv-actions">
        <button className="btn small" disabled={!hasTime} onClick={markIn} title="In-Punkt setzen (I)">In</button>
        <button className="btn small" disabled={!hasTime} onClick={markOut} title="Out-Punkt setzen (O)">Out</button>
        <button className="btn small" disabled={!hasTime || (sv.inFrame === null && sv.outFrame === null)} onClick={clearMarks} title="Markierungen löschen (Alt+X)">Löschen</button>
        {asset?.kind === 'video' && (
          <span className="seg" role="group" aria-label="Quellspuren">
            {(['both', 'video', 'audio'] as const).map((m) => (
              <button key={m} className={`btn small ${sv.mode === m ? 'primary' : ''}`} onClick={() => sv.setMode(m)} title={m === 'both' ? 'Bild und Ton' : m === 'video' ? 'Nur Video (Ton stumm)' : 'Nur Audio'}>
                {m === 'both' ? 'V+A' : m === 'video' ? 'Nur Video' : 'Nur Audio'}
              </button>
            ))}
          </span>
        )}
        <span className="grow" />
        <button className="btn small primary" disabled={!canSend} onClick={() => sendRangeToTimeline('insert')} title="Am Playhead einfügen, nachfolgende Clips rücken nach hinten ( , )">
          Einfügen
        </button>
        <button className="btn small" disabled={!canSend} onClick={() => sendRangeToTimeline('overwrite')} title="Am Playhead überschreiben ( . )">
          Überschreiben
        </button>
      </div>
    </div>
  );
}
