/** Dialoge nach dem Vorbild von Premiere: Geschwindigkeit/Dauer, Audioverstärkung, Attribute einfügen, Marke, Frame-Export, Clip anpassen. */
import { useEffect, useState, type ReactNode } from 'react';
import { engine } from '../engine/playback';
import { useRuntimeVersion } from '../engine/mediaRegistry';
import { makePeaks, peaksFor, useMixPeaks } from '../engine/nestedMix';
import { sourcePlayer } from '../engine/sourcePlayer';
import { isSound, isTimed, sourceIdOf, type TimedClip } from '../model/clipKinds';
import { SPEED_MAX, SPEED_MIN, clipReverse, clipSpeed, normalizeSpeed, sourceSpan } from '../model/clipTime';
import { clampGain, dbOf, fmtDb, gainOf } from '../model/level';
import { MARKER_COLORS } from '../model/markers';
import { hasSound } from '../model/sound';
import { titleOf } from '../model/tabs';
import { framesToTimecode, parseTimecodeInput } from '../model/timecode';
import { downloadBlob, importFiles } from '../store/actions';
import * as E from '../store/editing';
import { useProject } from '../store/projectStore';
import { useSourceViewer } from '../store/sourceViewerStore';
import { useTransport } from '../store/transportStore';
import { useUI, type DialogState } from '../store/uiStore';

const close = () => useUI.setState({ dialog: null });

/** Ohne `onClose` verlangt der Dialog eine Entscheidung: kein ✕, Esc und Klicks daneben schliessen ihn nicht */
export function Modal({ title, onClose, children, onOk, wide }: { title: string; onClose?: () => void; children: ReactNode; onOk?: () => void; wide?: boolean }) {
  return (
    <div className="modal-backdrop" onPointerDown={onClose}>
      <form
        className={`modal${wide ? ' wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onPointerDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          onOk?.();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose?.();
          e.stopPropagation();
        }}
      >
        <div className="modal-head">
          <h3>{title}</h3>
          {onClose && <button type="button" className="icon-btn" aria-label="Schliessen" onClick={onClose}>✕</button>}
        </div>
        <div className="modal-body">{children}</div>
      </form>
    </div>
  );
}
const Actions = ({ ok = 'OK', disabled }: { ok?: string; disabled?: boolean }) => (
  <div className="modal-actions">
    <button type="button" className="btn" onClick={close}>Abbrechen</button>
    <button type="submit" className="btn primary" disabled={disabled}>{ok}</button>
  </div>
);
const num = (s: string) => parseFloat(s.replace(',', '.').replace('−', '-'));

function SpeedDialog({ ids }: { ids: string[] }) {
  const p = useProject((s) => s.project);
  const clips = ids.map((id) => p.clips[id]).filter((c): c is TimedClip => !!c && isTimed(c));
  const first = clips[0];
  const [speed, setSpeed] = useState(first ? String(Math.round(clipSpeed(first) * 10000) / 100) : '100');
  const [reverse, setReverse] = useState(first ? clipReverse(first) : false);
  const [ripple, setRipple] = useState(true);
  const sound = clips.filter(hasSound);
  const [hold, setHold] = useState(sound.length > 0 && sound.every((c) => c.holdPitch));
  if (!first) {
    return (
      <Modal title="Geschwindigkeit/Dauer" onClose={close} onOk={close}>
        <p>Tempo lässt sich nur bei Videos, Ton und Sequenzen ändern.</p>
        <Actions />
      </Modal>
    );
  }
  const span = sourceSpan(first);
  const v = num(speed) / 100;
  const ok = Number.isFinite(v) && v >= SPEED_MIN - 1e-9 && v <= SPEED_MAX + 1e-9;
  const dur = ok ? Math.max(1, Math.round(span / v)) : first.duration;
  return (
    <Modal title="Geschwindigkeit/Dauer" onClose={close} onOk={() => {
      if (!ok) return;
      close();
      E.applySpeed(clips.map((c) => c.id), normalizeSpeed(v), { reverse, ripple, ...(sound.length ? { holdPitch: hold } : {}) });
    }}>
      <div className="form-row">
        <label htmlFor="sp">Geschwindigkeit</label>
        <input id="sp" className="num" type="text" inputMode="decimal" autoFocus value={speed} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setSpeed(e.target.value)} /> %
        <span className="seg">{[50, 100, 200].map((x) => <button key={x} type="button" className="btn small" onClick={() => setSpeed(String(x))}>{x} %</button>)}</span>
      </div>
      <DurationRow frames={dur} fps={p.fps} onChange={(f) => setSpeed(String(Math.round((span / f) * 10000) / 100))} />
      <label className="check-inline"><input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} /> Rückwärts</label>
      {sound.length > 0 && <label className="check-inline"><input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} /> Tonhöhe halten</label>}
      <label className="check-inline"><input type="checkbox" checked={ripple} onChange={(e) => setRipple(e.target.checked)} /> Nachfolgende Clips verschieben (Ripple)</label>
      {!ok && <p className="warn-text">Zulässig sind {SPEED_MIN * 100} bis {SPEED_MAX * 100} %.</p>}
      {clips.length > 2 && <p className="dim small">Gilt für {clips.length} Clips; die Dauer gehört zum ersten.</p>}
      <Actions disabled={!ok} />
    </Modal>
  );
}
function DurationRow({ frames, fps, onChange }: { frames: number; fps: number; onChange: (f: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    const f = text === null ? null : parseTimecodeInput(text, fps, frames);
    if (f) onChange(Math.max(1, f));
    setText(null);
  };
  return (
    <div className="form-row">
      <label htmlFor="du">Dauer</label>
      <input id="du" className="mono tc" type="text" value={text ?? framesToTimecode(frames, fps)} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />
    </div>
  );
}

function GainDialog({ ids }: { ids: string[] }) {
  const p = useProject((s) => s.project);
  const clips = ids.map((id) => p.clips[id]).filter((c) => c && (isSound(c) || c.gain > 0));
  const cur = clips[0]?.gain ?? 1;
  const [mode, setMode] = useState<'set' | 'add' | 'peak'>('add');
  const [set, setSet] = useState(dbOf(cur) === -Infinity ? '0' : (Math.round(dbOf(cur) * 10) / 10).toString());
  const [add, setAdd] = useState('0');
  const [peak, setPeak] = useState('-1');
  // Spitzenpegel des Ausschnitts aus den Wellenform-Daten (Näherung, für die Anzeige und «Normalisieren»)
  const peakOf = (id: string): number | null => {
    const c = p.clips[id];
    const pk = c && isTimed(c) && peaksFor(p, sourceIdOf(c)!);
    if (!pk) return null;
    const a = Math.floor((c.srcIn / p.fps) * pk.perSec);
    const b = Math.ceil(((c.srcIn + sourceSpan(c)) / p.fps) * pk.perSec);
    let m = 0;
    for (let i = Math.max(0, a); i < Math.min(b, pk.data.length); i++) if (pk.data[i] > m) m = pk.data[i];
    return m;
  };
  useEffect(() => {
    for (const c of clips) if (isTimed(c)) makePeaks(p, sourceIdOf(c)!);
  }, []);
  // neu zeichnen, sobald die Werte da sind
  useRuntimeVersion((s) => s.v);
  useMixPeaks((s) => s.v);
  const peaks = clips.map((c) => peakOf(c.id)).filter((x): x is number => x !== null && x > 0);
  const loudest = peaks.length ? Math.max(...peaks) : null;
  const val = num(mode === 'set' ? set : mode === 'add' ? add : peak);
  const ok = clips.length > 0 && Number.isFinite(val) && (mode !== 'peak' || peaks.length > 0);
  const apply = () => {
    if (!ok) return;
    close();
    if (mode === 'set') E.changeGain(clips.map((c) => c.id), () => gainOf(val));
    else if (mode === 'add') E.changeGain(clips.map((c) => c.id), (g) => g * gainOf(val));
    else for (const c of clips) {
      const m = peakOf(c.id);
      if (m) E.changeGain([c.id], () => clampGain(gainOf(val) / m), 'Spitzenpegel normalisieren', `peak:${ids.join()}`);
    }
  };
  const row = (id: typeof mode, label: string, value: string, on: (s: string) => void) => (
    <div className="form-row wide-label">
      <label className="check-inline"><input type="radio" name="gm" checked={mode === id} onChange={() => setMode(id)} /> {label}</label>
      <input className="num" type="text" inputMode="decimal" value={value} autoFocus={id === 'add'} onFocus={(e) => { setMode(id); e.currentTarget.select(); }} onChange={(e) => on(e.target.value)} /> dB
    </div>
  );
  return (
    <Modal title="Audioverstärkung" onClose={close} onOk={apply}>
      {clips.length ? (
        <>
          {row('set', 'Verstärkung einstellen auf', set, setSet)}
          {row('add', 'Verstärkung anpassen um', add, setAdd)}
          {row('peak', 'Maximalen Spitzenpegel normalisieren auf', peak, setPeak)}
          <p className="dim small">
            Jetzt {fmtDb(cur)}{loudest !== null ? ` · Spitzenpegel des Materials ${fmtDb(loudest)}` : ' · Spitzenpegel wird gelesen …'}{clips.length > 1 ? ` · ${clips.length} Clips` : ''}
          </p>
        </>
      ) : (
        <p>In der Auswahl ist kein Clip mit Ton.</p>
      )}
      <Actions disabled={!ok} />
    </Modal>
  );
}

function PasteDialog() {
  const [w, setW] = useState({ motion: true, opacity: true, volume: true, color: true, fades: false, caption: true });
  const src = E.clipboardFirst();
  const row = (k: keyof typeof w, label: string) => <label className="check-inline" key={k}><input type="checkbox" checked={w[k]} onChange={(e) => setW({ ...w, [k]: e.target.checked })} /> {label}</label>;
  return (
    <Modal title="Attribute einfügen" onClose={close} onOk={() => { close(); E.pasteAttributes(w); }}>
      <p className="dim">Von «{src?.name ?? '–'}» auf die Auswahl:</p>
      {src?.kind === 'caption' && row('caption', 'Eigener Untertitel-Stil')}
      {row('motion', 'Bewegung (Position, Skalierung, Drehung)')}
      {row('opacity', 'Deckkraft und Mischmodus')}
      {row('color', 'Farbe und Effekte')}
      {row('volume', 'Pegel')}
      {row('fades', 'Ein- und Ausblendung')}
      <Actions />
    </Modal>
  );
}

function MarkerDialog({ id }: { id: string }) {
  const fps = useProject((s) => s.project.fps);
  const m = useProject((s) => s.project.markers?.find((x) => x.id === id));
  const [name, setName] = useState(m?.name ?? '');
  const [note, setNote] = useState(m?.note ?? '');
  const [color, setColor] = useState(m?.color ?? 'green');
  if (!m) return null;
  return (
    <Modal title="Marke" onClose={close} onOk={() => { close(); E.updateMarker(id, { name: name.trim(), note: note.trim(), color }); }}>
      <div className="form-row"><label htmlFor="mn">Name</label><input id="mn" type="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="form-row"><label>Position</label><span className="mono">{framesToTimecode(m.frame, fps)}</span></div>
      <div className="form-row"><label htmlFor="mk">Kommentar</label><textarea id="mk" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      <div className="form-row"><label>Farbe</label><span className="swatches">{MARKER_COLORS.map((c) => <button key={c.id} type="button" title={c.label} aria-label={c.label} aria-pressed={color === c.id} className={color === c.id ? 'on' : ''} style={{ background: c.hex }} onClick={() => setColor(c.id)} />)}</span></div>
      <div className="modal-actions">
        <button type="button" className="btn danger" onClick={() => { close(); E.deleteMarker(id); }}>Löschen</button>
        <span className="spacer" />
        <button type="button" className="btn" onClick={close}>Abbrechen</button>
        <button type="submit" className="btn primary">OK</button>
      </div>
    </Modal>
  );
}

function FrameDialog({ from }: { from: 'program' | 'source' }) {
  const fps = useProject((s) => s.project.fps);
  const pname = useProject((s) => titleOf(s.project));
  const srcName = useProject((s) => s.project.assets[useSourceViewer.getState().activeAssetId ?? '']?.name);
  const frame = from === 'source' ? useSourceViewer.getState().currentFrame : useTransport.getState().frame;
  const base = (from === 'source' ? (srcName ?? 'Quelle').replace(/\.[^.]+$/, '') : pname || 'Sequenz').replace(/[\\/:*?"<>|]+/g, '_');
  const [name, setName] = useState(`${base} ${framesToTimecode(frame, fps).replace(/:/g, '.')}`);
  const [type, setType] = useState<'image/png' | 'image/jpeg'>('image/png');
  const [imp, setImp] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const blob = await (from === 'source' ? sourcePlayer : engine).captureFrame(type);
      const file = `${name.trim() || 'Frame'}.${type === 'image/png' ? 'png' : 'jpg'}`;
      close();
      downloadBlob(blob, file);
      if (imp) await importFiles([new File([blob], file, { type, lastModified: Date.now() })]);
      else useUI.getState().toast(`Bild gespeichert: ${file}`);
    } catch (e) {
      useUI.getState().toast((e as Error).message, 'error');
      close();
    }
  };
  return (
    <Modal title="Frame exportieren" onClose={close} onOk={() => void run()}>
      <div className="form-row"><label htmlFor="fn">Name</label><input id="fn" type="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="form-row">
        <label htmlFor="ft">Format</label>
        <select id="ft" value={type} onChange={(e) => setType(e.target.value as typeof type)}><option value="image/png">PNG</option><option value="image/jpeg">JPEG</option></select>
      </div>
      <label className="check-inline"><input type="checkbox" checked={imp} onChange={(e) => setImp(e.target.checked)} /> In Projekt importieren</label>
      <p className="dim small">{from === 'source' ? 'Bild der Quelle in Originalgrösse.' : 'Programmbild in Projektgrösse.'}</p>
      <Actions ok={busy ? 'Einen Moment …' : 'Exportieren'} disabled={busy} />
    </Modal>
  );
}

function FitDialog({ mode }: { mode: 'insert' | 'overwrite' }) {
  const [fit, setFit] = useState<E.FitChoice>('speed');
  const p = useProject((s) => s.project);
  const { inFrame, outFrame } = useSourceViewer.getState();
  const src = (outFrame ?? 0) - (inFrame ?? 0);
  const seq = (p.outPoint ?? 0) - (p.inPoint ?? 0);
  const opts: [E.FitChoice, string][] = [
    ['speed', 'Clip-Geschwindigkeit ändern (an Länge anpassen)'],
    ['srcIn', 'In-Point der Quelle ignorieren'],
    ['srcOut', 'Out-Point der Quelle ignorieren'],
    ['seqIn', 'In-Point der Sequenz ignorieren'],
    ['seqOut', 'Out-Point der Sequenz ignorieren'],
  ];
  return (
    <Modal title="Clip anpassen" onClose={close} onOk={() => { close(); E.editFromSource(mode, fit); }}>
      <p>Der Quellbereich ({framesToTimecode(src, p.fps)}) und der Sequenzbereich ({framesToTimecode(seq, p.fps)}) sind verschieden lang.</p>
      {opts.map(([id, label]) => (
        <label key={id} className="check-inline"><input type="radio" name="fit" checked={fit === id} onChange={() => setFit(id)} /> {label}{id === 'speed' && seq > 0 ? ` – ${Math.round((src / seq) * 100)} %` : ''}</label>
      ))}
      <Actions />
    </Modal>
  );
}

export function EditDialogs() {
  const d: DialogState | null = useUI((s) => s.dialog);
  if (!d) return null;
  switch (d.kind) {
    case 'speed': return <SpeedDialog ids={d.ids} />;
    case 'gain': return <GainDialog ids={d.ids} />;
    case 'paste': return <PasteDialog />;
    case 'marker': return <MarkerDialog key={d.id} id={d.id} />;
    case 'frame': return <FrameDialog from={d.from} />;
    case 'fit': return <FitDialog mode={d.mode} />;
  }
}
