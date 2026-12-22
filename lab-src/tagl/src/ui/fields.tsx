import type { ReactNode } from 'react';
import { useProject } from '../store/projectStore';
import { Icon } from './Icon';

/** Zurücksetzen ist immer ein eigener Undo-Schritt – auch direkt nach dem Schieben desselben Reglers. */
const once = (fn: () => void) => () => {
  const { breakCoalesce } = useProject.getState();
  breakCoalesce();
  fn();
  breakCoalesce();
};

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="insp-section">
      <h4>{title}</h4>
      {children}
    </section>
  );
}

/** Kleiner «↺»-Knopf; bleibt unsichtbar (aber im Layout), solange nichts zurückzusetzen ist. */
export function ResetBtn({ show, onClick }: { show: boolean; onClick: () => void }) {
  return (
    <button className="icon-btn kf-btn reset-btn" style={{ visibility: show ? 'visible' : 'hidden' }} tabIndex={show ? 0 : -1} title="Auf Standard zurücksetzen" aria-label="Auf Standard zurücksetzen" onClick={once(onClick)}>
      ↺
    </button>
  );
}

const round = (v: number, d: number) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : 0);

export function PropRow(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  decimals?: number;
  unit?: string;
  onChange: (v: number) => void;
  /** Keyframe-Steuerung (optional) */
  keyed?: { has: boolean; atHead: boolean; onToggle: () => void; onClear: () => void; count?: number; onPrev?: () => void; onNext?: () => void; curveActive?: boolean; onCurve?: () => void };
  /** Standardwert (in Anzeigeeinheit): zeigt «↺» zum Zurücksetzen dieses Parameters, solange der Wert abweicht */
  reset?: number;
  /** Wertebereich des Sliders enger als Eingabefeld */
  sliderMin?: number;
  sliderMax?: number;
}) {
  const { label, value, min, max, step = 1, decimals = 0, unit, onChange, keyed, reset } = props;
  const changed = reset !== undefined && Math.abs(value - reset) > 10 ** -(decimals + 1);
  return (
    <div className="prop-row">
      <label onDoubleClick={reset !== undefined ? once(() => onChange(reset)) : undefined} title={reset !== undefined ? 'Doppelklick: auf Standard zurücksetzen' : undefined}>{label}</label>
      <input
        type="range"
        min={props.sliderMin ?? min}
        max={props.sliderMax ?? max}
        step={step}
        value={Math.max(props.sliderMin ?? min, Math.min(props.sliderMax ?? max, value))}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
      <input
        className="num"
        type="number"
        step={step}
        min={min}
        max={max}
        value={round(value, decimals)}
        onChange={(e) => {
          const v = parseFloat(e.target.value);
          if (Number.isFinite(v)) onChange(Math.max(min, Math.min(max, v)));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur(); // danach greifen die Tastenkürzel wieder
        }}
      />
      <span className="unit">{unit ?? ''}</span>
      {keyed ? (
        <span className="kf">
          {reset !== undefined && <ResetBtn show={changed} onClick={() => onChange(reset)} />}
          {keyed.has && keyed.onPrev && (
            <button className="icon-btn kf-btn" title="Zum vorigen Keyframe" onClick={keyed.onPrev}>
              ‹
            </button>
          )}
          <button
            className={`icon-btn kf-btn ${keyed.atHead ? 'on' : keyed.has ? 'has' : ''}`}
            title={keyed.atHead ? 'Keyframe am Playhead entfernen' : 'Keyframe am Playhead setzen'}
            onClick={keyed.onToggle}
          >
            <Icon name={keyed.atHead ? 'diamondFill' : 'diamond'} size={12} />
          </button>
          {keyed.has && keyed.onNext && (
            <button className="icon-btn kf-btn" title="Zum nächsten Keyframe" onClick={keyed.onNext}>
              ›
            </button>
          )}
          {(keyed.count ?? 0) >= 2 && keyed.onCurve && (
            <button className={`icon-btn kf-btn ${keyed.curveActive ? 'on' : ''}`} title="Kurve zwischen den Keyframes bearbeiten" onClick={keyed.onCurve}>
              ∿
            </button>
          )}
          {keyed.has && (
            <button className="icon-btn" title="Alle Keyframes dieser Eigenschaft löschen" onClick={keyed.onClear}>
              <Icon name="x" size={11} />
            </button>
          )}
        </span>
      ) : (
        <span className="kf">{reset !== undefined && <ResetBtn show={changed} onClick={() => onChange(reset)} />}</span>
      )}
    </div>
  );
}

export function TextRow({ label, value, onChange, multiline }: { label: string; value: string; onChange: (v: string) => void; multiline?: boolean }) {
  return (
    <div className="field-row">
      <label>{label}</label>
      {multiline ? <textarea rows={2} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') e.currentTarget.blur(); }} /> : <input type="text" value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur(); }} />}
    </div>
  );
}

export function SelectRow<T extends string | number>({ label, value, options, onChange, reset }: { label: string; value: T; options: { label: string; value: T }[]; onChange: (v: T) => void; reset?: T }) {
  return (
    <div className="field-row">
      <label>{label}</label>
      <select className={reset !== undefined ? 'with-reset' : undefined}
        value={String(value)}
        onChange={(e) => {
          const o = options.find((x) => String(x.value) === e.target.value);
          if (o) onChange(o.value);
        }}
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
      {reset !== undefined && <ResetBtn show={value !== reset} onClick={() => onChange(reset)} />}
    </div>
  );
}

export function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="field-row">
      <label>{label}</label>
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} />
      <span className="mono">{value}</span>
    </div>
  );
}

export function CheckRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="field-row">
      <label>{label}</label>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </div>
  );
}
