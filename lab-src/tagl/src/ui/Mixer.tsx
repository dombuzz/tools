/**
 * Audio-Mixer: ein Kanalzug pro Audio-/Videospur + Master.
 * Pegelanzeigen laufen über eine eigene rAF-Schleife und schreiben direkt in DOM-Refs (kein React-Rendering pro Frame);
 * die Schleife läuft nur, solange das Panel offen ist, und überspringt DOM-Schreibzugriffe, wenn alles still ist.
 * Alle Regler gehen über store/actions (coalesce) → ein Undo-Schritt pro Drag.
 */
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useProject } from '../store/projectStore';
import { useUI } from '../store/uiStore';
import { useTransport } from '../store/transportStore';
import type { Track } from '../model/types';
import { EQ_RANGE_DB, FADER_MAX_DB, anySolo, clampTrackGain, dbToFader, dbToLin, faderToDb, formatDb, hasAudio, linToDb, masterGainOf, meterPos } from '../model/audioMix';
import { clearSolo, resetTrackMix, setMasterGain, setTrackEq, setTrackGain, setTrackPan, toggleTrackMute, toggleTrackSolo } from '../store/actions';
import { audioGraph } from '../engine/audio';
import { hasEmbeddedAudio } from '../model/links';
import { meters } from '../engine/meters';
import { Icon } from './Icon';
import { measureProjectLoudness, type LoudnessReport } from '../export/loudnessRun';
import { TARGET_LUFS, formatLufs, gainToTarget } from '../model/loudness';

/* ------------------------------------------------------------ Meter-Anzeige */

interface MeterEls {
  fill: [HTMLElement, HTMLElement];
  peak: [HTMLElement, HTMLElement];
  clip: HTMLElement;
  val: HTMLElement;
  cache: { fl: string; fr: string; pl: string; pr: string; clip: boolean; val: string };
}
const registry = new Map<string, MeterEls>();

function MeterView({ id }: { id: string }) {
  const ref = useCallback(
    (root: HTMLDivElement | null) => {
      if (!root) {
        registry.delete(id);
        return;
      }
      const q = (s: string) => root.querySelector<HTMLElement>(s)!;
      registry.set(id, {
        fill: [q('.mf-l'), q('.mf-r')],
        peak: [q('.mp-l'), q('.mp-r')],
        clip: q('.mclip'),
        val: q('.mval'),
        cache: { fl: '', fr: '', pl: '', pr: '', clip: false, val: '' },
      });
    },
    [id],
  );
  return (
    <div className="meter-wrap" ref={ref}>
      <button className="mclip" title="Übersteuerung (0 dBFS) – Klick zum Zurücksetzen" onClick={() => meters.resetClip(id)} />
      <div className="meter">
        <div className="mbar"><div className="mfill mf-l" /><div className="mpeak mp-l" /></div>
        <div className="mbar"><div className="mfill mf-r" /><div className="mpeak mp-r" /></div>
      </div>
      <span className="mval" title="Spitzen-Haltewert (dBFS)">-∞</span>
    </div>
  );
}

function paintMeters(ids: string[]) {
  for (const id of ids) {
    const els = registry.get(id);
    if (!els) continue;
    const m = meters.get(id);
    const c = els.cache;
    const fl = `inset(${(1 - meterPos(m.l.rmsDb)) * 100}% 0 0 0)`;
    const fr = `inset(${(1 - meterPos(m.r.rmsDb)) * 100}% 0 0 0)`;
    const pl = `${meterPos(m.l.holdDb) * 100}%`;
    const pr = `${meterPos(m.r.holdDb) * 100}%`;
    if (fl !== c.fl) els.fill[0].style.clipPath = c.fl = fl;
    if (fr !== c.fr) els.fill[1].style.clipPath = c.fr = fr;
    if (pl !== c.pl) els.peak[0].style.bottom = c.pl = pl;
    if (pr !== c.pr) els.peak[1].style.bottom = c.pr = pr;
    const clip = m.l.clipped || m.r.clipped;
    if (clip !== c.clip) els.clip.classList.toggle('on', (c.clip = clip));
    const hold = Math.max(m.l.holdDb, m.r.holdDb);
    const val = hold > -90 ? hold.toFixed(1) : '-∞';
    if (val !== c.val) els.val.textContent = c.val = val;
  }
}

/** rAF-Schleife der Anzeige: nur bei offenem Mixer; bei Stille wird nicht mehr in den DOM geschrieben. */
function useMeterLoop(idsRef: React.MutableRefObject<string[]>) {
  useEffect(() => {
    let raf = 0;
    let wasActive = true;
    meters.restart();
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (document.hidden) return;
      const ids = idsRef.current;
      const live = useTransport.getState().playing || useTransport.getState().scrubbing || wasActive;
      if (!live && !audioGraph.hasContext) return;
      const active = meters.sample(ids);
      if (active || wasActive) paintMeters(ids);
      wasActive = active;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [idsRef]);
}

/* ------------------------------------------------------------------- Regler */

function Knob({ label, value, min, max, center = 0, unit, decimals = 1, format, onChange, onReset, title }: {
  label: string; value: number; min: number; max: number; center?: number; unit?: string; decimals?: number; format?: (v: number) => string;
  onChange: (v: number) => void; onReset: () => void; title?: string;
}) {
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const drag = useRef<{ y: number; v: number } | null>(null);
  const ang = (v: number) => -135 + ((v - min) / (max - min)) * 270;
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
        width="32" height="32" viewBox="0 0 32 32" role="slider" tabIndex={0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, v: value }; }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const span = (max - min) / (e.shiftKey ? 600 : 120);
          onChange(clamp(drag.current.v + (drag.current.y - e.clientY) * span));
        }}
        onPointerUp={() => (drag.current = null)}
        onDoubleClick={onReset}
        onKeyDown={(e) => {
          const st = (max - min) / (e.shiftKey ? 200 : 40);
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); onChange(clamp(value + st)); }
          if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); onChange(clamp(value - st)); }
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

function Fader({ gain, onChange, onReset }: { gain: number; onChange: (g: number) => void; onReset: () => void }) {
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
      title="Pegel (Doppelklick: 0 dB)"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setFromY(e.clientY); }}
      onPointerMove={(e) => { if (e.buttons & 1) setFromY(e.clientY); }}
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

const Strip = memo(function Strip({ track, dimmed }: { track: Track; dimmed: boolean }) {
  const db = linToDb(track.gain);
  return (
    <div className={`strip kind-${track.kind} ${dimmed ? 'dim' : ''} ${track.muted ? 'muted' : ''}`}>
      <div className="s-name" title={track.name}>{track.name}</div>
      <div className="s-eq">
        <Knob label="Höhen" value={track.eq.highGainDb} min={-EQ_RANGE_DB} max={EQ_RANGE_DB} onChange={(v) => setTrackEq(track.id, { highGainDb: v })} onReset={() => setTrackEq(track.id, { highGainDb: 0 }, false)} title="Höhen (Highshelf 8 kHz)" />
        <Knob label="Mitten" value={track.eq.midGainDb} min={-EQ_RANGE_DB} max={EQ_RANGE_DB} onChange={(v) => setTrackEq(track.id, { midGainDb: v })} onReset={() => setTrackEq(track.id, { midGainDb: 0 }, false)} title="Mitten (Glocke 1 kHz)" />
        <Knob label="Tiefen" value={track.eq.lowGainDb} min={-EQ_RANGE_DB} max={EQ_RANGE_DB} onChange={(v) => setTrackEq(track.id, { lowGainDb: v })} onReset={() => setTrackEq(track.id, { lowGainDb: 0 }, false)} title="Tiefen (Lowshelf 120 Hz)" />
      </div>
      <Knob label="Pan" value={track.pan * 100} min={-100} max={100} decimals={0} format={(v) => (Math.abs(v) < 0.5 ? 'C' : v < 0 ? `L ${Math.round(-v)}` : `R ${Math.round(v)}`)} onChange={(v) => setTrackPan(track.id, v / 100)} onReset={() => setTrackPan(track.id, 0, false)} title="Stereo-Position (L … R)" />
      <div className="s-ms">
        <button className={`msbtn ${track.muted ? 'm-on' : ''}`} title={track.kind === 'video' ? 'Stumm (blendet bei Videospuren auch das Bild aus)' : 'Stumm'} onClick={() => toggleTrackMute(track.id)}>M</button>
        <button className={`msbtn ${track.solo ? 's-on' : ''}`} title="Solo: nur Solo-Spuren sind hörbar" onClick={() => toggleTrackSolo(track.id)}>S</button>
      </div>
      <div className="s-fader">
        <Fader gain={track.gain} onChange={(g) => setTrackGain(track.id, g)} onReset={() => setTrackGain(track.id, 1, false)} />
        <MeterView id={track.id} />
      </div>
      <div className="s-db">{formatDb(db)} dB</div>
      <button className="s-reset" title="Pan, EQ und Pegel zurücksetzen" onClick={() => resetTrackMix(track.id)}>↺</button>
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
    </div>
  );
}

export function Mixer() {
  const tracks = useProject((s) => s.project.tracks);
  const soloActive = useProject((s) => anySolo(s.project));
  // Bildspuren nur zeigen, solange (in älteren Projekten) noch Ton in ihren Clips steckt
  const embedded = useProject((s) => Object.values(s.project.clips).filter(hasEmbeddedAudio).map((c) => c.trackId).sort().filter((id, i, a) => id !== a[i - 1]).join());
  const list = tracks.filter((t) => t.kind === 'audio' || (hasAudio(t) && embedded.split(',').includes(t.id)));
  const idsRef = useRef<string[]>([]);
  idsRef.current = [...list.map((t) => t.id), 'master'];
  useMeterLoop(idsRef);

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
        {list.map((t) => (
          <Strip key={t.id} track={t} dimmed={soloActive && !t.solo} />
        ))}
        <div className="strips-gap" />
        <LoudnessBox />
        <MasterStrip />
      </div>
    </section>
  );
}
