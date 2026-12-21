import { useEffect, useState } from 'react';
import { getMode, getScheme, setMode, setScheme, type Mode, type Scheme } from './theme';

/** Zahnrad-Menü: Hell/Dunkel und Farbschema. */
export function ThemeMenu() {
  const [open, setOpen] = useState(false);
  const [mode, setM] = useState<Mode>(getMode());
  const [scheme, setS] = useState<Scheme>(getScheme());
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);
  const pick = <T extends string>(cur: T, v: T, label: string, on: (v: T) => void) => (
    <button className={`btn ${cur === v ? 'on' : ''}`} aria-pressed={cur === v} onClick={() => on(v)}>{label}</button>
  );
  return (
    <>
      <button className={`btn ${open ? 'on' : ''}`} title="Darstellung" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>⚙</button>
      {open && (
        <>
          <div className="track-menu-back" onClick={() => setOpen(false)} />
          <div className="theme-menu" role="menu">
            <div className="theme-title">Darstellung</div>
            <div className="theme-row">
              {pick(mode, 'dark', 'Dunkel', (v) => { setMode(v); setM(v); })}
              {pick(mode, 'light', 'Hell', (v) => { setMode(v); setM(v); })}
            </div>
            <div className="theme-title">Farben</div>
            <div className="theme-row">
              {pick(scheme, 'tagl', 'Tagl (Blau)', (v) => { setScheme(v); setS(v); })}
              {pick(scheme, 'tools', 'Tools (Rot)', (v) => { setScheme(v); setS(v); })}
            </div>
            <div className="dim small">Die Spurfarben (Video, Audio, Bild, Text) bleiben gleich.</div>
          </div>
        </>
      )}
    </>
  );
}
