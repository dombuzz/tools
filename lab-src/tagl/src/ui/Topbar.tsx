import { ThemeMenu } from './ThemeMenu';
import { CaptionIO } from './CaptionIO';
import { useRef } from 'react';
import { useProject } from '../store/projectStore';
import { useUI } from '../store/uiStore';
import { newProject, openProjectFile, saveProjectFile, setProjectSettings } from '../store/actions';
import { FPS_OPTIONS, RESOLUTIONS } from '../model/defaults';
import { Icon } from './Icon';

export function Topbar() {
  const project = useProject((s) => s.project);
  const dirty = useProject((s) => s.dirty);
  const showMixer = useUI((s) => s.showMixer);
  const undoLabel = useProject((s) => s.past[s.past.length - 1]?.label);
  const redoLabel = useProject((s) => s.future[s.future.length - 1]?.label);
  const inputRef = useRef<HTMLInputElement>(null);
  const hasClips = Object.keys(project.clips).length > 0;
  const resKey = `${project.width}x${project.height}`;
  const resOptions = RESOLUTIONS.some((r) => `${r.width}x${r.height}` === resKey)
    ? RESOLUTIONS
    : [...RESOLUTIONS, { label: `${project.width} × ${project.height}`, width: project.width, height: project.height }];

  return (
    <header className="topbar">
      <a className="brand" href="/lab/" title="Zurück zum Lab" style={{ textDecoration: 'none' }}>TAGL</a>
      <input className="project-name" value={project.name} onChange={(e) => setProjectSettings({ name: e.target.value })} title="Projektname" />
      {dirty && <span className="dirty" title="Ungespeicherte Änderungen">●</span>}
      <div className="sep" />
      <button className="icon-btn" title="Neues Projekt" onClick={newProject}><Icon name="plus" /></button>
      <button className="icon-btn" title="Projekt öffnen (.nle.json)" onClick={() => inputRef.current?.click()}><Icon name="folder" /></button>
      <input ref={inputRef} type="file" hidden accept=".json,application/json" onChange={(e) => { const f = e.target.files?.[0]; if (f) void openProjectFile(f); e.target.value = ''; }} />
      <button className="icon-btn" title="Projekt speichern (Strg+S)" onClick={saveProjectFile}><Icon name="save" /></button>
      <div className="sep" />
      <button className="icon-btn" disabled={!undoLabel} title={undoLabel ? `Rückgängig: ${undoLabel} (Strg+Z)` : 'Rückgängig'} onClick={() => useProject.getState().undo()}><Icon name="undo" /></button>
      <button className="icon-btn" disabled={!redoLabel} title={redoLabel ? `Wiederholen: ${redoLabel} (Strg+Umschalt+Z)` : 'Wiederholen'} onClick={() => useProject.getState().redo()}><Icon name="redo" /></button>
      <div className="spacer" />
      <select
        value={resKey}
        title="Projektauflösung"
        onChange={(e) => {
          const [w, h] = e.target.value.split('x').map(Number);
          setProjectSettings({ width: w, height: h });
        }}
      >
        {resOptions.map((r) => (
          <option key={`${r.width}x${r.height}`} value={`${r.width}x${r.height}`}>{r.label}</option>
        ))}
      </select>
      <select value={project.fps} disabled={hasClips} title={hasClips ? 'Bildrate lässt sich nur in einem Projekt ohne Clips ändern' : 'Bildrate'} onChange={(e) => setProjectSettings({ fps: Number(e.target.value) })}>
        {FPS_OPTIONS.map((f) => (
          <option key={f} value={f}>{f} fps</option>
        ))}
      </select>
      <CaptionIO compact />
      <button className={`btn ${showMixer ? 'on' : ''}`} title="Audio-Mixer ein-/ausblenden" onClick={() => useUI.getState().set({ showMixer: !showMixer })}><Icon name="sliders" size={14} /> <span className="lbl">Mixer</span></button>
      <ThemeMenu />
      <button className="btn primary" title="Exportieren (Strg+E)" onClick={() => useUI.getState().set({ showExport: true })}><Icon name="download" size={14} /> <span className="lbl">Export</span></button>
      <button className="icon-btn" title="Tastaturkürzel" onClick={() => useUI.getState().set({ showHelp: true })}><Icon name="help" /></button>
    </header>
  );
}
