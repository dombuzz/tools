import { useEffect, useRef, useState } from 'react';
import { getFont, getMode, getScheme, hasOwnFont, setFont, setMode, setOwnFont, setScheme, type FontKey, type Mode, type Scheme } from './theme';

/** Zahnrad-Menü: Hell/Dunkel und Farbschema. */
export function ThemeMenu() {
  const [open, setOpen] = useState(false);
  const [mode, setM] = useState<Mode>(getMode());
  const [scheme, setS] = useState<Scheme>(getScheme());
  const [font, setF] = useState<FontKey>(getFont());
  const [note, setNote] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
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
            <div className="theme-title">Schrift</div>
            <div className="theme-row wrap">
              {pick(font, 'sys', 'System', (v) => { setFont(v); setF(v); })}
              {pick(font, 'arial', 'Arial', (v) => { setFont(v); setF(v); })}
              {pick(font, 'verdana', 'Verdana', (v) => { setFont(v); setF(v); })}
              {pick(font, 'trebuchet', 'Trebuchet MS', (v) => { setFont(v); setF(v); })}
              <button className={`btn ${font === 'own' ? 'on' : ''}`} onClick={() => { if (hasOwnFont() && font !== 'own') { setFont('own'); setF('own'); } else fileRef.current?.click(); }}>Eigene Schrift …</button>
            </div>
            <input ref={fileRef} type="file" accept=".ttf,.otf,.woff,.woff2" hidden onChange={(e) => {
              const file = e.target.files?.[0]; e.target.value = '';
              if (!file) return;
              if (file.size > 2 * 1024 * 1024) { setNote('Schrift ist grösser als 2 MB.'); return; }
              const rd = new FileReader();
              rd.onload = () => { if (setOwnFont(String(rd.result))) { setF('own'); setNote('Die Datei bleibt nur in diesem Browser.'); } else setNote('Speichern nicht möglich.'); };
              rd.readAsDataURL(file);
            }} />
            {note && <div className="dim small">{note}</div>}
            <div className="dim small">Die Spurfarben (Video, Audio, Bild, Text) bleiben gleich.</div>
          </div>
        </>
      )}
    </>
  );
}
