/**
 * Audio-Mixer: ein Kanalzug pro Audio-/Videospur, Aux-Busse mit ihren Effekten (sobald gebraucht) und Master. Pegelanzeigen: Meters.tsx.
 * Alle Regler gehen über store/actions (coalesce) → ein Undo-Schritt pro Drag.
 */
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { useProject } from '../store/projectStore';
import { useUI } from '../store/uiStore';
import type { BusFx, BusId, Track, TrackCompressor } from '../model/types';
import { BUS_IDS, EQ_RANGE_DB, FADER_MAX_DB, FADER_MIN_DB, anySolo, busInUse, busOf, clampTrackGain, dbToFader, dbToLin, faderToDb, formatDb, hasAudio, linToDb, masterGainOf, sendGainOf } from '../model/audioMix';
import { BUS_FX_RANGE, DEFAULT_BUS_FX, isBusFxActive, normalizeBusFx } from '../model/busFx';
import { COMP_RANGE, DEFAULT_COMPRESSOR, isCompressing, normalizeCompressor } from '../model/compressor';
import { clearSolo, resetBus, resetTrackMix, seekTrackKey, setBusFx, setBusGain, setMasterGain, setTrackCompressor, setTrackEq, setTrackGain, setTrackPan, setTrackSend, toggleBusMute, toggleTrackKey, toggleTrackMute, toggleTrackSolo } from '../store/actions';
import { useTransport } from '../store/transportStore';
import { audioGraph } from '../engine/audio';
import { hasEmbeddedAudio } from '../model/links';
import { meters } from '../engine/meters';
import { MeterView, ReductionView, useMeters } from './Meters';
import { Icon } from './Icon';
import { useTrackLevel } from './trackLevel';
import { measureProjectLoudness, type LoudnessReport } from '../export/loudnessRun';
import { TARGET_LUFS, formatLufs, gainToTarget } from '../model/loudness';

/* ------------------------------------------------------------------- Regler */

function Knob({ label, value, min, max, center = 0, log = false, unit, decimals = 1, format, onChange, onReset, title }: {
  label: string; value: number; min: number; max: number; center?: number; unit?: string; decimals?: number; format?: (v: number) => string;
  /** gleiche Wege = gleiche Verhältnisse (Zeiten, Ratio) */
  log?: boolean;
  onChange: (v: number) => void; onReset: () => void; title?: string;
}) {
  /** Reglerstellung 0…1 */
  const pos = (v: number) => (log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min));
  const at = (p: number) => {
    const t = Math.min(1, Math.max(0, p));
    return log ? min * (max / min) ** t : min + t * (max - min);
  };
  const drag = useRef<{ y: number; p: number } | null>(null);
  const ang = (v: number) => -135 + pos(v) * 270;
  const pt = (a: number, r: number) => [16 + r * Math.sin((a * Math.PI) / 180), 16 - r * Math.cos((a * Math.PI) / 180)];
  const [x0, y0] = pt(ang(center), 12);
  const [x1, y1] = pt(ang(value), 12);
  const [nx, ny] = pt(ang(value), 7);
  const sweep = ang(value) >= ang(center);
  const large = Math.abs(ang(value) - ang(center)) > 180 ? 1 : 0;
  const text = format ? format(value) : `${value > 0 && min < 0 ? '+' : ''}${value.toFixed(decimals)}${unit ?? ''}`;
  return (
    <div className="knob" title={title ?? `${label}: ${text} (Doppelklick: zurücksetzen, Umschalt: fein)`}>
      <svg
        width="32" height="32" viewBox="0 0 32 32" role="slider" tabIndex={0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={text}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, p: pos(value) }; }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          onChange(at(drag.current.p + (drag.current.y - e.clientY) / (e.shiftKey ? 600 : 120)));
        }}
        onPointerUp={() => (drag.current = null)}
        onDoubleClick={onReset}
        onKeyDown={(e) => {
          const st = 1 / (e.shiftKey ? 200 : 40);
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); onChange(at(pos(value) + st)); }
          if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); onChange(at(pos(value) - st)); }
          if (e.key === 'Home' || e.key === 'Delete') onReset();
        }}
      >
        <path d={`M ${pt(-135, 12)} A 12 12 0 1 1 ${pt(135, 12)}`} className="k-track" />
        {Math.abs(value - center) > 1e-6 && <path d={`M ${x0} ${y0} A 12 12 0 ${large} ${sweep ? 1 : 0} ${x1} ${y1}`} className="k-val" />}
        <line x1="16" y1="16" x2={nx} y2={ny} className="k-needle" />
      </svg>
      <span className="k-label">{label}</span>
      <span className="k-text">{text}</span>
    </div>
  );
}

function Fader({ gain, onChange, onReset, onGrab, onRelease, title = 'Pegel (Doppelklick: 0 dB)' }: { gain: number; onChange: (g: number) => void; onReset: () => void; onGrab?: () => void; onRelease?: () => void; title?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = dbToFader(linToDb(gain));
  const setFromY = (clientY: number) => {
    const r = ref.current!.getBoundingClientRect();
    const p = 1 - (clientY - r.top) / r.height;
    const db = faderToDb(Math.min(1, Math.max(0, p)));
    onChange(clampTrackGain(Math.abs(db) < 0.4 ? 1 : dbToLin(db))); // rastet bei 0 dB ein
  };
  const nudge = (d: number) => onChange(clampTrackGain(dbToLin(Math.min(FADER_MAX_DB, (Number.isFinite(linToDb(gain)) ? linToDb(gain) : -100) + d))));
  return (
    <div
      className="fader" ref={ref} role="slider" tabIndex={0} aria-label="Pegel" aria-valuenow={Math.round(linToDb(gain))}
      title={title}
      onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); onGrab?.(); setFromY(e.clientY); }}
      onPointerMove={(e) => { if (e.buttons & 1) setFromY(e.clientY); }}
      onPointerUp={onRelease}
      onPointerCancel={onRelease}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp') { e.preventDefault(); nudge(e.shiftKey ? 0.1 : 1); }
        if (e.key === 'ArrowDown') { e.preventDefault(); nudge(e.shiftKey ? -0.1 : -1); }
        if (e.key === 'Home') onReset();
      }}
    >
      <div className="f-rail" />
      <div className="f-zero" style={{ bottom: `${dbToFader(0) * 100}%` }} />
      <div className="f-cap" style={{ bottom: `${pos * 100}%` }} />
    </div>
  );
}

/* ----------------------------------------------------------------- Kanalzüge */

/** Fader und Keyframe-Knöpfe der Pegelautomation; eigene Komponente, weil sie dem Playhead folgt */
function TrackFader({ track }: { track: Track }) {
  const lvl = useTrackLevel(track);
  const atHead = useTransport((s) => !!track.gainKeyframes?.some((k) => k.t === s.frame));
  const nav = { visibility: lvl.auto ? 'visible' : 'hidden' } as const;
  return (
    <>
      <div className="s-fader">
        <Fader
          gain={lvl.gain} onChange={lvl.change} onGrab={lvl.grab} onRelease={lvl.release} onReset={() => setTrackGain(track.id, 1, false)}
          title={lvl.auto ? 'Pegel am Playhead: ziehen setzt einen Keyframe, während der Wiedergabe schreibt der Regler mit (Doppelklick: 0 dB)' : undefined}
        />
        <MeterView id={track.id} />
      </div>
      <div className={`s-db${lvl.auto ? ' auto' : ''}`}>{formatDb(linToDb(lvl.gain))} dB</div>
      <div className="s-auto" role="group" aria-label="Pegelautomation">
        <button className="icon-btn kf-btn" style={nav} title="Zum vorigen Keyframe des Spur-Pegels" onClick={() => seekTrackKey(track.id, -1)}>‹</button>
        <button className={`icon-btn kf-btn${atHead ? ' on' : lvl.auto ? ' has' : ''}`} disabled={track.locked} title={atHead ? 'Keyframe am Playhead entfernen' : lvl.auto ? 'Keyframe am Playhead setzen' : 'Pegelautomation beginnen: Keyframe am Playhead setzen'} onClick={() => toggleTrackKey(track.id)}>
          <Icon name={atHead ? 'diamondFill' : 'diamond'} size={12} />
        </button>
        <button className="icon-btn kf-btn" style={nav} title="Zum nächsten Keyframe des Spur-Pegels" onClick={() => seekTrackKey(track.id, 1)}>›</button>
      </div>
    </>
  );
}

/* Send-Regler: ganz links aus, danach −60 … +6 dB auf der Kennlinie des Faders */
const SEND_FROM = dbToFader(FADER_MIN_DB);
const sendToKnob = (g: number) => (g > 0 ? Math.max(0, (dbToFader(linToDb(g)) - SEND_FROM) / (1 - SEND_FROM)) : 0);
const knobToSend = (v: number) => {
  if (v < 0.004) return 0;
  const db = faderToDb(SEND_FROM + v * (1 - SEND_FROM));
  return Math.abs(db) < 0.4 ? 1 : dbToLin(db); // rastet bei 0 dB ein
};

/** Teil eines Zugs zum Auf- und Zuklappen; gilt für alle gleichen Züge zusammen, damit sie bündig bleiben */
function Fold({ pref, on, label, title, side, children }: { pref: 'compOpen' | 'fxOpen'; on: boolean; label: string; title: (verb: string) => string; side?: ReactNode; children: ReactNode }) {
  const open = useUI((s) => s[pref]);
  return (
    <div className={`s-fold${on ? ' on' : ''}`}>
      <button className="s-fold-head" aria-expanded={open} title={title(open ? 'einklappen' : 'einstellen')} onClick={() => useUI.getState().set({ [pref]: !open })}>
        <span>{open ? '▾' : '▸'} {label}</span>
        {side}
      </button>
      {open && <div className="s-knobs">{children}</div>}
    </div>
  );
}

interface KnobSpec<K> {
  k: K;
  label: string;
  title: string;
  log?: boolean;
  format?: (v: number) => string;
}
const db1 = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
const ms = (s: number) => `${s < 0.01 ? (s * 1000).toFixed(1) : Math.round(s * 1000)} ms`;
const percent = (v: number) => `${Math.round(v * 100)} %`;
const COMP_KNOBS: KnobSpec<keyof TrackCompressor>[] = [
  { k: 'threshold', label: 'Threshold', format: (v) => v.toFixed(1), title: 'Threshold: ab diesem Pegel (dB) greift der Kompressor ein; bei 0 nie' },
  { k: 'ratio', label: 'Ratio', log: true, format: (v) => `${v.toFixed(1)}:1`, title: 'Ratio: so stark wird zusammengedrückt, was über dem Threshold liegt' },
  { k: 'makeup', label: 'Makeup', format: db1, title: 'Makeup: hebt den Pegel danach wieder an (dB)' },
  { k: 'attack', label: 'Attack', log: true, format: ms, title: 'Attack: so schnell drückt er zu' },
  { k: 'release', label: 'Release', log: true, format: ms, title: 'Release: so schnell lässt er wieder los' },
];

function CompSection({ track }: { track: Track }) {
  const c = normalizeCompressor(track.compressor);
  return (
    <Fold pref="compOpen" on={isCompressing(c)} label="Kompressor" title={(verb) => `Kompressor (nach EQ, Pan und Automation, vor dem Pegelregler) ${verb}. Rechts: wie viele dB er gerade wegnimmt`} side={<ReductionView id={track.id} />}>
      {COMP_KNOBS.map(({ k, ...x }) => (
        <Knob key={k} {...x} value={c[k]} min={COMP_RANGE[k][0]} max={COMP_RANGE[k][1]} center={DEFAULT_COMPRESSOR[k]} onChange={(v) => setTrackCompressor(track.id, { [k]: v })} onReset={() => setTrackCompressor(track.id, { [k]: DEFAULT_COMPRESSOR[k] }, false)} />
      ))}
    </Fold>
  );
}

const WET = 'Mix: 0 % = nur das Original, 100 % = nur der Effekt. Geht die Spur auch selbst auf den Master, passt meist 100 %';
const FX_KNOBS: { name: string; knobs: KnobSpec<keyof BusFx>[] }[] = [
  {
    name: 'EQ',
    knobs: [
      { k: 'highGainDb', label: 'Höhen', format: db1, title: 'Höhen (Highshelf 8 kHz)' },
      { k: 'midGainDb', label: 'Mitten', format: db1, title: 'Mitten (Glocke 1 kHz)' },
      { k: 'lowGainDb', label: 'Tiefen', format: db1, title: 'Tiefen (Lowshelf 120 Hz)' },
    ],
  },
  {
    name: 'Echo',
    knobs: [
      { k: 'echoTime', label: 'Zeit', log: true, format: ms, title: 'Echo-Zeit: Abstand der Wiederholungen, abwechselnd links und rechts' },
      { k: 'echoFeedback', label: 'Feedback', format: percent, title: 'Echo-Feedback: Pegel jeder Wiederholung gegenüber der vorigen' },
      { k: 'echoMix', label: 'Mix', format: percent, title: `Echo-${WET}` },
    ],
  },
  {
    name: 'Hall',
    knobs: [
      { k: 'reverbTime', label: 'Zeit', log: true, format: (v) => `${v.toFixed(1)} s`, title: 'Nachhallzeit: So lange klingt der Hall aus (bis −60 dB)' },
      { k: 'reverbTone', label: 'Klang', log: true, format: (v) => `${(v / 1000).toFixed(1)}k`, title: 'Hall-Klang: Bis zu dieser Frequenz (kHz) klingt er mit; tiefer = dumpfer' },
      { k: 'reverbMix', label: 'Mix', format: percent, title: `Hall-${WET}` },
    ],
  },
];
function FxSection({ id, fx }: { id: BusId; fx?: BusFx }) {
  const v = normalizeBusFx(fx);
  return (
    <Fold pref="fxOpen" on={isBusFxActive(v)} label="Effekte" title={(verb) => `Effekte des Busses (nach Pegel und Mute): EQ, Echo und Hall ${verb}`}>
      {FX_KNOBS.map(({ name, knobs }) => (
        <div key={name} className="s-knobs" role="group" aria-label={name}>
          <span className="s-sub">{name}</span>
          {knobs.map(({ k, ...x }) => (
            <Knob key={k} {...x} value={v[k]} min={BUS_FX_RANGE[k][0]} max={BUS_FX_RANGE[k][1]} center={DEFAULT_BUS_FX[k]} onChange={(to) => setBusFx(id, { [k]: to })} onReset={() => setBusFx(id, { [k]: DEFAULT_BUS_FX[k] }, false)} />
          ))}
        </div>
      ))}
    </Fold>
  );
}

const Strip = memo(function Strip({ track, dimmed }: { track: Track; dimmed: boolean }) {
  return (
    <div className={`strip kind-${track.kind} ${dimmed ? 'dim' : ''} ${track.muted ? 'muted' : ''}`}>
      <div className="s-name" title={track.name}>{track.name}</div>
      <div className="s-eq">
        <Knob label="Höhen" value={track.eq.highGainDb} min={-EQ_RANGE_DB} max={EQ_RANGE_DB} onChange={(v) => setTrackEq(track.id, { highGainDb: v })} onReset={() => setTrackEq(track.id, { highGainDb: 0 }, false)} title="Höhen (Highshelf 8 kHz)" />
        <Knob label="Mitten" value={track.eq.midGainDb} min={-EQ_RANGE_DB} max={EQ_RANGE_DB} onChange={(v) => setTrackEq(track.id, { midGainDb: v })} onReset={() => setTrackEq(track.id, { midGainDb: 0 }, false)} title="Mitten (Glocke 1 kHz)" />
        <Knob label="Tiefen" value={track.eq.lowGainDb} min={-EQ_RANGE_DB} max={EQ_RANGE_DB} onChange={(v) => setTrackEq(track.id, { lowGainDb: v })} onReset={() => setTrackEq(track.id, { lowGainDb: 0 }, false)} title="Tiefen (Lowshelf 120 Hz)" />
      </div>
      <CompSection track={track} />
      <div className="s-knobs">
        <Knob label="Pan" value={track.pan * 100} min={-100} max={100} decimals={0} format={(v) => (Math.abs(v) < 0.5 ? 'C' : v < 0 ? `L ${Math.round(-v)}` : `R ${Math.round(v)}`)} onChange={(v) => setTrackPan(track.id, v / 100)} onReset={() => setTrackPan(track.id, 0, false)} title="Stereo-Position (L … R)" />
        {BUS_IDS.map((id) => (
          <Knob key={id} label={`Send ${id}`} value={sendToKnob(sendGainOf(track, id))} min={0} max={1} format={() => (sendGainOf(track, id) > 0 ? formatDb(linToDb(sendGainOf(track, id))) : 'aus')} onChange={(v) => setTrackSend(track.id, id, knobToSend(v))} onReset={() => setTrackSend(track.id, id, 0, false)} title={`Send ${id}: Anteil dieser Spur auf Bus ${id} (dB), nach Regler, Mute und Solo`} />
        ))}
      </div>
      <div className="s-ms">
        <button className={`msbtn ${track.muted ? 'm-on' : ''}`} title={track.kind === 'video' ? 'Stumm (blendet bei Videospuren auch das Bild aus)' : 'Stumm'} onClick={() => toggleTrackMute(track.id)}>M</button>
        <button className={`msbtn ${track.solo ? 's-on' : ''}`} title="Solo: nur Solo-Spuren sind hörbar" onClick={() => toggleTrackSolo(track.id)}>S</button>
      </div>
      <TrackFader track={track} />
      <button className="s-reset" title="EQ, Kompressor, Pan, Sends und Pegel (samt Automation) zurücksetzen" onClick={() => resetTrackMix(track.id)}>↺</button>
    </div>
  );
});


/** Lautheit nach EBU R128 messen (Mix wie im Export, inkl. Limiter) und den Master auf −23 LUFS setzen. */
function LoudnessBox() {
  const [state, setState] = useState<{ busy: boolean; report: LoudnessReport | null; empty?: boolean; error?: string; progress: number }>({ busy: false, report: null, progress: 0 });
  const abort = useRef<AbortController | null>(null);
  const master = useProject((s) => masterGainOf(s.project));
  useEffect(() => () => abort.current?.abort(), []);
  const measure = async () => {
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setState({ busy: true, report: null, progress: 0 });
    try {
      const r = await measureProjectLoudness(useProject.getState().project, ac.signal, (f) => setState((s) => (s.busy ? { ...s, progress: f } : s)));
      if (ac.signal.aborted) return;
      setState({ busy: false, report: r, empty: r === null, progress: 1 });
    } catch (e) {
      if (!ac.signal.aborted) setState({ busy: false, report: null, error: e instanceof Error ? e.message : String(e), progress: 0 });
    }
  };
  const r = state.report;
  const delta = r ? gainToTarget(r.integrated) : null;
  const off = r ? r.integrated - TARGET_LUFS : 0;
  const status = !r || !Number.isFinite(r.integrated) ? '' : Math.abs(off) <= 0.5 ? 'ok' : Math.abs(off) <= 1 ? 'near' : 'off';
  return (
    <div className="loud-box">
      <div className="s-name">Lautheit</div>
      <button className="btn small" disabled={state.busy} onClick={() => void measure()} title="Spielt den ganzen Mix im Hintergrund durch und misst nach EBU R128 (ITU-R BS.1770-4)">
        {state.busy ? `Messe … ${Math.round(state.progress * 100)} %` : 'Messen'}
      </button>
      {state.error && <div className="loud-row warn">{state.error}</div>}
      {state.empty && <div className="loud-row dim">Nichts Hörbares im Projekt.</div>}
      {r && (
        <>
          <div className={`loud-main ${status}`} title="Integrierte Lautheit (Gate nach EBU R128). Ziel für Rundfunk: −23 LUFS (±0,5 LU)">
            {formatLufs(r.integrated)} <small>LUFS</small>
          </div>
          <div className="loud-row" title="Höchste Kurzzeit-Lautheit (3 s)">Kurzzeit max {formatLufs(r.shortTermMax)}</div>
          <div className="loud-row" title="Lautheitsumfang (LRA)">LRA {r.lra.toFixed(1)} LU</div>
          <div className="loud-row" title="Höchster Abtastwert (kein True-Peak)">Spitze {formatLufs(r.samplePeak)} dBFS</div>
          {delta !== null && Math.abs(delta) > 0.1 && (
            <button
              className="btn small"
              title="Master-Pegel um die Differenz zum Ziel ändern (danach erneut messen – der Limiter kann das Ergebnis verändern)"
              onClick={() => { setMasterGain(Math.min(dbToLin(FADER_MAX_DB), master * dbToLin(delta))); setState((s) => ({ ...s, report: null })); }}
            >
              Master {delta > 0 ? '+' : ''}{delta.toFixed(1)} dB → −23
            </button>
          )}
          {status === 'ok' && <div className="loud-row ok">Im Zielbereich</div>}
          {r.warnings.map((w) => <div key={w} className="loud-row warn">{w}</div>)}
        </>
      )}
    </div>
  );
}

function MasterStrip() {
  const gain = useProject((s) => masterGainOf(s.project));
  return (
    <div className="strip master">
      <div className="s-name">Master</div>
      <div className="s-eq master-note">Limiter<br /><small>−1 dBFS</small></div>
      <div className="s-ms" />
      <div className="s-fader">
        <Fader gain={gain} onChange={(g) => setMasterGain(g)} onReset={() => setMasterGain(1, false)} />
        <MeterView id="master" />
      </div>
      <div className="s-db">{formatDb(linToDb(gain))} dB</div>
      <div className="s-auto" />
    </div>
  );
}

function BusStrip({ id }: { id: BusId }) {
  const bus = useProject((s) => busOf(s.project, id));
  return (
    <div className={`strip bus ${bus.muted ? 'muted' : ''}`}>
      <div className="s-name" title={`Summe aller Sends ${id}, geht durch die Effekte auf den Master`}>Bus {id}</div>
      <FxSection id={id} fx={bus.fx} />
      <div className="s-ms">
        <button className={`msbtn ${bus.muted ? 'm-on' : ''}`} title={`Bus ${id} stumm (die Spuren selbst bleiben hörbar)`} onClick={() => toggleBusMute(id)}>M</button>
      </div>
      <div className="s-fader">
        <Fader gain={bus.gain} onChange={(g) => setBusGain(id, g)} onReset={() => setBusGain(id, 1, false)} />
        <MeterView id={`bus:${id}`} />
      </div>
      <div className="s-db">{formatDb(linToDb(bus.gain))} dB</div>
      <div className="s-auto" />
      <button className="s-reset" title="Pegel, Mute und Effekte des Busses zurücksetzen" onClick={() => resetBus(id)}>↺</button>
    </div>
  );
}

export function Mixer() {
  const tracks = useProject((s) => s.project.tracks);
  const soloActive = useProject((s) => anySolo(s.project));
  // Bildspuren nur zeigen, solange (in älteren Projekten) noch Ton in ihren Clips steckt
  const embedded = useProject((s) => Object.values(s.project.clips).filter(hasEmbeddedAudio).map((c) => c.trackId).sort().filter((id, i, a) => id !== a[i - 1]).join());
  const list = tracks.filter((t) => t.kind === 'audio' || (hasAudio(t) && embedded.split(',').includes(t.id)));
  // Busse zeigen, sobald sie gebraucht werden; danach bleiben sie stehen, damit unter der Maus nichts verschwindet
  const used = useProject((s) => BUS_IDS.filter((id) => busInUse(s.project, id)).join(''));
  const seen = useRef('');
  if (used) seen.current += used;
  const buses = BUS_IDS.filter((id) => seen.current.includes(id));
  useMeters([...list.map((t) => t.id), ...buses.map((id) => `bus:${id}`), 'master']);

  // Kanalzüge anlegen, damit Pegelabgriffe existieren, sobald der Mixer offen ist
  useEffect(() => {
    audioGraph.syncMix(useProject.getState().project, false);
  }, [tracks.length]);

  return (
    <section className="mixer" aria-label="Audio-Mixer">
      <header className="mixer-head">
        <span className="hint" title="Ziehen = ändern · Doppelklick = zurücksetzen · Umschalt = fein">Doppelklick = zurücksetzen · Umschalt = fein</span>
        <span className="spacer" />
        {soloActive && <button className="btn small" onClick={() => clearSolo()}>Solo aufheben</button>}
        <button className="btn small" onClick={() => meters.resetClip()} title="Übersteuerungs-Anzeigen und Haltewerte zurücksetzen">Clip zurücksetzen</button>
      </header>
      <div className="mixer-strips">
        <div className="strips-row">
          {list.map((t) => (
            <Strip key={t.id} track={t} dimmed={soloActive && !t.solo} />
          ))}
          <div className="strips-gap" />
          {buses.map((id) => <BusStrip key={id} id={id} />)}
          <MasterStrip />
        </div>
      </div>
      <LoudnessBox />
    </section>
  );
}
