import { useEffect } from 'react';
import { engine } from './engine/playback';
import { useProject } from './store/projectStore';
import { useUI } from './store/uiStore';
import { autoRelink, importPicked } from './store/actions';
import { filesFromDrop } from './engine/fileHandles';
import { useShortcuts } from './store/shortcuts';
import { Topbar } from './ui/Topbar';
import { MediaBin } from './ui/MediaBin';
import { Preview } from './ui/Preview';
import { SourceViewer } from './ui/SourceViewer';
import { useSourceViewer } from './store/sourceViewerStore';
import { Inspector } from './ui/Inspector';
import { Mixer } from './ui/Mixer';
import { Timeline } from './ui/timeline/Timeline';
import { ExportDialog, HelpDialog, RelinkDialog } from './ui/Dialogs';
import { Palette } from './ui/Palette';
import { Toasts } from './ui/Toasts';

export default function App() {
  const timelineH = useUI((s) => s.timelineH);
  const showMixer = useUI((s) => s.showMixer);
  const svOpen = useSourceViewer((s) => s.open);
  const setSvOpen = useSourceViewer((s) => s.setOpen);
  useShortcuts();

  useEffect(() => {
    engine.init();
    void autoRelink(false); // Autosave-Projekt: Medien über gemerkte Handles wiederherstellen (ohne Nachfrage)
    const warn = (e: BeforeUnloadEvent) => {
      if (useProject.getState().dirty) e.preventDefault();
    };
    // Dateien irgendwo ins Fenster ziehen = importieren (Spuren/Bin fangen ihre Drops selbst ab)
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (e.dataTransfer?.files.length) {
        e.preventDefault();
        void filesFromDrop(e.dataTransfer).then(importPicked); // Handles müssen synchron im Drop abgeholt werden
      }
    };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);

  const startSplit = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => useUI.getState().setTimelineH(Math.max(180, Math.min(window.innerHeight * 0.75, window.innerHeight - ev.clientY)));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div className="app" style={{ gridTemplateRows: `44px minmax(0, 1fr) auto 6px ${timelineH}px` }}>
      <Topbar />
      <div className="workspace">
        <MediaBin />
        <div className="monitor">
          <div className="monitor-tabs" role="tablist">
            <button role="tab" aria-selected={!svOpen} className={!svOpen ? 'on' : ''} onClick={() => setSvOpen(false)}>Programm</button>
            <button role="tab" aria-selected={svOpen} className={svOpen ? 'on' : ''} onClick={() => setSvOpen(true)}>Quelle</button>
          </div>
          <div className="monitor-body" style={{ display: svOpen ? 'none' : undefined }}>
            <Preview />
          </div>
          <div className="monitor-body" style={{ display: svOpen ? undefined : 'none' }}>
            <SourceViewer />
          </div>
        </div>
        <Inspector />
      </div>
      {showMixer ? <Mixer /> : <div />}
      <div className="splitter" onPointerDown={startSplit} />
      <Timeline />
      <ExportDialog />
      <HelpDialog />
      <Palette />
      <RelinkDialog />
      <Toasts />
    </div>
  );
}
