/**
 * Audio-Mixer: ein Kanalzug pro Audio-/Videospur, Aux-Busse mit ihren Effekten (sobald gebraucht) und Master. Pegelanzeigen: Meters.tsx.
 * Alle Regler gehen über store/actions (coalesce) → ein Undo-Schritt pro Drag.
 */
import { memo, useEffect, useRef, type ReactNode } from 'react';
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
import { ROLES, cleanRole } from '../model/sound';
import { chooseTrackRole } from '../store/sound';
import { Knob, db1, ms, percent, type KnobSpec } from './Knob';
import { SoundBox } from './SoundBox';

/* ------------------------------------------------------------------- Regler */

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
      <select className="s-role" aria-label={`Rolle ${track.name}`} value={track.role ?? ''} title="Rolle dieser Spur: Danach richten sich «Angleichen» und Ducking. Einzelne Clips können im Inspector eine eigene haben" onChange={(e) => chooseTrackRole(track.id, cleanRole(e.target.value))}>
        <option value="">Rolle …</option>
        {ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
      </select>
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
      <SoundBox />
    </section>
  );
}
