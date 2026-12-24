import { useId, type ReactNode } from 'react';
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

/** Zurücksetzen nach eigener Regel statt auf einen festen Wert (z. B. «wie die Spur») */
export interface OwnReset {
  /** weicht ab, lässt sich also zurücksetzen */
  on: boolean;
  run: () => void;
  title: string;
}

/** Kleiner «↺»-Knopf; bleibt unsichtbar (aber im Layout), solange nichts zurückzusetzen ist. */
export function ResetBtn({ on, run, title }: OwnReset) {
  return (
    <button className="icon-btn kf-btn reset-btn" style={{ visibility: on ? 'visible' : 'hidden' }} tabIndex={on ? 0 : -1} title={title} aria-label={title} onClick={once(run)}>
      ↺
    </button>
  );
}

/** `reset` einer Zeile: fester Standardwert oder eigene Regel */
function resetOf<T extends string | number | boolean>(reset: T | OwnReset | undefined, onChange: (v: T) => void, differs: (std: T) => boolean): OwnReset | null {
  if (reset === undefined) return null;
  return typeof reset === 'object' ? reset : { on: differs(reset), run: () => onChange(reset), title: 'Auf Standard zurücksetzen' };
}
/** Zeilen mit eigener Regel tragen `own` (eigener Wert) oder `inherit` (übernommen) */
export const rowClass = (base: string, reset: unknown) => (typeof reset === 'object' && reset ? `${base} ${(reset as OwnReset).on ? 'own' : 'inherit'}` : base);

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
  /** Standardwert (in Anzeigeeinheit) oder eigene Regel: zeigt «↺» zum Zurücksetzen dieses Parameters, solange der Wert abweicht */
  reset?: number | OwnReset;
  /** Wertebereich des Sliders enger als Eingabefeld */
  sliderMin?: number;
  sliderMax?: number;
}) {
  const { label, value, min, max, step = 1, decimals = 0, unit, onChange, keyed } = props;
  const reset = resetOf(props.reset, onChange, (std) => Math.abs(value - std) > 10 ** -(decimals + 1));
  return (
    <div className={rowClass('prop-row', props.reset)}>
      <label onDoubleClick={reset ? once(reset.run) : undefined} title={reset ? `Doppelklick: ${reset.title[0].toLowerCase()}${reset.title.slice(1)}` : undefined}>{label}</label>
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
          {reset && <ResetBtn {...reset} />}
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
        <span className="kf">{reset && <ResetBtn {...reset} />}</span>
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

export function SelectRow<T extends string | number>({ label, value, options, onChange, reset }: { label: string; value: T; options: { label: string; value: T }[]; onChange: (v: T) => void; reset?: T | OwnReset }) {
  const r = resetOf(reset, onChange, (std) => value !== std);
  return (
    <div className={rowClass('field-row', reset)}>
      <label>{label}</label>
      <select className={r ? 'with-reset' : undefined}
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
      {r && <ResetBtn {...r} />}
    </div>
  );
}

export function ColorRow({ label, value, onChange, reset }: { label: string; value: string; onChange: (v: string) => void; reset?: string | OwnReset }) {
  const r = resetOf(reset, onChange, (std) => value.toLowerCase() !== std.toLowerCase());
  return (
    <div className={rowClass('field-row', reset)}>
      <label>{label}</label>
      <span className="color-field"><input type="color" value={value} onChange={(e) => onChange(e.target.value)} /> <span className="mono">{value}</span></span>
      {r && <ResetBtn {...r} />}
    </div>
  );
}

export function CheckRow({ label, checked, onChange, reset }: { label: string; checked: boolean; onChange: (v: boolean) => void; reset?: boolean | OwnReset }) {
  const r = resetOf(reset, onChange, (std) => checked !== std);
  const id = useId();
  return (
    <div className={rowClass('field-row', reset)}>
      <label htmlFor={id}>{label}</label>
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {r && <ResetBtn {...r} />}
    </div>
  );
}
