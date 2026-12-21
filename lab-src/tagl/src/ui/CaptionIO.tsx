import { useRef, useState } from 'react';
import { useProject } from '../store/projectStore';
import { useUI } from '../store/uiStore';
import { exportCaptionsFile, importCaptionsText } from '../store/actions';

/** Untertitel importieren/exportieren (Topbar und Media-Bin). */
export function CaptionIO({ compact = false }: { compact?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const has = useProject((s) => s.project.tracks.some((t) => t.kind === 'caption') && Object.values(s.project.clips).some((c) => c.kind === 'caption'));
  const sel = useUI((s) => s.selection);
  const selTrack = useProject((s) => {
    const c = sel.length === 1 ? s.project.clips[sel[0]] : undefined;
    return c?.kind === 'caption' ? c.trackId : undefined;
  });
  const onFile = async (f?: File) => {
    if (!f) return;
    importCaptionsText(f.name, await f.text(), selTrack);
  };
  const [open, setOpen] = useState(false);
  if (compact) {
    return (
      <span className="caption-io caption-menu-wrap">
        <button className={`btn small ${open ? 'on' : ''}`} aria-haspopup="menu" aria-expanded={open} title="Untertitel importieren oder exportieren" onClick={() => setOpen(!open)}>
          Untertitel <span aria-hidden>▾</span>
        </button>
        <input ref={ref} type="file" accept=".srt,.vtt,text/vtt,application/x-subrip,text/plain" hidden onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
        {open && (
          <>
            <div className="track-menu-back" onClick={() => setOpen(false)} />
            <div className="track-menu caption-menu" role="menu">
              <button onClick={() => { setOpen(false); ref.current?.click(); }} title="SRT oder WebVTT als neue Untertitel-Spur laden (bei gewähltem Untertitel: auf dessen Spur)">Importieren (.srt / .vtt) …</button>
              <button disabled={!has} onClick={() => { setOpen(false); exportCaptionsFile('srt'); }}>Exportieren als SRT</button>
              <button disabled={!has} onClick={() => { setOpen(false); exportCaptionsFile('vtt'); }}>Exportieren als WebVTT</button>
            </div>
          </>
        )}
      </span>
    );
  }
  return (
    <span className="caption-io">
      <button className="btn small" title="SRT oder WebVTT als neue Untertitel-Spur laden (bei gewähltem Untertitel: auf dessen Spur)" onClick={() => ref.current?.click()}>
        Untertitel importieren (.srt/.vtt)
      </button>
      <input ref={ref} type="file" accept=".srt,.vtt,text/vtt,application/x-subrip,text/plain" hidden onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
      <button className="btn small" disabled={!has} title="Alle Untertitel als SRT exportieren" onClick={() => exportCaptionsFile('srt')}>
        {compact ? '.srt' : 'Untertitel exportieren (.srt)'}
      </button>
      <button className="btn small" disabled={!has} title="Alle Untertitel als WebVTT exportieren" onClick={() => exportCaptionsFile('vtt')}>
        {compact ? '.vtt' : '(.vtt)'}
      </button>
    </span>
  );
}
