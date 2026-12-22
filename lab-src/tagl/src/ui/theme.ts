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

// Schrift: dieselben Schlüssel wie auf den übrigen Tools (dbz-font, dbz-fown), ohne Wahl gilt die Systemschrift.
export type FontKey = 'sys' | 'arial' | 'verdana' | 'trebuchet' | 'own';
const FF: Record<string, string> = {
  sys: 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
  arial: 'Arial,Helvetica,sans-serif',
  verdana: 'Verdana,Geneva,sans-serif',
  trebuchet: '"Trebuchet MS",Helvetica,sans-serif',
};
const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
export function getFont(): FontKey {
  const f = read('dbz-font');
  return f === 'arial' || f === 'verdana' || f === 'trebuchet' || (f === 'own' && read('dbz-fown')) ? (f as FontKey) : 'sys';
}
export function applyFont() {
  const f = getFont(); const own = read('dbz-fown');
  let css = '';
  if (f === 'own' && own) css += `@font-face{font-family:"DbzEigen";src:url(${own})}`;
  const fam = f === 'own' ? (own ? `"DbzEigen",${FF.sys}` : '') : f !== 'sys' ? FF[f] : '';
  if (fam) css += `html body,html :is(button,input,select,textarea){font-family:${fam}!important}html :is(code,pre,kbd,samp,.mono,.timecode){font-family:${MONO}!important}`;
  let st = document.getElementById('dbz-font-css');
  if (!css) { st?.remove(); return; }
  if (!st) { st = document.createElement('style'); st.id = 'dbz-font-css'; document.head.appendChild(st); }
  st.textContent = css;
}
export function setFont(f: FontKey) { if (f === 'sys') { try { localStorage.removeItem('dbz-font'); } catch { /* */ } } else write('dbz-font', f); applyFont(); }
/** Eigene Schrift als Data-URL (max. 2 MB), bleibt nur in diesem Browser. */
export function setOwnFont(dataUrl: string): boolean {
  try { localStorage.setItem('dbz-fown', dataUrl); localStorage.setItem('dbz-font', 'own'); } catch { return false; }
  applyFont(); return true;
}
export function hasOwnFont(): boolean { return !!read('dbz-fown'); }
