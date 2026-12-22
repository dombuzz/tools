import type { ReactNode } from 'react';
import { useUI, type PanelId } from '../store/uiStore';

/** Bedienfeld: wird beim Anklicken aktiv (blauer Rahmen wie in Premiere) und bestimmt, worauf die Tasten wirken. */
export function Panel({ id, className = '', children }: { id: PanelId; className?: string; children: ReactNode }) {
  const active = useUI((s) => s.focus === id);
  const max = useUI((s) => s.maximized === id);
  return (
    <div className={`panel ${className}${active ? ' active-panel' : ''}${max ? ' maximized' : ''}`} data-panel={id} onPointerDownCapture={() => useUI.getState().setFocus(id)}>
      {children}
    </div>
  );
}
