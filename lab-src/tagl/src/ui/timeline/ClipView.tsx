import { openClipInSource } from '../../store/sourceActions';
import { captionIssues } from '../../model/captions';
import { clipReverse, clipSpeed, sourceSpan } from '../../model/clipTime';
import { memo, useEffect, useRef } from 'react';
import type { Asset, Clip } from '../../model/types';
import { ANIM_PROPS } from '../../model/types';
import { getRuntime, useRuntimeVersion } from '../../engine/mediaRegistry';

export type DragPart = 'body' | 'l' | 'r';

function Waveform({ assetId, srcInSec, durSec, w, h, flip }: { assetId: string; srcInSec: number; durSec: number; w: number; h: number; flip?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const version = useRuntimeVersion((s) => s.v);
  useEffect(() => {
    const cv = ref.current;
    const peaks = getRuntime(assetId)?.peaks;
    if (!cv || !peaks) return;
    const W = Math.max(1, Math.min(4096, Math.floor(w)));
    cv.width = W;
    cv.height = Math.max(1, Math.floor(h));
    const ctx = cv.getContext('2d')!;
    ctx.clearRect(0, 0, W, cv.height);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    const mid = cv.height / 2;
    for (let x = 0; x < W; x++) {
      const t0 = srcInSec + (x / W) * durSec;
      const t1 = srcInSec + ((x + 1) / W) * durSec;
      const i0 = Math.max(0, Math.floor(t0 * peaks.perSec));
      const i1 = Math.min(peaks.data.length - 1, Math.max(i0, Math.ceil(t1 * peaks.perSec)));
      let m = 0;
      for (let i = i0; i <= i1; i++) if (peaks.data[i] > m) m = peaks.data[i];
      const a = Math.max(1, m * mid * 0.95);
      ctx.fillRect(x, mid - a, 1, a * 2);
    }
  }, [assetId, srcInSec, durSec, w, h, version]);
  return <canvas ref={ref} className="wave" style={flip ? { transform: 'scaleX(-1)' } : undefined} />;
}

interface Props {
  clip: Clip;
  asset?: Asset;
  ppf: number;
  fps: number;
  top: number;
  height: number;
  selected: boolean;
  locked: boolean;
  ghost: boolean;
  offline: boolean;
  onPointerDown: (e: React.PointerEvent, clip: Clip, part: DragPart) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUp: (e: React.PointerEvent) => void;
}

export const ClipView = memo(function ClipView({ clip, asset, ppf, fps, top, height, selected, locked, ghost, offline, onPointerDown, onPointerMove, onPointerUp }: Props) {
  const width = Math.max(3, clip.duration * ppf);
  const thumb = clip.kind === 'video' ? getRuntime(clip.assetId)?.thumb : clip.kind === 'image' ? getRuntime(clip.assetId)?.thumb : undefined;
  const label = clip.kind === 'lowerThird' ? `${clip.name}: ${clip.lowerThird.title}` : clip.kind === 'text' ? clip.text.text.split('\n')[0] : clip.kind === 'caption' ? clip.caption.text.split('\n')[0] : clip.name;
  const capWarn = clip.kind === 'caption' ? captionIssues(clip.caption.text, clip.duration, fps) : [];
  const media = clip.kind === 'video' || clip.kind === 'audio';
  const speed = media ? clipSpeed(clip) : 1;
  const rev = media && clipReverse(clip);
  const badge = speed !== 1 || rev;
  const kfTimes = ANIM_PROPS.flatMap((p) => clip.keyframes[p]?.map((k) => k.t) ?? []);
  const uniqueKf = [...new Set(kfTimes)];

  return (
    <div
      className={`clip kind-${clip.kind} ${selected ? 'selected' : ''} ${locked ? 'locked' : ''} ${ghost ? 'ghost' : ''} ${offline ? 'offline' : ''}`}
      style={{ left: clip.start * ppf, width, top, height }}
      onPointerDown={(e) => onPointerDown(e, clip, 'body')}
      onDoubleClick={() => openClipInSource(clip.id)}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      title={`${clip.name}${asset ? ' – ' + asset.name : ''}`}
    >
      {thumb && width > 40 && <div className="clip-thumb" style={{ backgroundImage: `url(${thumb})` }} />}
      {clip.kind === 'audio' && asset && <Waveform assetId={clip.assetId} srcInSec={clip.srcIn / fps} durSec={sourceSpan(clip) / fps} flip={clipReverse(clip)} w={width} h={height - 18} />}
      {clip.fadeIn > 0 && <div className="fade fade-in" style={{ width: clip.fadeIn * ppf }} />}
      {clip.fadeOut > 0 && <div className="fade fade-out" style={{ width: clip.fadeOut * ppf }} />}
      {uniqueKf.map((t) => (
        <div key={t} className="kf-tick" style={{ left: t * ppf }} />
      ))}
      {badge && (
        <div className="clip-badge" title={`Tempo ${speed}×${rev ? ', rückwärts' : ''}`}>
          {rev ? '↺ ' : ''}
          {speed !== 1 ? `${+speed.toFixed(2)}×` : ''}
        </div>
      )}
      {capWarn.length > 0 && <div className="clip-badge cue-warn-badge" title={capWarn.map((i) => i.text).join('\n')}>⚠</div>}
      <div className="clip-label">{label}</div>
      {!locked && (
        <>
          <div className="trim trim-l" onPointerDown={(e) => { e.stopPropagation(); onPointerDown(e, clip, 'l'); }} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} />
          <div className="trim trim-r" onPointerDown={(e) => { e.stopPropagation(); onPointerDown(e, clip, 'r'); }} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} />
        </>
      )}
    </div>
  );
});
