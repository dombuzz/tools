/** Medien und Timeline-Clips im Quellmonitor öffnen. In/Out, Einfügen und Tasten: siehe editing.ts und commands.ts. */
import { useSourceViewer } from './sourceViewerStore';
import { useProject } from './projectStore';
import { useTransport } from './transportStore';
import { useUI } from './uiStore';
import { sourceFrame, sourceSpan } from '../model/clipTime';
import { sourcePlayer } from '../engine/sourcePlayer';
import { ensurePeaks } from '../engine/mediaRegistry';
import { openNested } from './sequences';

/** Medium im Quellmonitor öffnen (Doppelklick im Media-Bin). */
export function openInSource(assetId: string) {
  const a = useProject.getState().project.assets[assetId];
  if (!a) return;
  sourcePlayer.pause();
  useSourceViewer.getState().openAsset(assetId);
  useUI.getState().setFocus('source');
  if (a.kind !== 'image') void ensurePeaks(assetId);
}

/**
 * Doppelklick auf einen Clip in der Timeline: öffnet sein Medium im Quellmonitor an der Stelle, an der der Playhead
 * im Clip liegt (ausserhalb: Clipanfang). In/Out entsprechen dem Ausschnitt des Clips (Out exklusiv). Eine verschachtelte Sequenz
 * öffnet stattdessen ihren Tab.
 */
export function openClipInSource(clipId: string): boolean {
  const p = useProject.getState().project;
  const c = p.clips[clipId];
  if (c?.kind === 'sequence') return openNested(clipId);
  if (!c || (c.kind !== 'video' && c.kind !== 'audio' && c.kind !== 'image')) return false;
  const a = p.assets[c.assetId];
  if (!a) return false;
  sourcePlayer.pause();
  useUI.getState().setFocus('source');
  if (c.kind === 'image') {
    useSourceViewer.getState().openAsset(a.id);
    return true;
  }
  const head = useTransport.getState().frame;
  const local = Math.min(Math.max(head - c.start, 0), c.duration - 1);
  const span = sourceSpan(c);
  const inF = Math.round(c.srcIn);
  const outF = Math.max(inF + 1, Math.round(c.srcIn + span));
  const frame = Math.min(Math.max(Math.round(sourceFrame(c, local)), inF), outF - 1);
  useSourceViewer.getState().openRange(a.id, frame, inF, outF, c.kind === 'audio' && a.kind === 'video' ? 'audio' : 'both');
  sourcePlayer.seekFrame(frame); // auch wenn dasselbe Medium schon geladen ist
  void ensurePeaks(a.id);
  return true;
}
