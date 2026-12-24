import { TARGET_LUFS } from '../model/loudness';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useProject } from '../store/projectStore';
import { useUI } from '../store/uiStore';
import { isOnline, useRuntimeVersion } from '../engine/mediaRegistry';
import { downloadBlob, exportEdlFile, exportOtioFile, grantHandleAccess, relink } from '../store/actions';
import { describeCodecs, exportHint, probeAudioSupport, type AudioSupport } from '../export/codecInfo';
import { EXPORT_BACKENDS, QUALITY_LABELS, bitrateFor, defaultBackendId, resolveOutputSize, runExport, type ContainerFormat, type ExportStatus, type QualityPreset } from '../export';
import { MOUSE_HELP } from '../store/shortcuts';
import { commands } from '../store/commands';
import { useRecovery } from '../store/crashJournal';
import { keyLabel } from '../store/keys';
import { Modal } from './EditDialogs';
import { projectDuration } from '../model/ops';
import { rangeOf } from '../model/markers';
import { activeSequence, sequencesOf } from '../model/tabs';
import { audioTracks, trackLabel, visualTracks } from '../model/tracks';
import { framesToTimecode } from '../model/timecode';

/** Hilfe: alle Kürzel aus dem Befehlsregister, nach Gruppen, plus Mausgesten */
export function HelpDialog() {
  const open = useUI((s) => s.showHelp);
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const m = new Map<string, { id: string; label: string; keys: string }[]>();
    if (!open) return m;
    for (const c of commands.list()) {
      if (!c.key || c.group === 'Automatisierung') continue;
      (m.get(c.group) ?? m.set(c.group, []).get(c.group)!).push({ id: c.id, label: c.label, keys: keyLabel(c.key) });
    }
    return m;
  }, [open]);
  if (!open) return null;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (...t: string[]) => words.every((w) => t.join(' ').toLowerCase().includes(w));
  const mouse = MOUSE_HELP.filter((m) => fits(m.keys, m.action, 'maus'));
  return (
    <Modal title="Tastaturkürzel" wide onClose={() => useUI.getState().set({ showHelp: false })}>
      <input className="help-search" type="search" placeholder="Suchen …" autoFocus value={q} onChange={(e) => setQ(e.target.value)} />
      <p className="dim small">Belegung wie in Adobe Premiere Pro (Windows). Auf Schweizer und deutschen Tastaturen liegt Heben ( ; ) auch auf Ö, Extrahieren ( {"'"} ) auf Ä, Maximieren ( ` ) auf Ü und «Ganze Sequenz zeigen» ( \ ) auf der Taste $ bzw. #.</p>
      <div className="help-cols">
        {[...groups].map(([g, list]) => {
          const hit = list.filter((c) => fits(c.label, c.keys, g));
          return hit.length > 0 && (
            <section key={g}>
              <h4>{g}</h4>
              <table className="keys"><tbody>{hit.map((c) => <tr key={c.id}><td><kbd>{c.keys}</kbd></td><td>{c.label}</td></tr>)}</tbody></table>
            </section>
          );
        })}
        {mouse.length > 0 && (
          <section>
            <h4>Maus in der Timeline</h4>
            <table className="keys"><tbody>{mouse.map((m) => <tr key={m.keys}><td>{m.keys}</td><td>{m.action}</td></tr>)}</tbody></table>
          </section>
        )}
      </div>
    </Modal>
  );
}

export function RelinkDialog() {
  useRuntimeVersion((s) => s.v);
  const assets = useProject((s) => s.project.assets);
  const dismissed = useUI((s) => s.relinkDismissed);
  const pending = useUI((s) => s.pendingHandleAccess);
  const deciding = useRecovery((s) => s.offers.length > 0); // zuerst klären, welcher Stand gilt
  const inputRef = useRef<HTMLInputElement>(null);
  const missing = Object.values(assets).filter((a) => !isOnline(a.id));
  if (missing.length === 0 || dismissed || deciding) return null;
  return (
    <Modal title="Medien verknüpfen" onClose={() => useUI.getState().set({ relinkDismissed: true })}>
      <p>Für folgende Medien fehlt die Datei. Wähle die Originaldateien aus (Zuordnung über Name und Grösse):</p>
      <ul className="missing">
        {missing.map((a) => (
          <li key={a.id}>{a.name}</li>
        ))}
      </ul>
      <input ref={inputRef} type="file" hidden multiple onChange={(e) => { void relink([...(e.target.files ?? [])]); e.target.value = ''; }} />
      <div className="modal-actions">
        <button type="button" className="btn" onClick={() => useUI.getState().set({ relinkDismissed: true })}>Später</button>
        {pending > 0 && (
          <button type="button" className="btn" onClick={() => void grantHandleAccess()} title="Der Browser merkt sich, wo diese Dateien liegen – er braucht nur deine Erlaubnis">
            Gemerkte Dateien öffnen ({pending})
          </button>
        )}
        <button type="button" className="btn primary" onClick={() => inputRef.current?.click()}>Dateien auswählen …</button>
      </div>
    </Modal>
  );
}

const HEIGHT_OPTIONS: { label: string; value: number | null }[] = [
  { label: 'Projektgrösse', value: null },
  { label: '2160p (4K)', value: 2160 },
  { label: '1080p', value: 1080 },
  { label: '720p', value: 720 },
  { label: '480p', value: 480 },
];
const FPS_OPTIONS = [24, 25, 30, 50, 60];

const fmtDuration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`;
};

export function ExportDialog() {
  const open = useUI((s) => s.showExport);
  const project = useProject((s) => s.project);
  const [backendId, setBackendId] = useState(defaultBackendId);
  const [container, setContainer] = useState<ContainerFormat>('mp4');
  const [height, setHeight] = useState<number | null>(null);
  const [fps, setFps] = useState<number | null>(null);
  const [quality, setQuality] = useState<QualityPreset>('medium');
  const [normalize, setNormalize] = useState(false);
  const [scope, setScope] = useState<'marked' | 'all'>('marked');
  const [progress, setProgress] = useState<number | null>(null);
  const [status, setStatus] = useState<ExportStatus | null>(null);
  const [eta, setEta] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const abort = useRef<AbortController | null>(null);
  const t0 = useRef({ start: 0, videoStart: 0 });
  const lastUi = useRef(0);
  const [audioSupport, setAudioSupport] = useState<AudioSupport | null>(null);
  const [written, setWritten] = useState<string | null>(null);
  useEffect(() => {
    if (open) void probeAudioSupport().then(setAudioSupport);
  }, [open]);
  if (!open) return null;

  const total = projectDuration(project);
  const marked = rangeOf(project, total);
  const useRange = !!marked && scope === 'marked';
  const duration = useRange ? marked.b - marked.a : total;
  const backend = EXPORT_BACKENDS.find((b) => b.id === backendId)!;
  const isWc = backend.id === 'webcodecs';
  const running = progress !== null;
  const missing = Object.values(project.assets).filter((a) => !isOnline(a.id)).length;
  const outFps = fps ?? project.fps;
  const hint = isWc && audioSupport ? exportHint(container, audioSupport) : null;
  const size = resolveOutputSize(project.width, project.height, height);
  const close = () => {
    if (!running) useUI.getState().set({ showExport: false });
  };

  const start = async () => {
    setError(null);
    setNotes([]);
    setWritten(null);
    setStatus(null);
    setEta(null);
    setProgress(0);
    const ac = new AbortController();
    abort.current = ac;
    t0.current = { start: performance.now(), videoStart: 0 };
    lastUi.current = 0;
    try {
      // MediaRecorder nimmt die Projektgrösse auf; die Bitrate richtet sich nach dem Preset
      const bits = bitrateFor(project.width, project.height, project.fps, quality, 'avc');
      const out = await runExport(backendId, {
        project,
        options: { videoBitsPerSecond: bits, container, height, fps, quality, normalizeLufs: normalize ? TARGET_LUFS : null, range: useRange ? marked : null },
        signal: ac.signal,
        onProgress: (f) => {
          const now = performance.now();
          if (f < 1 && now - lastUi.current < 100) return;
          lastUi.current = now;
          setProgress(f);
        },
        onStatus: (st) => {
          setStatus(st);
          const now = performance.now();
          if (st.phase === 'video') {
            if (!t0.current.videoStart) t0.current.videoStart = now;
            if (st.frame >= 5) setEta(((now - t0.current.videoStart) / st.frame) * (st.totalFrames - st.frame));
          } else setEta(null);
        },
      });
      downloadBlob(out.result.blob, out.result.filename);
      const msgs = [...(out.result.warnings ?? [])];
      const cd = out.result.codecs;
      setWritten(cd ? `Geschrieben: ${describeCodecs(cd)} (${cd.videoCodecString}${cd.audioCodecString ? ' + ' + cd.audioCodecString : ''})` : null);
      if (out.fellBackBecause) msgs.unshift(`${out.fellBackBecause} – Echtzeit-Aufnahme verwendet.`);
      const st = out.result.stats;
      if (st?.profile) console.info('[Export] Profil (ms):', st.profile, 'gesamt', Math.round(st.elapsedMs));
      const speed = st ? ` (${fmtDuration(st.elapsedMs)}, ${(st.mediaSeconds / (st.elapsedMs / 1000)).toFixed(1)}× Echtzeit)` : '';
      useUI.getState().toast(`Export fertig: ${out.result.filename}${speed}`);
      if (msgs.length || cd) {
        setNotes(msgs);
      } else useUI.getState().set({ showExport: false });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        setError(`${(e as Error).message}${isWc ? ' – Alternativ die Echtzeit-Aufnahme wählen.' : ''}`);
      } else useUI.getState().toast('Export abgebrochen');
    } finally {
      setProgress(null);
      setStatus(null);
      setEta(null);
      abort.current = null;
    }
  };

  const phaseLabel = status
    ? status.phase === 'video'
      ? `Frame ${status.frame} / ${status.totalFrames}`
      : status.phase === 'audio'
        ? 'Ton wird gemischt und kodiert …'
        : status.phase === 'finalize'
          ? 'Datei wird abgeschlossen …'
          : 'Vorbereiten …'
    : 'Läuft … (Echtzeit – Tab im Vordergrund lassen)';
  // Ohne Frame-Zähler (MediaRecorder): Restzeit aus Fortschritt und Laufzeit schätzen
  const etaMs = eta ?? (!status && progress && progress > 0.03 ? ((performance.now() - t0.current.start) / progress) * (1 - progress) : null);

  return (
    <Modal title="Export" onClose={close}>
      <p className="dim">{sequencesOf(project).length > 1 ? <>Sequenz: <strong>{activeSequence(project).name}</strong> · </> : ''}Länge: {framesToTimecode(duration, project.fps)} · {project.width}×{project.height} · {project.fps} fps</p>
      {EXPORT_BACKENDS.map((b) => {
        const usable = b.implemented && b.isSupported();
        return (
          <label key={b.id} className={`radio ${!usable ? 'disabled' : ''}`}>
            <input type="radio" name="backend" checked={backendId === b.id} disabled={running || !usable} onChange={() => setBackendId(b.id)} />
            <span>
              <strong>{b.id === 'webcodecs' ? 'WebCodecs (MP4 / WebM)' : 'MediaRecorder (Fallback, Echtzeit)'}</strong>
              {!usable && <span className="badge">nicht verfügbar</span>}
              <br />
              <span className="dim small">{b.description}</span>
            </span>
          </label>
        );
      })}
      {isWc && (
        <>
          <div className="field-row">
            <label>Format</label>
            <select value={container} disabled={running} onChange={(e) => setContainer(e.target.value as ContainerFormat)}>
              <option value="mp4">MP4 (H.264 + AAC, sonst Opus)</option>
              <option value="webm">WebM (VP9 + Opus)</option>
            </select>
          </div>
          {hint && (
            <p className="hint warn export-hint">
              {hint.text}
              {hint.suggestWebm && !running && (
                <>
                  {' '}
                  <button type="button" className="btn small" onClick={() => setContainer('webm')}>Auf WebM (VP9/Opus) umstellen</button>
                </>
              )}
            </p>
          )}
          <div className="field-row">
            <label>Auflösung</label>
            <select value={height ?? ''} disabled={running} onChange={(e) => setHeight(e.target.value ? Number(e.target.value) : null)}>
              {HEIGHT_OPTIONS.map((o) => (
                <option key={o.label} value={o.value ?? ''}>{o.label}</option>
              ))}
            </select>
            <span className="dim small">&nbsp;{size.width}×{size.height}</span>
          </div>
          <div className="field-row">
            <label>Bildrate</label>
            <select value={fps ?? ''} disabled={running} onChange={(e) => setFps(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Wie Sequenz ({project.fps} fps)</option>
              {FPS_OPTIONS.filter((f) => f !== project.fps).map((f) => (
                <option key={f} value={f}>{f} fps</option>
              ))}
            </select>
          </div>
        </>
      )}
      <div className="field-row">
        <label>Bereich</label>
        <select value={useRange ? 'marked' : 'all'} disabled={running || !marked} onChange={(e) => setScope(e.target.value as typeof scope)}>
          <option value="all">Ganze Sequenz ({framesToTimecode(total, project.fps)})</option>
          {marked && <option value="marked">In bis Out ({framesToTimecode(marked.b - marked.a, project.fps)})</option>}
        </select>
      </div>
      <div className="field-row">
        <label>Qualität</label>
        <select value={quality} disabled={running} onChange={(e) => setQuality(e.target.value as QualityPreset)}>
          {(['low', 'medium', 'high'] as const).map((q) => (
            <option key={q} value={q}>
              {QUALITY_LABELS[q]} (~{(bitrateFor(isWc ? size.width : project.width, isWc ? size.height : project.height, isWc ? outFps : project.fps, q) / 1e6).toFixed(1)} Mbit/s)
            </option>
          ))}
        </select>
      </div>
      <div className="field-row">
        <label title="Misst den Mix vor dem Export und passt den Master-Pegel an (Rundfunk-Ziel EBU R128)">Lautheit</label>
        <label className="check-inline">
          <input type="checkbox" checked={normalize} disabled={running} onChange={(e) => setNormalize(e.target.checked)} /> Auf −23 LUFS anpassen
        </label>
      </div>
      <InterchangeSection />
      {missing > 0 && <p className="warn-text">{missing} Medium/Medien sind offline und erscheinen schwarz bzw. stumm.</p>}
      {running && (
        <>
          <div className="progress">
            <div style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} />
          </div>
          <p className="dim small">
            {phaseLabel} · {Math.round((progress ?? 0) * 100)} %{etaMs !== null && ` · noch ca. ${fmtDuration(etaMs)}`}
          </p>
        </>
      )}
      {error && <p className="warn-text">{error}</p>}
      {written && !running && <p className="hint">{written}</p>}
      {notes.map((n, i) => (
        <p key={i} className="warn-text">{n}</p>
      ))}
      <div className="modal-actions">
        {running ? (
          <button type="button" className="btn danger" onClick={() => abort.current?.abort()}>Abbrechen</button>
        ) : (
          <>
            <button type="button" className="btn" onClick={close}>Schliessen</button>
            <button type="button" className="btn primary" disabled={duration === 0} onClick={start}>Export starten</button>
          </>
        )}
      </div>
    </Modal>
  );
}


/** Schnittlisten für Schnittplätze (Sony Hive, Premiere, Resolve …): EDL je Spur und OpenTimelineIO. */
function InterchangeSection() {
  const p = useProject((s) => s.project);
  // Reihenfolge V1, V2 …, A1, A2 …; vorgewählt ist die unterste Bildspur mit Material
  const tracks = useMemo(() => [...visualTracks(p), ...audioTracks(p)], [p]);
  const filled = useMemo(() => tracks.find((t) => Object.values(p.clips).some((c) => c.trackId === t.id && 'assetId' in c)), [p, tracks]);
  const [trackId, setTrackId] = useState('');
  const sel = (tracks.find((t) => t.id === trackId) ?? filled ?? tracks[0])?.id ?? '';
  return (
    <div className="field-row interchange" title="Nur die Schnittliste (Clips, Zeiten, Tempo, Überblendungen) – verschachtelte Sequenzen, Titel, Untertitel und Effekte werden nicht übertragen">
      <label>Schnittliste</label>
      <select value={sel} onChange={(e) => setTrackId(e.target.value)} aria-label="Spur für EDL">
        {tracks.map((t) => (
          <option key={t.id} value={t.id}>{trackLabel(p, t.id)} · {t.name}</option>
        ))}
      </select>
      <button type="button" className="btn small" disabled={!sel} onClick={() => exportEdlFile(sel)}>EDL (.edl)</button>
      <button type="button" className="btn small" onClick={() => exportOtioFile()}>OTIO (.otio)</button>
    </div>
  );
}
