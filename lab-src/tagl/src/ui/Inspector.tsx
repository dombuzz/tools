import { useRef, useState } from 'react';
import { audioPlayer } from '../engine/audioPlayer';
import { engine } from '../engine/playback';
import { framesToTimecode } from '../model/timecode';
import { BLEND_MODES, FX_RANGES, fxIsNeutral, normalizeBlend, resolveFx } from '../model/color';
import { canNest, groupLabel, groupList, groupPath } from '../model/groups';
import { detectGl } from '../engine/gl/glCompositor';
import { useProject } from '../store/projectStore';
import { useUI } from '../store/uiStore';
import { useTransport } from '../store/transportStore';
import { resolveGain, resolveTransform } from '../engine/evaluate';
import { hasKeyframeAt } from '../model/keyframes';
import { makeTextContent, FONT_FAMILIES, LOWER_THIRD_PRESETS } from '../model/defaults';
import type { AnimProp, Clip, KeyProp, LowerThirdContent, LowerThirdTemplateId, TextContent, TransitionKind } from '../model/types';
import { CUT_TRANSITIONS, TRANSITION_LABELS, defaultTransitionFrames, isGpu, maxTransitionFrames, neighbors } from '../model/transitions';
import { nestGroupAction, setGroupAction, ungroupAction, importLut, removeLut, resetClipFx, setBlendMode, setClipFx, clearKeyframes, crossfadeSelected, seekKeyframe, setKeyframeCurve, setClipReverse, setClipSpeed, setClipTransition, setGainAtHead, setHoldPitch, setLinearLight, setTransform, toggleKeyframe, updateClip } from '../store/actions';
import { applyTransition, cycleTrim, deleteSelection, detachAudio, duplicateSelection, trimSelected, unlinkSelection } from '../store/editing';
import { hasEmbeddedAudio, linkedPartners } from '../model/links';
import { dbOf, gainOf } from '../model/level';
import { isSound, isTimed, sourceIdOf } from '../model/clipKinds';
import { ROLES, cleanRole, hasSound, roleLabel } from '../model/sound';
import { sequencesOf, viewOf } from '../model/tabs';
import { openNested } from '../store/sequences';
import { chooseClipRole } from '../store/sound';
import { commands } from '../store/commands';
import { SPEED_MAX, SPEED_MIN, clipReverse, clipSpeed, sourceSpan } from '../model/clipTime';
import { framesToSeconds, secondsToFrames } from '../model/timecode';
import { CurveEditor } from './CurveEditor';
import { Panel } from './Panel';
import { CaptionPanel } from './CaptionPanel';
import { LowerThirdPanel } from './LowerThirdPanel';
import { CheckRow, ColorRow, PropRow, Section, SelectRow, TextRow } from './fields';

/** Position des Playheads im Clip und die Keyframe-Knöpfe seiner Eigenschaften */
function useKeyed(clip: Clip) {
  const frame = useTransport((s) => s.frame);
  const local = Math.max(0, Math.min(clip.duration, frame - clip.start));
  const curveProp = useUI((s) => s.curveProp);
  const kf = (prop: KeyProp) => ({
    has: !!clip.keyframes[prop]?.length,
    atHead: hasKeyframeAt(clip.keyframes, prop, local),
    onToggle: () => toggleKeyframe(clip.id, prop),
    onClear: () => clearKeyframes(clip.id, prop),
    count: clip.keyframes[prop]?.length ?? 0,
    onPrev: () => seekKeyframe(clip.id, prop, -1),
    onNext: () => seekKeyframe(clip.id, prop, 1),
    curveActive: curveProp === prop,
    onCurve: () => useUI.getState().set({ curveProp: curveProp === prop ? null : prop }),
  });
  return { local, kf };
}

function TransformSection({ clip }: { clip: Clip }) {
  const { local, kf } = useKeyed(clip);
  const tf = resolveTransform(clip, local);
  const set = (prop: AnimProp) => (v: number) => setTransform(clip.id, { [prop]: v });
  if (isSound(clip)) return null;
  return (
    <Section title="Transformation">
      <PropRow label="Position X" value={tf.x} min={-4000} max={4000} sliderMin={-1000} sliderMax={1000} unit="px" reset={0} onChange={set('x')} keyed={kf('x')} />
      <PropRow label="Position Y" value={tf.y} min={-4000} max={4000} sliderMin={-1000} sliderMax={1000} unit="px" reset={0} onChange={set('y')} keyed={kf('y')} />
      <PropRow label="Skalierung" value={tf.scale * 100} min={1} max={800} sliderMax={300} unit="%" reset={100} onChange={(v) => set('scale')(v / 100)} keyed={kf('scale')} />
      <PropRow label="Rotation" value={tf.rotation} min={-360} max={360} unit="°" reset={0} onChange={set('rotation')} keyed={kf('rotation')} />
      <PropRow label="Deckkraft" value={tf.opacity * 100} min={0} max={100} unit="%" reset={100} onChange={(v) => set('opacity')(v / 100)} keyed={kf('opacity')} />
      <CurveSection clip={clip} local={local} only="look" />
    </Section>
  );
}

/** Bézier-Editor für das Segment der gewählten Eigenschaft, das den Playhead enthält (vor dem ersten/hinter dem letzten: erstes/letztes Segment). */
function CurveSection({ clip, local, only }: { clip: Clip; local: number; only: 'look' | 'gain' }) {
  const sel = useUI((s) => s.curveProp);
  const prop = sel && (sel === 'gain') === (only === 'gain') ? sel : null;
  const arr = prop ? clip.keyframes[prop] : undefined;
  if (!prop || !arr || arr.length < 2) return null;
  let i = arr.findLastIndex((k) => k.t <= local);
  i = Math.max(0, Math.min(arr.length - 2, i));
  const a = arr[i];
  const b = arr[i + 1];
  const label = { x: 'Position X', y: 'Position Y', scale: 'Skalierung', rotation: 'Rotation', opacity: 'Deckkraft', gain: 'Pegel' }[prop];
  return (
    <div className="curve-section">
      <div className="curve-title">
        Kurve {label}: Keyframe {i + 1} → {i + 2} <span className="dim">(Frame {a.t} → {b.t})</span>
      </div>
      <CurveEditor
        kf={a}
        onChange={(c, final) => setKeyframeCurve(clip.id, prop, a.t, c, final ? undefined : `kfc:${clip.id}:${prop}:${a.t}`)}
      />
    </div>
  );
}

function FadeSection({ clip }: { clip: Clip }) {
  const fps = useProject((s) => s.project.fps);
  const maxS = framesToSeconds(clip.duration, fps);
  return (
    <Section title="Ein-/Ausblendung">
      <PropRow label="Einblenden" value={framesToSeconds(clip.fadeIn, fps)} min={0} max={maxS} step={0.04} decimals={2} unit="s" reset={0} sliderMax={Math.min(maxS, 5)}
        onChange={(v) => updateClip(clip.id, (c) => void (c.fadeIn = Math.min(c.duration, secondsToFrames(v, fps))), `fi:${clip.id}`)} />
      <PropRow label="Ausblenden" value={framesToSeconds(clip.fadeOut, fps)} min={0} max={maxS} step={0.04} decimals={2} unit="s" reset={0} sliderMax={Math.min(maxS, 5)}
        onChange={(v) => updateClip(clip.id, (c) => void (c.fadeOut = Math.min(c.duration, secondsToFrames(v, fps))), `fo:${clip.id}`)} />
      <button className="btn small" onClick={crossfadeSelected} title="Setzt Aus-/Einblendung passend zur Überlappung mit einem Clip auf einer anderen Spur">
        Crossfade mit überlappendem Clip
      </button>
    </Section>
  );
}

/** Übergang am Clip-Anfang (side = 'in') oder -Ende ('out'). Gepaarte Übergänge werden auf den Nachbarclip gespiegelt. */
function TransitionRow({ clip, side }: { clip: Clip; side: 'in' | 'out' }) {
  const project = useProject((s) => s.project);
  const fps = project.fps;
  const nb = neighbors(project, clip)[side === 'in' ? 'prev' : 'next'];
  const t = side === 'in' ? clip.transitionIn : clip.transitionOut;
  const isAudio = isSound(clip);
  const options: { label: string; value: TransitionKind | 'none' }[] = [
    { label: 'Kein Übergang', value: 'none' },
    { label: side === 'in' ? 'Einblenden (Fade)' : 'Ausblenden (Fade)', value: 'fade' },
  ];
  if (nb) {
    options.push({ label: isAudio ? 'Crossfade' : 'Cross-Dissolve', value: 'dissolve' });
    if (!isAudio) options.push(...CUT_TRANSITIONS.slice(1).map((value) => ({ label: TRANSITION_LABELS[value], value })));
  }
  const kind: TransitionKind | 'none' = t?.kind ?? 'none';
  const max = t ? maxTransitionFrames(clip, t.kind, nb) : clip.duration;
  const label = side === 'in' ? 'Anfang' : 'Ende';
  const gpu = isGpu(t?.kind);
  const apart = nb && (clip.kind === 'adjustment' || nb.kind === 'adjustment' || (clip.blend ?? 'normal') !== (nb.blend ?? 'normal'));
  return (
    <>
      <SelectRow
        label={label}
        reset={'none' as typeof kind}
        value={kind}
        options={options}
        onChange={(v) => {
          if (v === 'none') setClipTransition(clip.id, side, null);
          else setClipTransition(clip.id, side, { kind: v, duration: t?.duration ?? defaultTransitionFrames(fps) });
        }}
      />
      {t && (
        <PropRow
          label="Dauer"
          value={framesToSeconds(t.duration, fps)}
          min={framesToSeconds(1, fps)}
          max={framesToSeconds(max, fps)}
          step={0.04}
          decimals={2}
          unit="s"
          sliderMax={Math.min(framesToSeconds(max, fps), 5)}
          onChange={(v) => setClipTransition(clip.id, side, { kind: t.kind, duration: Math.max(1, secondsToFrames(v, fps)) }, `trd:${clip.id}:${side}`)}
        />
      )}
      {gpu && apart && <p className="hint">Mit Einstellungsebenen und bei verschiedenen Mischmodi wird daraus eine Überblendung.</p>}
      {gpu && !apart && !detectGl().webgl2 && <p className="hint warn">Dieses Gerät hat kein WebGL2. Hier erscheint dafür eine Überblendung, auch im Export.</p>}
    </>
  );
}

function TransitionSection({ clip }: { clip: Clip }) {
  if (clip.kind === 'caption') return null;
  return (
    <Section title={`Übergänge (${isSound(clip) ? 'Strg+Umschalt+D' : 'Strg+D'} = Standard)`}>
      <TransitionRow clip={clip} side="in" />
      <TransitionRow clip={clip} side="out" />
    </Section>
  );
}

const SPEED_PRESETS = [0.5, 1, 2];

function SpeedSection({ clip }: { clip: Clip }) {
  const fps = useProject((s) => s.project.fps);
  // Beim Bild zählt der verknüpfte Ton
  const sound = useProject((s) => hasSound(clip) || linkedPartners(s.project, clip.id).some(hasSound));
  if (!isTimed(clip)) return null;
  const speed = clipSpeed(clip);
  const rev = clipReverse(clip);
  const hold = clip.holdPitch === true;
  return (
    <Section title="Geschwindigkeit">
      <div className="speed-presets">
        {SPEED_PRESETS.map((v) => (
          <button key={v} className={`btn small ${Math.abs(speed - v) < 1e-9 ? 'primary' : ''}`} onClick={() => setClipSpeed(clip.id, v)} title={`Tempo ${v * 100} %`}>
            {v * 100} %
          </button>
        ))}
        <button className="btn small" onClick={() => commands.exec('clip.speed')} title="Geschwindigkeit/Dauer mit Nachrücken der folgenden Clips (Strg+R)">Dauer …</button>
      </div>
      <PropRow label="Tempo" value={speed * 100} min={SPEED_MIN * 100} max={SPEED_MAX * 100} sliderMax={400} step={5} decimals={1} unit="%" reset={100} onChange={(v) => setClipSpeed(clip.id, v / 100, `speed:${clip.id}`)} />
      <CheckRow label="Rückwärts" checked={rev} onChange={(v) => setClipReverse(clip.id, v)} />
      {sound && <CheckRow label="Tonhöhe halten" checked={hold} onChange={(v) => setHoldPitch([clip.id], v)} />}
      <p className="hint">
        Länge {framesToSeconds(clip.duration, fps).toFixed(2)} s · Quelle {framesToSeconds(sourceSpan(clip), fps).toFixed(2)} s
        {sound && speed !== 1 && !hold ? ' · Tonhöhe folgt dem Tempo' : ''}
      </p>
      {sound && hold && (speed < 0.5 || speed > 2) && <p className="hint">{speed < 0.5 ? 'Bei so tiefem Tempo klingt der Ton körnig.' : 'Bei so hohem Tempo fallen Silben und Schläge weg.'}</p>}
      {rev && isSound(clip) && !audioPlayer.handles(sourceIdOf(clip)!) && (
        <p className="hint warn">Dieser Ton lässt sich im Browser nicht stückweise lesen: rückwärts ist er in der Vorschau nicht zu hören, der Export enthält ihn.</p>
      )}
    </Section>
  );
}

function ColorFxSection({ clip }: { clip: Clip }) {
  const luts = useProject((s) => s.project.luts);
  const fileRef = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState('');
  if (isSound(clip)) return null;
  const fx = resolveFx(clip.fx);
  const blend = normalizeBlend(clip.blend);
  const gl = detectGl().webgl2;
  const lutList = Object.values(luts ?? {});
  const active = !fxIsNeutral(fx, !!(fx.lutId && luts?.[fx.lutId])) || blend !== 'normal';
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setErr('');
    try {
      const id = importLut(f.name, await f.text());
      setClipFx(clip.id, { lutId: id, lutIntensity: 1 });
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <Section title="Farbe & Effekte">
      <SelectRow label="Mischmodus" reset={'normal' as typeof blend} value={blend} options={BLEND_MODES.map((b) => ({ label: b.label, value: b.id }))} onChange={(v) => setBlendMode(clip.id, v)} />
      {FX_RANGES.filter((r) => r.key !== 'lutIntensity').map((r) => (
        <PropRow
          key={r.key} label={r.label} value={fx[r.key]} min={r.min} max={r.max} step={r.step} decimals={2} reset={r.neutral}
          onChange={(v) => setClipFx(clip.id, { [r.key]: v }, `fx:${clip.id}:${r.key}`)}
        />
      ))}
      <SelectRow
        label="LUT" value={fx.lutId ?? ''}
        options={[{ label: '– keine –', value: '' }, ...lutList.map((l) => ({ label: `${l.name} (${l.size}³)`, value: l.id }))]}
        onChange={(v) => setClipFx(clip.id, { lutId: v || undefined })}
      />
      {fx.lutId && (
        <PropRow label="LUT-Stärke" value={fx.lutIntensity} min={0} max={1} step={0.01} decimals={2} reset={1} onChange={(v) => setClipFx(clip.id, { lutIntensity: v }, `fx:${clip.id}:lutIntensity`)} />
      )}
      <div className="fx-actions">
        <button className="btn small" onClick={() => fileRef.current?.click()}>.cube importieren…</button>{' '}
        {fx.lutId && <button className="btn small" onClick={() => removeLut(fx.lutId!)} title="LUT aus dem Projekt entfernen">LUT löschen</button>}{' '}
        <button className="btn small" disabled={!active && blend === 'normal'} onClick={() => { resetClipFx(clip.id); setBlendMode(clip.id, 'normal'); }}>Zurücksetzen</button>
        <input ref={fileRef} type="file" accept=".cube,text/plain" hidden onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      {err && <p className="hint warn">{err}</p>}
      {!gl && clip.kind === 'adjustment' && <p className="hint warn">Einstellungsebenen sind nur mit WebGL2 voll wirksam. Hier gilt nur eine Näherung (Belichtung, Kontrast, Sättigung, Weichzeichnen, Mischmodus).</p>}
      {!gl && <p className="hint warn">WebGL2 nicht verfügbar: Canvas-2D-Näherung. Mischmodi, Belichtung, Kontrast, Sättigung und Weichzeichnen wirken, LUT/Temperatur/Tönung/Vignette/Schärfen nicht.</p>}
      <LinearLight />
    </Section>
  );
}

/** Farbraum der ganzen Sequenz, mit Hinweis, was dieses Gerät kann */
function LinearLight() {
  const on = useProject((s) => s.project.colorSpace === 'linear');
  const { webgl2, float } = on ? detectGl() : { webgl2: true, float: true }; // die Prüfung öffnet einen WebGL-Kontext, darum erst bei Bedarf
  return (
    <>
      <CheckRow label="Linear-Light" checked={on} onChange={setLinearLight} />
      <p className="hint">Gilt für die ganze Sequenz: Deckkraft, Überblendungen, Mischmodi, Belichtung und Vignette rechnen mit Licht statt mit kodierten Farbwerten.</p>
      {!webgl2 && <p className="hint warn">Dieses Gerät hat kein WebGL2. Linear-Light wirkt hier nicht, weder in der Vorschau noch im Export.</p>}
      {webgl2 && !float && <p className="hint warn">Dieses Gerät kann dabei nur mit 8 Bit statt mit Gleitkomma rechnen. Feine Verläufe können Stufen zeigen.</p>}
    </>
  );
}

/** Spurgruppen: isoliert = Mischmodi/Einstellungsebenen innen wirken nur auf die Gruppe. */
function GroupsSection() {
  const groups = useProject((s) => s.project.groups) ?? {};
  const tracks = useProject((s) => s.project.tracks);
  const list = groupList({ tracks, groups });
  if (!list.length) return <Section title="Spurgruppen"><p className="hint">Im Spurmenü (⋯) eine Gruppe anlegen, um Spuren isoliert zu rendern.</p></Section>;
  return (
    <Section title="Spurgruppen">
      {list.map((id) => groups[id]).map((g) => (
        <div key={g.id} className="group-box" style={{ marginLeft: (groupPath(groups, g.id).length - 1) * 10 }}>
          <TextRow label="Name" value={g.name} onChange={(v) => setGroupAction(g.id, { name: v })} />
          {list.length > 1 && (
            <SelectRow
              label="Liegt in"
              value={g.parentGroupId ?? ''}
              options={[{ label: 'keiner Gruppe', value: '' }, ...list.filter((id) => canNest({ groups }, g.id, id)).map((id) => ({ label: groupLabel(groups, id), value: id }))]}
              onChange={(v) => nestGroupAction(g.id, v || null)}
              reset=""
            />
          )}
          <CheckRow label="Isoliert" checked={g.isolated} onChange={(v) => setGroupAction(g.id, { isolated: v })} />
          {g.isolated && (
            <>
              <SelectRow label="Mischmodus" value={g.blend ?? 'normal'} options={BLEND_MODES.map((b) => ({ label: b.label, value: b.id }))} onChange={(v) => setGroupAction(g.id, { blend: v })} />
              <PropRow label="Deckkraft" value={(g.opacity ?? 1) * 100} min={0} max={100} unit="%" reset={100} onChange={(v) => setGroupAction(g.id, { opacity: v / 100 }, `grpo:${g.id}`)} />
            </>
          )}
          <p className="hint">{[...tracks.filter((t) => t.groupId === g.id).map((t) => t.name), ...list.filter((id) => groups[id].parentGroupId === g.id).map((id) => `«${groups[id].name}»`)].join(', ')}</p>
          <button className="btn small" onClick={() => ungroupAction(g.id)}>Gruppe auflösen</button>
        </div>
      ))}
    </Section>
  );
}

/** Rolle der gewählten Clips mit Ton (Essential Sound) */
function RoleRow({ ids }: { ids: readonly string[] }) {
  const p = useProject((s) => s.project);
  const clips = ids.map((id) => p.clips[id]).filter((c) => c && hasSound(c));
  if (!clips.length) return null;
  const value = clips.every((c) => c.role === clips[0].role) ? (clips[0].role ?? '') : 'mixed';
  const own = new Set(clips.map((c) => p.tracks.find((t) => t.id === c.trackId)?.role));
  const options = [{ label: own.size === 1 ? `Wie Spur (${roleLabel([...own][0])})` : 'Wie Spur', value: '' }, ...ROLES.map((r) => ({ label: r.label, value: r.id as string }))];
  if (value === 'mixed') options.unshift({ label: 'Verschieden', value });
  return <SelectRow label="Rolle" value={value} options={options} reset="" onChange={(v) => v !== 'mixed' && chooseClipRole(clips.map((c) => c.id), cleanRole(v))} />;
}

function AudioSection({ clip }: { clip: Clip }) {
  const { local, kf } = useKeyed(clip);
  const old = clip.kind === 'video' && hasEmbeddedAudio(clip);
  if (!isSound(clip) && !old) return null; // reine Bild-Clips: der Ton liegt im verknüpften Clip
  const g = resolveGain(clip, local);
  return (
    <Section title="Audio">
      <PropRow label="Pegel" value={Math.max(-96, dbOf(g))} min={-96} max={15} sliderMin={-48} step={0.1} decimals={1} unit="dB" reset={0} onChange={(v) => setGainAtHead(clip.id, gainOf(v))} keyed={kf('gain')} />
      <CurveSection clip={clip} local={local} only="gain" />
      <RoleRow ids={[clip.id]} />
      <button className="btn small" onClick={() => commands.exec('clip.gain')} title="Verstärkung einstellen, anpassen oder normalisieren (G)">Verstärkung …</button>{' '}
      {old && <button className="btn small" onClick={() => void detachAudio([clip.id])}>Ton auf eigene Spur legen</button>}
    </Section>
  );
}

/** Was ein Sequenz-Clip zeigt */
function NestedSection({ clip }: { clip: Clip & { kind: 'sequence' } }) {
  const p = useProject((s) => s.project);
  const view = viewOf(p, clip.sequenceId);
  const name = sequencesOf(p).find((s) => s.id === clip.sequenceId)?.name;
  return (
    <Section title="Sequenz">
      <p className="hint">
        {view ? `«${name}» · ${view.width}×${view.height}, ${view.fps} fps${view.fps !== p.fps ? ` (hier ${p.fps})` : ''}. Sie spielt wie ein Medium; Änderungen darin sind hier sofort zu sehen.` : 'Diese Sequenz gibt es nicht mehr.'}
      </p>
      {view && <button className="btn small" onClick={() => openNested(clip.id)}>Sequenz öffnen</button>}
    </Section>
  );
}

function TextSection({ clip }: { clip: Clip & { kind: 'text' } }) {
  const t = clip.text;
  const set = (patch: Partial<TextContent>) => updateClip(clip.id, (c) => c.kind === 'text' && Object.assign(c.text, patch), `txt:${clip.id}`);
  return (
    <Section title="Text">
      <TextRow label="Text" value={t.text} multiline onChange={(v) => set({ text: v })} />
      <SelectRow label="Schrift" value={t.fontFamily} options={FONT_FAMILIES} onChange={(v) => set({ fontFamily: v })} />
      <PropRow label="Grösse" value={t.fontSize} min={8} max={400} unit="px" reset={makeTextContent().fontSize} onChange={(v) => set({ fontSize: v })} />
      <ColorRow label="Farbe" value={t.color} onChange={(v) => set({ color: v })} />
      <CheckRow label="Fett" checked={t.bold} onChange={(v) => set({ bold: v })} />
      <SelectRow label="Ausrichtung" value={t.align} options={[{ label: 'Links', value: 'left' }, { label: 'Zentriert', value: 'center' }, { label: 'Rechts', value: 'right' }]} onChange={(v) => set({ align: v })} />
      <CheckRow label="Hintergrund" checked={t.background !== null} onChange={(v) => set({ background: v ? '#000000' : null })} />
      {t.background !== null && (
        <>
          <ColorRow label="Hintergrundfarbe" value={t.background} onChange={(v) => set({ background: v })} />
          <PropRow label="Hintergr.-Deckkraft" value={t.bgOpacity * 100} min={0} max={100} unit="%" reset={makeTextContent().bgOpacity * 100} onChange={(v) => set({ bgOpacity: v / 100 })} />
        </>
      )}
    </Section>
  );
}

/** Gewählter Schnittpunkt: Trimmart und Frame-Schritte */
function EdgePanel() {
  const edges = useUI((s) => s.edges);
  if (!edges) return null;
  const names = { trim: 'Trimmen (Lücke bleibt)', ripple: 'Ripple (Folgendes rückt mit)', roll: 'Rollen (beide Seiten)' } as const;
  return (
    <Section title="Schnittpunkt">
      <SelectRow label="Trimmart" value={edges.type} options={(['trim', 'ripple', 'roll'] as const).map((v) => ({ label: names[v], value: v }))} onChange={(type) => useUI.getState().selectEdges(edges.refs, type, edges.exact)} />
      <div className="fx-actions">
        {[-5, -1, 1, 5].map((d) => <button key={d} className="btn small mono" onClick={() => void trimSelected(d)} title={`${Math.abs(d)} Frame${Math.abs(d) > 1 ? 's' : ''} nach ${d < 0 ? 'links' : 'rechts'} (Strg${Math.abs(d) > 1 ? '+Umschalt' : ''}+${d < 0 ? '←' : '→'})`}>{d > 0 ? '+' : '−'}{Math.abs(d)}</button>)}
        <button className="btn small" onClick={cycleTrim} title="Trimmart wechseln (Umschalt+T)">Wechseln</button>
        <button className="btn small" onClick={() => { applyTransition('video'); }} title="Strg+D">Überblendung</button>
      </div>
    </Section>
  );
}

export function Inspector() {
  const picked = useUI((s) => s.selection);
  const transition = useUI((s) => s.transition);
  const edges = useUI((s) => s.edges);
  const trClip = useProject((s) => (transition ? s.project.clips[transition.clipId] : undefined));
  const selection = picked;
  // Ein verknüpftes Paar (Bild + Ton) zeigt die Eigenschaften des zuerst gewählten Clips
  const clip = useProject((s) => {
    if (selection.length === 0) return undefined;
    const first = s.project.clips[selection[0]];
    if (selection.length === 1) return first;
    const l = first?.link;
    return l && selection.every((id) => s.project.clips[id]?.link === l) ? first : undefined;
  });
  const pair = !!clip && selection.length > 1;
  const asset = useProject((s) => (clip && (clip.kind === 'video' || clip.kind === 'audio' || clip.kind === 'image') ? s.project.assets[clip.assetId] : undefined));

  let body;
  if (selection.length === 0 && transition && trClip) {
    body = (
      <Section title="Übergang">
        <TransitionRow clip={trClip} side={transition.side} />
        <p className="hint">Am Rand des Übergangs in der Timeline ziehen ändert die Dauer, Entf löscht ihn.</p>
      </Section>
    );
  } else if (selection.length === 0 && edges) {
    body = <EdgePanel />;
  } else if (selection.length === 0) {
    body = (
      <>
        <p className="empty">Clip auswählen, um Eigenschaften zu bearbeiten.<br />Doppelklick auf ein Medium in der Media-Bin öffnet es im Quellmonitor.</p>
        <Section title="Sequenz"><LinearLight /></Section>
        <GroupsSection />
      </>
    );
  } else if (!clip) {
    body = (
      <div className="insp-multi">
        <p>{selection.length} Clips ausgewählt</p>
        <RoleRow ids={selection} />
        <button className="btn small" onClick={duplicateSelection}>Duplizieren</button>{' '}
        <button className="btn small" onClick={() => commands.exec('clip.speed')}>Geschwindigkeit …</button>{' '}
        <button className="btn small" onClick={() => commands.exec('clip.gain')}>Verstärkung …</button>{' '}
        <button className="btn small danger" onClick={() => deleteSelection(false)}>Löschen</button>
      </div>
    );
  } else {
    body = (
      <>
        <Section title="Clip">
          <TextRow label="Name" value={clip.name} onChange={(v) => updateClip(clip.id, (c) => void (c.name = v), `name:${clip.id}`)} />
          {pair && (
            <div className="meta">
              Verknüpft mit {isSound(clip) ? 'Bild' : 'Ton'}-Clip · Anzeige: {isSound(clip) ? 'Ton' : 'Bild'}{' '}
              <button className="btn small" onClick={() => void unlinkSelection()}>Verknüpfung lösen</button>
            </div>
          )}
          {asset && <div className="meta">{asset.name}{asset.width ? ` · ${asset.width}×${asset.height}` : ''}</div>}
        </Section>
        {clip.kind === 'sequence' && <NestedSection clip={clip} />}
        {clip.kind === 'text' && <TextSection clip={clip} />}
        {clip.kind === 'lowerThird' && <LowerThirdPanel clip={clip} />}
        {clip.kind === 'caption' && <CaptionPanel clip={clip} />}
        <TransformSection clip={clip} />
        <TransitionSection clip={clip} />
        <FadeSection clip={clip} />
        <SpeedSection clip={clip} />
        <ColorFxSection clip={clip} />
        <AudioSection clip={clip} />
        <Section title="Aktionen">
          <button className="btn small" onClick={duplicateSelection}>Duplizieren</button>{' '}
          <button className="btn small danger" onClick={() => deleteSelection(false)}>Löschen</button>
        </Section>
      </>
    );
  }
  return (
    <Panel id="inspector" className="inspector">
      <div className="panel-title">Inspector</div>
      <div className="panel-body">{body}</div>
    </Panel>
  );
}
