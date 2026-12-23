/** Unterer Teil des Mixers: Lautheit messen und angleichen, Ducking. Rechnet store/sound.ts. */
import { useEffect } from 'react';
import { FADER_MAX_DB, dbToLin, masterGainOf } from '../model/audioMix';
import { DEFAULT_DUCKING, DUCK_RANGE, isDucked, normalizeDucking } from '../model/ducking';
import { TARGET_LUFS, formatLufs, gainToTarget } from '../model/loudness';
import { ROLES } from '../model/sound';
import type { Ducking } from '../model/types';
import { setMasterGain } from '../store/actions';
import { useProject } from '../store/projectStore';
import { cancelSound, duck, duckingFresh, matchSound, measureSound, setDucking, unduck, useSound } from '../store/sound';
import { useUI } from '../store/uiStore';
import { Knob, ms, type KnobSpec } from './Knob';

/** Startet eine Rechnung; solange sie läuft, zeigt der Knopf den Fortschritt und bricht auf Klick ab */
function JobButton({ task, label, title, run }: { task: 'measure' | 'match' | 'duck'; label: string; title: string; run: () => Promise<void> }) {
  const busy = useSound((s) => s.busy);
  const progress = useSound((s) => (s.busy === task ? Math.round(s.progress * 100) : 0));
  const on = busy === task;
  return (
    <button className="btn small" disabled={!!busy && !on} title={on ? 'Abbrechen' : title} onClick={() => (on ? cancelSound() : void run())}>
      {on ? `${label} … ${progress} % ✕` : label}
    </button>
  );
}

function Loudness() {
  const r = useSound((s) => s.report);
  const master = useProject((s) => masterGainOf(s.project));
  const delta = r ? gainToTarget(r.integrated) : null;
  const off = r ? Math.abs(r.integrated - TARGET_LUFS) : 0;
  const status = !r || !Number.isFinite(r.integrated) ? '' : off <= 0.5 ? 'ok' : off <= 1 ? 'near' : 'off';
  return (
    <>
      <div className="s-name">Lautheit</div>
      <JobButton task="measure" label="Messen" run={measureSound} title="Spielt den ganzen Mix im Hintergrund durch und misst nach EBU R128 (ITU-R BS.1770-4)" />
      <JobButton task="match" label="Angleichen" run={matchSound} title={`Bringt jeden Clip auf die Lautheit seiner Rolle (${ROLES.map((x) => `${x.label} ${x.lufs}`).join(', ')} LUFS), danach den Master so, dass der ganze Mix auf ${TARGET_LUFS} LUFS kommt. Stumme oder von Solo ausgeschlossene Spuren und Clips ohne Rolle behalten ihren Pegel. Ein Schritt im Verlauf`} />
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
              onClick={() => { setMasterGain(Math.min(dbToLin(FADER_MAX_DB), master * dbToLin(delta))); useSound.setState({ report: null }); }}
            >
              Master {delta > 0 ? '+' : ''}{delta.toFixed(1)} dB → −23
            </button>
          )}
          {status === 'ok' && <div className="loud-row ok">Im Zielbereich</div>}
          {r.warnings.map((w) => <div key={w} className="loud-row warn">{w}</div>)}
        </>
      )}
    </>
  );
}

const DUCK_KNOBS: KnobSpec<keyof Ducking>[] = [
  { k: 'threshold', label: 'Threshold', format: (v) => `−${-v.toFixed(0)}`, title: 'Threshold: ab diesem Pegel (dB) gilt der Dialog als Sprache; höher = leise Stellen zählen als Pause' },
  { k: 'reduction', label: 'Absenkung', format: (v) => (v ? `−${v.toFixed(1)}` : '0'), title: 'Absenkung: um so viel (dB) werden Musik und SFX unter dem Dialog leiser' },
  { k: 'attack', label: 'Attack', log: true, format: ms, title: 'Attack: so lange dauert der Weg nach unten; unten ist die Musik, wenn das erste Wort kommt' },
  { k: 'release', label: 'Release', log: true, format: ms, title: 'Release: so lange dauert der Weg zurück nach dem letzten Wort' },
];

function DuckingBox() {
  const open = useUI((s) => s.duckOpen);
  const v = normalizeDucking(useProject((s) => s.project.ducking));
  const active = useProject((s) => s.project.tracks.some(isDucked));
  const stale = useProject((s) => duckingFresh(s.project) === false);
  return (
    <>
      <button className="duck-head" aria-expanded={open} title={`Musik und SFX unter dem Dialog leiser machen: Regler ${open ? 'einklappen' : 'zeigen'}`} onClick={() => useUI.getState().set({ duckOpen: !open })}>
        {open ? '▾' : '▸'} Ducking
      </button>
      <JobButton task="duck" label={active ? 'Neu erzeugen' : 'Erzeugen'} run={() => duck()} title="Setzt in die Pegelautomation der Musik- und SFX-Spuren Keyframes, die sie unter dem Dialog absenken. Ersetzt frühere Absenkungen, eigene Keyframes bleiben" />
      {active && <button className="btn small" onClick={unduck} title="Alle Absenkungen löschen; eigene Keyframes bleiben">Entfernen</button>}
      {stale && <div className="loud-row warn" title="Seit dem Erzeugen wurde am Dialog etwas geändert">Dialog geändert</div>}
      {open && (
        <div className="duck-knobs">
          {DUCK_KNOBS.map(({ k, ...x }) => (
            <Knob key={k} {...x} value={v[k]} min={DUCK_RANGE[k][0]} max={DUCK_RANGE[k][1]} center={DEFAULT_DUCKING[k]} onChange={(to) => setDucking({ [k]: to })} onReset={() => setDucking({ [k]: DEFAULT_DUCKING[k] }, false)} />
          ))}
        </div>
      )}
    </>
  );
}

export function SoundBox() {
  const note = useSound((s) => s.note);
  useEffect(() => cancelSound, []);
  return (
    <div className="sound-box">
      <div className="loud-box"><Loudness /></div>
      <div className="loud-box"><DuckingBox /></div>
      {note && <div className="loud-box note" role="status">{note}</div>}
    </div>
  );
}
