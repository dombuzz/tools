import { useEffect, useMemo, useRef, useState } from 'react';
import { useUI } from '../store/uiStore';
import { commands } from '../store/commands';
import { keyLabel } from '../store/keys';

/** Befehlssuche (Strg+Alt+K): sucht in allen Befehlen ohne Pflichtparameter und führt sie aus. */
export function Palette() {
  const open = useUI((s) => s.showPalette);
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const items = useMemo(() => {
    if (!open) return [];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return commands
      .list()
      .filter((c) => Object.values(c.params).every((p) => (p as { optional?: boolean }).optional))
      .filter((c) => c.id !== 'ui.palette' && c.group !== 'Automatisierung')
      .filter((c) => {
        const hay = `${c.label} ${c.group} ${keyLabel(c.key)} ${c.id}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      });
  }, [open, q]);
  useEffect(() => { if (open) { setQ(''); setIdx(0); } }, [open]);
  useEffect(() => { setIdx(0); }, [q]);
  useEffect(() => { listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [idx]);
  if (!open) return null;
  const close = () => useUI.getState().set({ showPalette: false });
  const run = (i: number) => {
    const c = items[i];
    if (!c || !c.enabled) return;
    close();
    const r = commands.exec(c.id);
    if (!r.ok) useUI.getState().toast(r.error, 'error');
  };
  return (
    <div className="modal-backdrop palette-back" onMouseDown={close}>
      <div className="modal palette" role="dialog" aria-label="Befehlspalette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          className="palette-input"
          placeholder="Befehl suchen …  (↑ ↓ Enter, Esc)"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') close();
            else if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(items.length - 1, i + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
            else if (e.key === 'Enter') { e.preventDefault(); run(idx); }
          }}
        />
        <div className="palette-list" ref={listRef} role="listbox">
          {items.length === 0 && <div className="palette-empty">Kein Befehl gefunden</div>}
          {items.map((c, i) => (
            <div
              key={c.id}
              role="option"
              aria-selected={i === idx}
              aria-disabled={!c.enabled}
              className={`palette-item ${i === idx ? 'on' : ''} ${c.enabled ? '' : 'off'}`}
              onMouseMove={() => setIdx(i)}
              onClick={() => run(i)}
            >
              <span className="pi-group">{c.group}</span>
              <span className="pi-label">{c.label}</span>
              {c.key && <kbd>{keyLabel(c.key)}</kbd>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
