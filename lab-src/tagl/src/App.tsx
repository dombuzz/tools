import { useEffect, type ReactNode } from 'react';
import { engine } from './engine/playback';
import { useProject } from './store/projectStore';
import { useUI, type SideTab } from './store/uiStore';
import { autoRelink, importPicked } from './store/actions';
import { activeSequence, sequencesOf } from './model/tabs';
import { filesFromDrop } from './engine/fileHandles';
import { useShortcuts } from './store/shortcuts';
import { Topbar } from './ui/Topbar';
import { MediaBin } from './ui/MediaBin';
import { Preview } from './ui/Preview';
import { SourceViewer } from './ui/SourceViewer';
import { useSourceViewer } from './store/sourceViewerStore';
import { Inspector } from './ui/Inspector';
import { Mixer } from './ui/Mixer';
import { Scopes } from './ui/Scopes';
import { Timeline } from './ui/timeline/Timeline';
import { TABS_H } from './ui/timeline/constants';
import { ExportDialog, HelpDialog, RelinkDialog } from './ui/Dialogs';
import { Palette } from './ui/Palette';
import { Toasts } from './ui/Toasts';
import './store/selection'; // verknüpfte und gruppierte Clips gemeinsam wählen
import { ContextMenu } from './ui/ContextMenu';
import { EditDialogs } from './ui/EditDialogs';
import { Panel } from './ui/Panel';
import { ProgramWindow } from './ui/ProgramWindow';
import { RecoveryDialog } from './ui/RecoveryDialog';

export default function App() {
  const timelineH = useUI((s) => s.timelineH);
  const side = useUI((s) => s.side);
  const name = useProject((s) => (sequencesOf(s.project).length > 1 ? activeSequence(s.project).name : s.project.name));
  const activeId = useSourceViewer((s) => s.activeAssetId);
  const source = useProject((s) => (activeId ? s.project.assets[activeId]?.name : undefined));
  useShortcuts();

  useEffect(() => {
    useSourceViewer.getState().setOpen(true); // Quelle und Programm stehen nebeneinander, der Quellmonitor ist immer offen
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
    const move = (ev: PointerEvent) => useUI.getState().setTimelineH(Math.max(180, Math.min(window.innerHeight * 0.75, window.innerHeight - ev.clientY - TABS_H)));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /** Reiter links vom Programm; ein Klick auf den offenen Mixer oder die offenen Scopes klappt sie ein (zurück zur Quelle) */
  const tab = (id: SideTab, label: ReactNode) => (
    <button role="tab" aria-selected={side === id} className={side === id ? 'on' : ''} title={side === id && id !== 'source' ? 'Einklappen: zurück zur Quelle' : undefined} onClick={(e) => e.detail < 2 && useUI.getState().setFocus(side === id ? 'source' : id)}>{label}</button>
  );

  return (
    <div className="app" style={{ gridTemplateRows: `44px minmax(0, 1fr) 6px ${timelineH + TABS_H}px` }}>
      <Topbar />
      <div className="workspace">
        <MediaBin />
        <div className="monitor">
          <Panel id={side} className="monitor-col">
            <div className="monitor-title mon-tabs" role="tablist">
              {tab('source', <>Quelle{source ? <span>: {source}</span> : null}</>)}
              {tab('mixer', 'Audio-Mixer')}
              {tab('scopes', 'Scopes')}
            </div>
            <div className={`mon-fill${side === 'source' ? '' : ' off'}`}><SourceViewer /></div>
            {side === 'mixer' && <Mixer />}
            {side === 'scopes' && <Scopes />}
          </Panel>
          <Panel id="program" className="monitor-col">
            <div className="monitor-title">Programm<span>: {name}</span></div>
            <Preview />
          </Panel>
        </div>
        <Inspector />
      </div>
      <div className="splitter" onPointerDown={startSplit} />
      <Timeline />
      <ExportDialog />
      <HelpDialog />
      <EditDialogs />
      <ContextMenu />
      <ProgramWindow />
      <Palette />
      <RelinkDialog />
      <RecoveryDialog />
      <Toasts />
    </div>
  );
}
