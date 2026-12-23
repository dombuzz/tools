import { ThemeMenu } from './ThemeMenu';
import { CaptionIO } from './CaptionIO';
import { useProject } from '../store/projectStore';
import { useUI } from '../store/uiStore';
import { newProject, pickProjectFile, saveProjectFile, setProjectSettings } from '../store/actions';
import { FPS_OPTIONS, RESOLUTIONS } from '../model/defaults';
import { Icon } from './Icon';

/** Verlauf als Menü: mehrere Schritte auf einmal zurück oder vor */
function history(e: React.MouseEvent, dir: 'past' | 'future') {
  e.preventDefault();
  const list = [...useProject.getState()[dir]].reverse().slice(0, 25);
  if (!list.length) return;
  const run = (n: number) => () => {
    for (let i = 0; i < n; i++) useProject.getState()[dir === 'past' ? 'undo' : 'redo']();
  };
  useUI.setState({ menu: { x: e.clientX, y: e.clientY, items: list.map((s, i) => ({ label: s.label, run: run(i + 1) })) } });
}

export function Topbar() {
  const project = useProject((s) => s.project);
  const dirty = useProject((s) => s.dirty);
  const showMixer = useUI((s) => s.side === 'mixer');
  const undoLabel = useProject((s) => s.past[s.past.length - 1]?.label);
  const redoLabel = useProject((s) => s.future[s.future.length - 1]?.label);
  const hasClips = Object.keys(project.clips).length > 0;
  const resKey = `${project.width}x${project.height}`;
  const resOptions = RESOLUTIONS.some((r) => `${r.width}x${r.height}` === resKey)
    ? RESOLUTIONS
    : [...RESOLUTIONS, { label: `${project.width} × ${project.height}`, width: project.width, height: project.height }];

  return (
    <header className="topbar">
      <a className="brand" href="/lab/" title="Zurück zum Lab" style={{ textDecoration: 'none' }}>TAGL</a>
      <input className="project-name" value={project.name} onChange={(e) => setProjectSettings({ name: e.target.value })} title="Projektname" onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      {dirty && <span className="dirty" title="Ungespeicherte Änderungen">●</span>}
      <div className="sep" />
      <button className="icon-btn" title="Neues Projekt (Strg+Alt+N)" onClick={newProject}><Icon name="plus" /></button>
      <button className="icon-btn" title="Projekt öffnen (Strg+O)" onClick={() => void pickProjectFile()}><Icon name="folder" /></button>
      <button className="icon-btn" title="Projekt speichern (Strg+S)" onClick={saveProjectFile}><Icon name="save" /></button>
      <div className="sep" />
      <button className="icon-btn" disabled={!undoLabel} title={undoLabel ? `Rückgängig: ${undoLabel} (Strg+Z)\nRechtsklick: Verlauf` : 'Rückgängig'} onClick={() => useProject.getState().undo()} onContextMenu={(e) => history(e, 'past')}><Icon name="undo" /></button>
      <button className="icon-btn" disabled={!redoLabel} title={redoLabel ? `Wiederholen: ${redoLabel} (Strg+Umschalt+Z)` : 'Wiederholen'} onClick={() => useProject.getState().redo()} onContextMenu={(e) => history(e, 'future')}><Icon name="redo" /></button>
      <div className="spacer" />
      <select
        value={resKey}
        title="Auflösung der offenen Sequenz"
        onChange={(e) => {
          const [w, h] = e.target.value.split('x').map(Number);
          setProjectSettings({ width: w, height: h });
        }}
      >
        {resOptions.map((r) => (
          <option key={`${r.width}x${r.height}`} value={`${r.width}x${r.height}`}>{r.label}</option>
        ))}
      </select>
      <select value={project.fps} disabled={hasClips} title={hasClips ? 'Bildrate lässt sich nur in einer Sequenz ohne Clips ändern' : 'Bildrate der offenen Sequenz'} onChange={(e) => setProjectSettings({ fps: Number(e.target.value) })}>
        {FPS_OPTIONS.map((f) => (
          <option key={f} value={f}>{f} fps</option>
        ))}
      </select>
      <CaptionIO compact />
      <button className={`btn ${showMixer ? 'on' : ''}`} title="Audio-Mixer (Umschalt+6)" onClick={() => useUI.getState().setFocus(showMixer ? 'source' : 'mixer')}><Icon name="sliders" size={14} /> <span className="lbl">Mixer</span></button>
      <ThemeMenu />
      <button className="btn primary" title="Medien exportieren (Strg+M)" onClick={() => useUI.getState().set({ showExport: true })}><Icon name="download" size={14} /> <span className="lbl">Export</span></button>
      <button className="icon-btn" title="Tastaturkürzel (F1)" onClick={() => useUI.getState().set({ showHelp: true })}><Icon name="help" /></button>
    </header>
  );
}
