import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useUI } from '../store/uiStore';

/** Ein Menü für alles: Kontextmenüs der Timeline, der Monitore und des Media-Bins (Zustand `ui.menu`). */
export function ContextMenu() {
  const menu = useUI((s) => s.menu);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const close = () => useUI.setState({ menu: null });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!menu || !el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(4, Math.min(menu.x, window.innerWidth - r.width - 6)), top: Math.max(4, Math.min(menu.y, window.innerHeight - r.height - 6)) });
    el.focus({ preventScroll: true });
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const out = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    window.addEventListener('pointerdown', out, true);
    window.addEventListener('wheel', out, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', out, true);
      window.removeEventListener('wheel', out, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [menu]);
  if (!menu) return null;

  const items = menu.items.filter((it, i, a) => !it.sep || (i > 0 && i < a.length - 1 && !a[i - 1].sep));
  const step = (d: number) => {
    const btns = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    if (!btns.length) return;
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    btns[(i + d + btns.length) % btns.length].focus();
  };
  return (
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      tabIndex={-1}
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || e.key === 'Tab') close();
        else if (e.key === 'ArrowDown') step(1);
        else if (e.key === 'ArrowUp') step(ref.current === document.activeElement ? 0 : -1);
        else return;
        e.preventDefault();
      }}
    >
      {items.map((it, i) =>
        it.sep ? (
          <hr key={i} />
        ) : (
          <button
            key={i}
            role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={it.checked}
            disabled={it.disabled}
            onPointerEnter={(e) => e.currentTarget.focus({ preventScroll: true })}
            onClick={() => {
              close();
              it.run?.();
            }}
          >
            <span className="tick">{it.checked ? '✓' : ''}</span>
            <span className="lbl">{it.label}</span>
            {it.keys && <kbd>{it.keys}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}
