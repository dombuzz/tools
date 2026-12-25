import { memo, useEffect, useRef } from 'react';
import { captionIssues, captionOverrideLabel } from '../../model/captions';
import { clipReverse, clipSpeed } from '../../model/clipTime';
import { framesToTimecode } from '../../model/timecode';
import { holdsPitch, isSound, isTimed, sourceIdOf, type TimedClip } from '../../model/clipKinds';
import { ANIM_PROPS, type Asset, type Clip } from '../../model/types';
import { getRuntime, useRuntimeVersion } from '../../engine/mediaRegistry';
import { makePeaks, peaksFor, sourceVersion, useMixPeaks } from '../../engine/nestedMix';
import { useProject } from '../../store/projectStore';
import type { TrimType } from '../../store/uiStore';
import { Icon } from '../Icon';
import { LINES, curvePath, lineBox, linePoints, type LineProp } from './lines';

/** Sichtbarer Ausschnitt der Timeline in Frames (grob gerastert, damit nicht jedes Rollen neu zeichnet) */
export interface ViewRange {
  a: number;
  b: number;
}

/** Wellenform von unten nach oben; gezeichnet wird nur der sichtbare Teil, damit sie auch bei starkem Zoom scharf bleibt. */
function Waveform({ clip, fps, ppf, h, view }: { clip: TimedClip; fps: number; ppf: number; h: number; view: ViewRange }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const media = useRuntimeVersion((s) => s.v);
  const mixes = useMixPeaks((s) => s.v);
  const source = sourceIdOf(clip)!;
  // Verschachtelte Sequenz: Ihr Mix wird erst gerechnet, wenn sich eine Weile nichts mehr daran ändert
  const mix = useProject((s) => (clip.kind === 'sequence' ? sourceVersion(s.project, source) : null));
  useEffect(() => {
    if (!mix) return;
    const timer = setTimeout(() => makePeaks(useProject.getState().project, source), 700);
    return () => clearTimeout(timer);
  }, [mix, source]);
  const version = `${media}|${mixes}|${mix}`;
  const from = Math.max(0, Math.floor(view.a - clip.start));
  const to = Math.min(clip.duration, Math.ceil(view.b - clip.start));
  const w = Math.max(0, Math.round((to - from) * ppf));
  const speed = clipSpeed(clip);
  const rev = clipReverse(clip);
  useEffect(() => {
    const cv = ref.current;
    const peaks = peaksFor(useProject.getState().project, source);
    if (!cv || !peaks || w < 1) return;
    const W = Math.min(8192, w);
    cv.width = W;
    cv.height = Math.max(1, Math.floor(h));
    const ctx = cv.getContext('2d')!;
    ctx.clearRect(0, 0, W, cv.height);
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    const src = (x: number) => {
      const local = from + (x / W) * (to - from);
      return ((clip.srcIn + (rev ? clip.duration - local : local) * speed) / fps) * peaks.perSec;
    };
    ctx.beginPath();
    for (let x = 0; x < W; x++) {
      const [s0, s1] = [src(x), src(x + 1)].sort((a, b) => a - b);
      const i0 = Math.max(0, Math.floor(s0));
      const i1 = Math.min(peaks.data.length - 1, Math.max(i0, Math.ceil(s1) - 1));
      let m = 0;
      for (let i = i0; i <= i1; i++) if (peaks.data[i] > m) m = peaks.data[i];
      const a = Math.max(1, m * cv.height * 0.96);
      ctx.rect(x, cv.height - a, 1, a);
    }
    ctx.fill();
  }, [source, clip.srcIn, clip.duration, speed, rev, from, to, w, h, fps, version]);
  if (w < 1) return null;
  return <canvas ref={ref} className="wave" style={{ left: from * ppf, width: w, height: h }} />;
}

/** Pegel- bzw. Deckkraftlinie mit Keyframes (Gummiband) */
function ValueLine({ clip, prop, ppf, h, w }: { clip: Clip; prop: LineProp; ppf: number; h: number; w: number }) {
  const L = LINES[prop];
  const box = lineBox(prop, h);
  const y = (v: number) => box.top + (1 - L.toH(v)) * box.h;
  const kfs = clip.keyframes[prop] ?? [];
  const d = curvePath(linePoints(clip, prop, ppf), ppf, y);
  return (
    <svg className="gain-line" width={w} height={h} data-prop={prop}>
      <path d={d} className="hit" data-part="line">
        <title>{`${L.label} ${kfs.length ? 'mit Keyframes' : L.fmt(L.get(clip))} – ziehen ändert, Strg+Klick setzt einen Keyframe`}</title>
      </path>
      <path d={d} className="line" />
      {kfs.map((k, i) => (
        <rect key={i} data-part="kf" data-kf={i} x={k.t * ppf - 4} y={y(k.v) - 4} width={8} height={8} transform={`rotate(45 ${k.t * ppf} ${y(k.v)})`}>
          <title>{`${L.fmt(k.v)} – ziehen, Doppelklick löscht, Rechtsklick: Verlauf`}</title>
        </rect>
      ))}
    </svg>
  );
}

interface Props {
  clip: Clip;
  asset?: Asset;
  ppf: number;
  fps: number;
  height: number;
  selected: boolean;
  locked: boolean;
  ghost: boolean;
  offline: boolean;
  /** Versatz gegen den verknüpften Ton/das Bild in Frames */
  sync: number;
  edgeL?: TrimType;
  edgeR?: TrimType;
  /** durchgehender Schnitt am Ende (gleiches Material läuft weiter) */
  through: boolean;
  /** Deckkraftlinie auf Bild-Clips zeigen (Zeichenstift oder aufgeklappte Spuren) */
  lines: boolean;
  /** Die Spur zeigt ihre Pegelautomation: Linie und Blenden-Griffe des Clips treten zurück */
  covered: boolean;
  view: ViewRange;
}

const plain = (c: Clip) => {
  const t = c.transform;
  return t.x === 0 && t.y === 0 && t.scale === 1 && t.rotation === 0 && t.opacity === 1 && !c.fx && !c.blend && !ANIM_PROPS.some((p) => c.keyframes[p]?.length);
};

export const ClipView = memo(function ClipView({ clip, asset, ppf, fps, height, selected, locked, ghost, offline, sync, edgeL, edgeR, through, lines, covered, view }: Props) {
  const width = Math.max(2, clip.duration * ppf);
  const heard = isSound(clip);
  const cls = `clip kind-${heard ? 'audio' : clip.kind}${heard && clip.kind === 'sequence' ? ' nested' : ''}${selected ? ' selected' : ''}${locked ? ' locked' : ''}${ghost ? ' ghost' : ''}${offline ? ' offline' : ''}${clip.disabled ? ' disabled' : ''}`;
  // Weit herausgezoomt: nur der Block, ohne Beschriftung, Wellenform und Griffe
  if (width < 7 && !edgeL && !edgeR) return <div data-clip={clip.id} className={cls} style={{ left: clip.start * ppf, width, height }} />;
  const thumb = clip.kind === 'video' || clip.kind === 'image' ? getRuntime(clip.assetId)?.thumb : undefined;
  const label = clip.kind === 'lowerThird' ? `${clip.name}: ${clip.lowerThird.title}` : clip.kind === 'text' ? clip.text.text.split('\n')[0] : clip.kind === 'caption' ? clip.caption.text.split('\n')[0] : clip.name;
  const capWarn = clip.kind === 'caption' ? captionIssues(clip.caption.text, clip.duration, fps) : [];
  const timed = isTimed(clip);
  const speed = timed ? clipSpeed(clip) : 1;
  const rev = timed && clipReverse(clip);
  const wide = width > 34;
  const thumbW = asset?.width && asset.height ? (height * asset.width) / asset.height : height * 1.78;
  const fades = heard && width > 24 && !locked;
  // Deckkraft nur zeigen, wenn sie gebraucht wird – sonst greift man beim Verschieben versehentlich die Linie
  const line: LineProp | null = covered ? null : heard ? 'gain' : clip.kind !== 'caption' && (lines || clip.transform.opacity !== 1 || clip.keyframes.opacity?.length) ? 'opacity' : null;
  // übrige Keyframes (Position, Grösse, Drehung) als Punkte am unteren Rand
  const ticks = heard ? [] : [...new Set(ANIM_PROPS.flatMap((p) => (p === line ? [] : clip.keyframes[p]?.map((k) => k.t) ?? [])))];
  const labelLeft = 6 + Math.max(0, Math.min(width - 60, (view.a - clip.start) * ppf));

  return (
    <div
      data-clip={clip.id}
      className={cls}
      style={{ left: clip.start * ppf, width, height }}
      title={`${clip.name}${asset && asset.name !== clip.name ? ` (${asset.name})` : ''}\nAnfang ${framesToTimecode(clip.start, fps)} · Ende ${framesToTimecode(clip.start + clip.duration, fps)} · Dauer ${framesToTimecode(clip.duration, fps)}${clip.kind === 'caption' && clip.caption.style ? `\n${captionOverrideLabel(clip.caption.style)}` : ''}${clip.kind === 'sequence' ? '\nSequenz, Doppelklick öffnet sie' : ''}${heard && holdsPitch(clip) ? '\n♪ Tonhöhe gehalten' : ''}${clip.disabled ? '\ndeaktiviert' : ''}${offline ? '\nDatei fehlt' : ''}`}
    >
      {thumb && width > 20 && <div className="clip-thumb" style={{ width: Math.min(width, thumbW), backgroundImage: `url(${thumb})` }} />}
      {timed && heard && (asset || clip.kind === 'sequence') && <Waveform clip={clip} fps={fps} ppf={ppf} h={height - 4} view={view} />}
      {clip.fadeIn > 0 && <div className="fade fade-in" style={{ width: clip.fadeIn * ppf }} />}
      {clip.fadeOut > 0 && <div className="fade fade-out" style={{ width: clip.fadeOut * ppf }} />}
      {line && height > 26 && width > 10 && <ValueLine clip={clip} prop={line} ppf={ppf} h={height} w={width} />}
      {ticks.map((t) => <div key={t} className="kf-tick" style={{ left: t * ppf }} />)}
      {wide && (
        <div className="clip-label" style={{ left: labelLeft }}>
          {clip.kind === 'sequence' && <Icon name="nested" size={11} />}
          {!heard && clip.kind !== 'caption' && !plain(clip) && <span className="fx-badge" title="Bewegung, Effekte oder Mischmodus geändert">fx</span>}
          {clip.kind === 'caption' && clip.caption.style && <span className="own-dot" />}
          {clip.link && <span className="linked">{label}</span>}
          {!clip.link && label}
          {(speed !== 1 || rev) && <span className="spd"> [{rev ? '−' : ''}{Math.round(speed * 1000) / 10}%{heard && holdsPitch(clip) ? ' ♪' : ''}]</span>}
        </div>
      )}
      {sync !== 0 && <div className="sync-badge" title={`Bild und Ton sind um ${Math.abs(sync)} Frame${Math.abs(sync) === 1 ? '' : 's'} gegeneinander verschoben – Rechtsklick: In Sync verschieben`}>{sync > 0 ? '+' : '−'}{Math.abs(sync)}</div>}
      {capWarn.length > 0 && <div className="clip-badge cue-warn-badge" title={capWarn.map((i) => i.text).join('\n')}>⚠</div>}
      {through && <div className="through" title="Durchgehender Schnitt: das Material läuft unverändert weiter" />}
      {fades && (
        <>
          <div className="fade-h" data-part="fi" style={{ left: Math.min(width / 2 - 5, clip.fadeIn * ppf - 1) }} title="Einblenden: nach innen ziehen" />
          <div className="fade-h" data-part="fo" style={{ right: Math.min(width / 2 - 5, clip.fadeOut * ppf - 1) }} title="Ausblenden: nach innen ziehen" />
        </>
      )}
      {!locked && <div className={`trim trim-l${edgeL ? ` on ${edgeL}` : ''}`} data-part="l" style={width < 24 ? { width: Math.max(1, width / 4) } : undefined} />}
      {!locked && <div className={`trim trim-r${edgeR ? ` on ${edgeR}` : ''}`} data-part="r" style={width < 24 ? { width: Math.max(1, width / 4) } : undefined} />}
    </div>
  );
});
