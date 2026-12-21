// Darstellung: Hell/Dunkel und Farbschema (Tagl wie bisher oder Tools mit Rot/Koralle).
// Wahl pro Browser in localStorage; Hell/Dunkel teilt sich den Schlüssel `dbz-theme` mit den übrigen Tools.
export type Mode = 'dark' | 'light';
export type Scheme = 'tagl' | 'tools';

const read = (k: string): string | null => {
  try { return localStorage.getItem(k); } catch { return null; }
};
const write = (k: string, v: string) => {
  try { localStorage.setItem(k, v); } catch { /* Speicher nicht verfügbar */ }
};

export function getMode(): Mode { return read('dbz-theme') === 'light' ? 'light' : 'dark'; }
export function getScheme(): Scheme { return read('tagl-scheme') === 'tools' ? 'tools' : 'tagl'; }

export function applyTheme(mode: Mode = getMode(), scheme: Scheme = getScheme()) {
  const r = document.documentElement;
  r.dataset.theme = mode;
  r.dataset.scheme = scheme;
  r.style.colorScheme = mode;
}
export function setMode(m: Mode) { write('dbz-theme', m); applyTheme(m, getScheme()); }
export function setScheme(s: Scheme) { write('tagl-scheme', s); applyTheme(getMode(), s); }
