/** Aktionen und Tastaturkürzel des Quellmonitors. */
import { useSourceViewer } from './sourceViewerStore';
import { useProject } from './projectStore';
import { sendRangeToTimeline } from './actions';
import { sourcePlayer } from '../engine/sourcePlayer';
import { ensurePeaks } from '../engine/mediaRegistry';

/** Medium im Quellmonitor öffnen (Doppelklick im Media-Bin). */
export function openInSource(assetId: string) {
  const a = useProject.getState().project.assets[assetId];
  if (!a) return;
  sourcePlayer.pause();
  useSourceViewer.getState().openAsset(assetId);
  if (a.kind !== 'image') void ensurePeaks(assetId);
}

export function markIn() {
  const st = useSourceViewer.getState();
  if (st.activeAssetId && sourcePlayer.frames() !== null) st.setIn(st.currentFrame);
}
export function markOut() {
  const st = useSourceViewer.getState();
  const n = sourcePlayer.frames();
  if (st.activeAssetId && n !== null) st.setOut(st.currentFrame, n);
}
export const clearMarks = () => useSourceViewer.getState().clearMarks();

export const SOURCE_SHORTCUTS: { keys: string; action: string }[] = [
  { keys: 'I / O', action: 'Quelle: In- / Out-Punkt setzen (Alt+X: löschen)' },
  { keys: 'J / K / L · Leertaste', action: 'Quelle: Rückwärts / Pause / Vorwärts · Wiedergabe' },
  { keys: '← / →', action: 'Quelle: Ein Frame zurück / vor (Umschalt: 10 Frames)' },
  { keys: ', / .', action: 'Quelle: Bereich einfügen (schiebt nach hinten) / überschreiben' },
];

/**
 * Tastaturkürzel, solange der Quellmonitor den Fokus hat. Gibt true zurück, wenn die Taste verbraucht wurde.
 * Strg/Meta-Kombinationen (Undo, Speichern …) gehen immer an die globalen Kürzel.
 */
export function handleSourceKey(e: KeyboardEvent): boolean {
  const st = useSourceViewer.getState();
  if (!st.open || !st.focused || !st.activeAssetId || e.ctrlKey || e.metaKey) return false;
  const lower = e.key.toLowerCase();
  if (e.altKey) {
    if (lower !== 'x') return false;
    clearMarks();
    return true;
  }
  switch (true) {
    case e.key === ' ':
      sourcePlayer.toggle();
      return true;
    case lower === 'i':
      markIn();
      return true;
    case lower === 'o':
      markOut();
      return true;
    case lower === 'j' || lower === 'k' || lower === 'l':
      sourcePlayer.shuttle(lower.toUpperCase() as 'J' | 'K' | 'L');
      return true;
    case e.key === 'ArrowLeft':
      sourcePlayer.step(e.shiftKey ? -10 : -1);
      return true;
    case e.key === 'ArrowRight':
      sourcePlayer.step(e.shiftKey ? 10 : 1);
      return true;
    case e.key === 'Home':
      sourcePlayer.pause();
      sourcePlayer.seekFrame(0);
      return true;
    case e.key === 'End':
      sourcePlayer.pause();
      sourcePlayer.seekFrame((sourcePlayer.frames() ?? 1) - 1);
      return true;
    case e.key === ',':
      sendRangeToTimeline('insert');
      return true;
    case e.key === '.':
      sendRangeToTimeline('overwrite');
      return true;
  }
  return false;
}
