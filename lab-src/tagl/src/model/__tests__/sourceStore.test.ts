import { describe, expect, it } from 'vitest';
import { useSourceViewer } from '../../store/sourceViewerStore';
import { useProject } from '../../store/projectStore';

describe('sourceViewerStore', () => {
  it('In/Out erzeugen keine Undo-Schritte und werden je Medium gemerkt', () => {
    const undoBefore = (useProject.getState() as unknown as { past?: unknown[] }).past?.length ?? 0;
    const s = useSourceViewer.getState();
    s.openAsset('a');
    s.setIn(10);
    s.setOut(50, 100);
    expect(useSourceViewer.getState()).toMatchObject({ inFrame: 10, outFrame: 50 });
    useSourceViewer.getState().openAsset('b');
    expect(useSourceViewer.getState()).toMatchObject({ inFrame: null, outFrame: null });
    useSourceViewer.getState().openAsset('a');
    expect(useSourceViewer.getState()).toMatchObject({ inFrame: 10, outFrame: 50, currentFrame: 10 });
    expect((useProject.getState() as unknown as { past?: unknown[] }).past?.length ?? 0).toBe(undoBefore);
  });
  it('In hinter Out löscht Out; Out am letzten Frame = Medienende', () => {
    const s = useSourceViewer.getState();
    s.openAsset('c');
    s.setOut(30, 100);
    s.setIn(60);
    expect(useSourceViewer.getState()).toMatchObject({ inFrame: 60, outFrame: null });
    useSourceViewer.getState().setOut(99, 100);
    expect(useSourceViewer.getState().outFrame).toBe(100);
    useSourceViewer.getState().clearMarks();
    expect(useSourceViewer.getState()).toMatchObject({ inFrame: null, outFrame: null });
  });
});
