/**
 * Inspector-Panel für Einblender: Tabs Inhalt · Stil · Animation · Vorlagen.
 * Jede Änderung geht über updateClip mit eigenem coalesce-Schlüssel pro Feld (ein Undo-Schritt pro Drag/Tippen);
 * «Vorlage anwenden» ist ein einzelner Undo-Schritt.
 */
import { useState } from 'react';
import type { Clip, LowerThirdAnim, LowerThirdContent, LowerThirdStyle, LowerThirdTemplateId } from '../model/types';
import { FONT_FAMILIES, LOWER_THIRD_PRESETS } from '../model/defaults';
import { LT_ALIGNS, LT_ANIMS, LT_LIMITS, applyStyle, extractStyle } from '../model/lowerThird';
import { framesToSeconds, secondsToFrames } from '../model/timecode';
import { useProject } from '../store/projectStore';
import { useUI } from '../store/uiStore';
import { useTemplates } from '../store/templateStore';
import { updateClip } from '../store/actions';
import { ColorRow, PropRow, Section, SelectRow, TextRow } from './fields';

type LTClip = Clip & { kind: 'lowerThird' };
type Tab = 'content' | 'style' | 'anim' | 'tpl';
const TABS: { id: Tab; label: string }[] = [
  { id: 'content', label: 'Inhalt' },
  { id: 'style', label: 'Stil' },
  { id: 'anim', label: 'Animation' },
  { id: 'tpl', label: 'Vorlagen' },
];

const WEIGHTS = [
  { label: 'Leicht (300)', value: 300 },
  { label: 'Normal (400)', value: 400 },
  { label: 'Mittel (500)', value: 500 },
  { label: 'Halbfett (600)', value: 600 },
  { label: 'Fett (700)', value: 700 },
  { label: 'Extrafett (800)', value: 800 },
  { label: 'Schwarz (900)', value: 900 },
];

export function LowerThirdPanel({ clip }: { clip: LTClip }) {
  const [tab, setTab] = useState<Tab>('content');
  const fps = useProject((s) => s.project.fps);
  const l = clip.lowerThird;
  const set = (patch: Partial<LowerThirdContent>) =>
    updateClip(clip.id, (c) => c.kind === 'lowerThird' && Object.assign(c.lowerThird, patch), `lt:${clip.id}:${Object.keys(patch).join(',')}`);
  const seconds = (frames: number) => framesToSeconds(frames, fps);

  return (
    <section className="insp-section lt-panel">
      <h4>Einblender</h4>
      <div className="lt-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'content' && (
        <>
          <TextRow label="Hauptzeile" value={l.title} onChange={(v) => set({ title: v })} />
          <TextRow label="Unterzeile" value={l.subtitle} onChange={(v) => set({ subtitle: v })} />
          <TextRow label="Label / Tag" value={l.tag} onChange={(v) => set({ tag: v })} />
        </>
      )}

      {tab === 'style' && (
        <>
          <SelectRow label="Grundform" value={l.template} options={(Object.keys(LOWER_THIRD_PRESETS) as LowerThirdTemplateId[]).map((id) => ({ label: LOWER_THIRD_PRESETS[id].label, value: id }))} onChange={(v) => set({ template: v })} />
          <SelectRow label="Schrift" value={l.fontFamily} options={fontOptions(l.fontFamily)} onChange={(v) => set({ fontFamily: v })} />
          <PropRow label="Schriftgrösse" value={l.titleSize} min={LT_LIMITS.titleSize[0]} max={LT_LIMITS.titleSize[1]} unit="px" onChange={(v) => set({ titleSize: v })} />
          <SelectRow label="Gewicht" value={l.fontWeight} options={WEIGHTS} onChange={(v) => set({ fontWeight: v })} />
          <PropRow label="Zeilenabstand" value={l.lineHeight} min={LT_LIMITS.lineHeight[0]} max={LT_LIMITS.lineHeight[1]} step={0.05} decimals={2} onChange={(v) => set({ lineHeight: v })} />
          <PropRow label="Innenabstand" value={l.padding} min={LT_LIMITS.padding[0]} max={LT_LIMITS.padding[1]} unit="px" onChange={(v) => set({ padding: v })} />
          <PropRow label="Eckenradius" value={l.radius} min={LT_LIMITS.radius[0]} max={LT_LIMITS.radius[1]} unit="px" onChange={(v) => set({ radius: v })} />
          <SelectRow label="Ausrichtung" value={l.align} options={LT_ALIGNS} onChange={(v) => set({ align: v })} />
          <ColorRow label="Hauptzeile" value={l.textColor} onChange={(v) => set({ textColor: v })} />
          <ColorRow label="Unterzeile" value={l.subColor} onChange={(v) => set({ subColor: v })} />
          <ColorRow label="Tag" value={l.tagColor} onChange={(v) => set({ tagColor: v })} />
          <ColorRow label="Akzentfarbe" value={l.accent} onChange={(v) => set({ accent: v })} />
          <ColorRow label="Hintergrund" value={l.bgColor} onChange={(v) => set({ bgColor: v })} />
          <PropRow label="Deckkraft" value={l.bgOpacity * 100} min={0} max={100} unit="%" onChange={(v) => set({ bgOpacity: v / 100 })} />
        </>
      )}

      {tab === 'anim' && (
        <>
          <SelectRow label="Animation" value={l.anim} options={LT_ANIMS} onChange={(v: LowerThirdAnim) => set({ anim: v })} />
          <PropRow label="Einblenden" value={seconds(l.animIn)} min={0} max={5} step={0.04} decimals={2} unit="s" onChange={(v) => set({ animIn: secondsToFrames(v, fps) })} />
          <PropRow label="Ausblenden" value={seconds(l.animOut)} min={0} max={5} step={0.04} decimals={2} unit="s" onChange={(v) => set({ animOut: secondsToFrames(v, fps) })} />
          <p className="hint">{l.animIn} / {l.animOut} Frames. Die Ausblendung läuft mit demselben Stil rückwärts.</p>
        </>
      )}

      {tab === 'tpl' && <TemplateTab clip={clip} />}
    </section>
  );
}

function fontOptions(current: string) {
  return FONT_FAMILIES.some((f) => f.value === current) ? FONT_FAMILIES : [...FONT_FAMILIES, { label: 'Eigene Schrift', value: current }];
}

/* ------------------------------------------------------------------ Vorlagen */

function TemplateTab({ clip }: { clip: LTClip }) {
  const templates = useTemplates((s) => s.templates);
  const persisted = useTemplates((s) => s.persisted);
  const [pick, setPick] = useState<string>('builtin:bar');
  const [name, setName] = useState('');

  const options = [
    ...(Object.keys(LOWER_THIRD_PRESETS) as LowerThirdTemplateId[]).map((id) => ({ label: `${LOWER_THIRD_PRESETS[id].label} (Standard)`, value: `builtin:${id}` })),
    ...templates.map((t) => ({ label: t.name, value: `custom:${t.id}` })),
  ];
  const styleOf = (key: string): LowerThirdStyle | null => {
    if (key.startsWith('builtin:')) return extractStyle(LOWER_THIRD_PRESETS[key.slice(8) as LowerThirdTemplateId].content);
    return templates.find((t) => `custom:${t.id}` === key)?.style ?? null;
  };
  const apply = () => {
    const style = styleOf(pick);
    if (!style) return;
    updateClip(clip.id, (c) => void (c.kind === 'lowerThird' && (c.lowerThird = applyStyle(c.lowerThird, style))));
    useUI.getState().toast('Vorlage angewendet – Texte bleiben erhalten');
  };
  const save = () => {
    useTemplates.getState().add(name || 'Eigene Vorlage', clip.lowerThird);
    setName('');
    useUI.getState().toast('Vorlage gespeichert');
  };

  return (
    <>
      <SelectRow label="Vorlage" value={pick} options={options} onChange={setPick} />
      <div className="field-row">
        <label />
        <button className="btn small" onClick={apply} title="Übernimmt Stil und Animation, behält Haupt-/Unterzeile und Tag">Vorlage anwenden</button>
      </div>
      <div className="field-row">
        <label>Neue Vorlage</label>
        <input type="text" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
      </div>
      <div className="field-row">
        <label />
        <button className="btn small" onClick={save}>Als Vorlage speichern</button>
      </div>
      {!persisted && <p className="hint warn-text">Vorlagen konnten nicht im Browser gespeichert werden (Speicher voll oder gesperrt).</p>}
      {templates.length > 0 && (
        <div className="lt-tpl-list">
          <div className="group-title">Eigene Vorlagen</div>
          {templates.map((t) => (
            <TemplateRow key={t.id} id={t.id} name={t.name} accent={t.style.accent} />
          ))}
        </div>
      )}
      <p className="hint">Eigene Vorlagen liegen im Browser (localStorage) und gelten für alle Projekte.</p>
    </>
  );
}

function TemplateRow({ id, name, accent }: { id: string; name: string; accent: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const { rename, duplicate, remove } = useTemplates.getState();
  const commit = () => {
    if (draft !== null) rename(id, draft);
    setDraft(null);
  };
  return (
    <div className="lt-tpl-row">
      <span className="swatch" style={{ background: accent }} />
      <input
        type="text"
        value={draft ?? name}
        aria-label="Vorlagenname"
        onFocus={() => setDraft(name)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setDraft(null);
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      <button className="btn small" title="Duplizieren" onClick={() => duplicate(id)}>⧉</button>
      <button className="btn small danger" title="Löschen" onClick={() => remove(id)}>✕</button>
    </div>
  );
}
