/**
 * Inspector eines Untertitels: Text und Zeiten, Stil nur für diesen Untertitel, Stil der ganzen Spur.
 * Beide Stilbereiche haben dieselben Zeilen; im ersten sind von der Spur übernommene Werte matt.
 */
import { DEFAULT_CAPTION_STYLE, captionIssues, captionOverrideLabel, mergeCaptionStyle, normalizeCaptionStyle, type CaptionAlign, type CaptionPosition, type CaptionStyle } from '../model/captions';
import { framesToSeconds, framesToTimecode } from '../model/timecode';
import type { CaptionClip } from '../model/types';
import { engine } from '../engine/playback';
import { addCaptionAtPlayhead, resetCueStyle, setCaptionStyle, setCaptionText, setCaptionTime, setCueStyle, splitAtFrame } from '../store/actions';
import { useProject } from '../store/projectStore';
import { useTransport } from '../store/transportStore';
import { useUI } from '../store/uiStore';
import { CheckRow, ColorRow, PropRow, ResetBtn, Section, SelectRow, TextRow, rowClass, type OwnReset } from './fields';

const POSITIONS: { label: string; value: CaptionPosition }[] = [{ label: 'Unten', value: 'bottom' }, { label: 'Mitte', value: 'middle' }, { label: 'Oben', value: 'top' }];
const ALIGNS: { label: string; value: CaptionAlign }[] = [{ label: 'Links', value: 'left' }, { label: 'Zentriert', value: 'center' }, { label: 'Rechts', value: 'right' }];

interface RowsProps {
  style: CaptionStyle;
  /** `slide`: fortlaufende Änderung (Regler, Farbwähler), wird zu einem Undo-Schritt zusammengefasst */
  onChange: (patch: Partial<CaptionStyle>, slide?: boolean) => void;
  reset: (k: keyof CaptionStyle) => OwnReset;
  /** Farbe, mit der die Box wieder eingeschaltet wird */
  boxColor: string;
  speaker: boolean;
}

function StyleRows({ style: s, onChange, reset, boxColor, speaker }: RowsProps) {
  const box = reset('background');
  return (
    <>
      <SelectRow label="Position" value={s.position} options={POSITIONS} reset={reset('position')} onChange={(v) => onChange({ position: v })} />
      <SelectRow label="Ausrichtung" value={s.align} options={ALIGNS} reset={reset('align')} onChange={(v) => onChange({ align: v })} />
      <PropRow label="Grösse" value={s.fontSize} min={12} max={200} unit="px" reset={reset('fontSize')} onChange={(v) => onChange({ fontSize: v }, true)} />
      {s.position !== 'middle' && <PropRow label="Abstand" value={s.margin} min={0} max={40} unit="%" reset={reset('margin')} onChange={(v) => onChange({ margin: v }, true)} />}
      <ColorRow label="Farbe" value={s.color} reset={reset('color')} onChange={(v) => onChange({ color: v }, true)} />
      <div className={rowClass('field-row', box)}>
        <label>Box</label>
        <span className="color-field">
          <input type="checkbox" checked={s.background !== null} aria-label="Box hinter dem Text" title="Box hinter dem Text" onChange={(e) => onChange({ background: e.target.checked ? boxColor : null })} />
          {s.background !== null && (
            <>
              <input type="color" value={s.background} aria-label="Farbe der Box" onChange={(e) => onChange({ background: e.target.value }, true)} />
              <span className="mono">{s.background}</span>
            </>
          )}
        </span>
        <ResetBtn {...box} />
      </div>
      {s.background !== null && <PropRow label="Deckkraft" value={s.bgOpacity * 100} min={0} max={100} unit="%" reset={reset('bgOpacity')} onChange={(v) => onChange({ bgOpacity: v / 100 }, true)} />}
      {speaker && <CheckRow label="Mit Sprecher" checked={s.showSpeaker} reset={reset('showSpeaker')} onChange={(v) => onChange({ showSpeaker: v })} />}
    </>
  );
}

export function CaptionPanel({ clip }: { clip: CaptionClip }) {
  const fps = useProject((st) => st.project.fps);
  const track = useProject((st) => st.project.tracks.find((t) => t.id === clip.trackId));
  const clips = useProject((st) => st.project.clips);
  const spur = normalizeCaptionStyle(track?.caption);
  const own = clip.caption.style;
  const cues = Object.values(clips).filter((c): c is CaptionClip => c.kind === 'caption' && c.trackId === clip.trackId).sort((a, b) => a.start - b.start);
  const end = clip.start + clip.duration;
  return (
    <>
      <Section title="Untertitel">
        <TextRow label="Text" value={clip.caption.text} multiline onChange={(v) => setCaptionText(clip.id, { text: v })} />
        <TextRow label="Sprecher" value={clip.caption.speaker ?? ''} onChange={(v) => setCaptionText(clip.id, { speaker: v })} />
        <PropRow label="Beginn" value={clip.start} min={0} max={1_000_000} step={1} unit="Fr" onChange={(v) => setCaptionTime(clip.id, { start: Math.round(v) })} />
        <PropRow label="Ende" value={end} min={1} max={1_000_000} step={1} unit="Fr" onChange={(v) => setCaptionTime(clip.id, { end: Math.round(v) })} />
        <p className="hint mono">{framesToTimecode(clip.start, fps)} → {framesToTimecode(end, fps)} · {framesToSeconds(clip.duration, fps).toFixed(2)} s</p>
        {captionIssues(clip.caption.text, clip.duration, fps).map((i) => (
          <p key={i.kind} className="hint warn" title="Richtwerte, keine harten Grenzen">⚠ {i.text}</p>
        ))}
        <div className="fx-actions">
          <button className="btn small" onClick={() => splitAtFrame(useTransport.getState().frame, [clip.id])} title="Am Playhead teilen (Text wird an einer Wortgrenze aufgeteilt)">Am Playhead teilen</button>
          <button className="btn small" onClick={() => addCaptionAtPlayhead(clip.trackId)}>Neu am Playhead</button>
        </div>
        <div className="cue-list">
          {cues.map((c) => {
            const issues = captionIssues(c.caption.text, c.duration, fps);
            return (
              <div key={c.id} className={`cue-item ${c.id === clip.id ? 'on' : ''}`} onClick={() => { useUI.getState().select([c.id]); engine.seek(c.start); }}>
                <span className="tc">{framesToTimecode(c.start, fps)}</span>
                {c.caption.style && <span className="own-dot" title={captionOverrideLabel(c.caption.style)} />}
                <span className="tx">{c.caption.text.replace(/\n/g, ' ⏎ ')}</span>
                {issues.length > 0 && <span className="cue-warn" title={issues.map((i) => i.text).join('\n')}>⚠</span>}
              </div>
            );
          })}
        </div>
      </Section>
      <Section title="Stil nur für diesen Untertitel">
        <div className="cue-style">
          <StyleRows
            style={mergeCaptionStyle(spur, own)}
            onChange={(patch, slide) => setCueStyle(clip.id, patch, slide ? `cue:${clip.id}:${Object.keys(patch)}` : undefined)}
            reset={(k) => ({ on: own?.[k] !== undefined, run: () => setCueStyle(clip.id, { [k]: undefined }), title: 'Wieder wie die Spur' })}
            boxColor={spur.background ?? '#000000'}
            speaker={!!clip.caption.speaker}
          />
          <button className="btn small" disabled={!own} onClick={() => resetCueStyle(clip.id)}>Auf Spurstil zurücksetzen</button>
        </div>
      </Section>
      <Section title="Untertitel-Stil (Spur)">
        <StyleRows
          style={spur}
          onChange={(patch, slide) => setCaptionStyle(clip.trackId, patch, slide ? `capstyle:${clip.trackId}:${Object.keys(patch)}` : undefined)}
          reset={(k) => ({ on: spur[k] !== DEFAULT_CAPTION_STYLE[k], run: () => setCaptionStyle(clip.trackId, { [k]: DEFAULT_CAPTION_STYLE[k] }), title: 'Auf Standard zurücksetzen' })}
          boxColor="#000000"
          speaker
        />
      </Section>
    </>
  );
}
