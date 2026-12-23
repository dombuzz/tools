/**
 * Programmbild zusätzlich in einem eigenen Fenster, z. B. im Vollbild auf einem zweiten Monitor. Das Fenster hat keinen eigenen
 * Code: Inhalt (ui/ProgramWindow.tsx) und Tastatur (shortcuts.ts) kommen aus dem Hauptfenster.
 */
import { create } from 'zustand';
import { engine } from '../engine/playback';
import { useUI } from './uiStore';

interface ProgramWindowState {
  win: Window | null;
  /** Das eigene Fenster ist im Vollbild */
  full: boolean;
}
export const useProgramWindow = create<ProgramWindowState>()(() => ({ win: null, full: false }));

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
/** Gemerkter Platz; `solo`: beim Schliessen gab es (soweit bekannt) nur einen Monitor */
interface Place extends Box {
  full?: boolean;
  solo?: boolean;
}
const NAME = 'tagl-programm';
const PLACE_KEY = 'tagl-programmfenster';
const ASK = 'tagl-vollbild';

/* ------------------------------------------------------------------ Monitore */

/* Window Management API (Chrome, Edge), in den TypeScript-Typen noch nicht enthalten */
interface ScreenInfo {
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
}
interface ScreenDetails {
  screens: ScreenInfo[];
  currentScreen: ScreenInfo;
}
const api = () => window as Window & { getScreenDetails?: () => Promise<ScreenDetails> };
let details: ScreenDetails | null = null;
const loadScreens = () => (api().getScreenDetails?.() ?? Promise.reject()).then((d) => (details = d));

/** Beim Start: nur wenn die Erlaubnis schon besteht, die Monitore einlesen (keine Rückfrage) */
export function initProgramWindow() {
  const ask = navigator.permissions?.query({ name: 'window-management' as PermissionName });
  ask?.then((s) => void (s.state === 'granted' && loadScreens().catch(() => {})), () => {});
}

/** Wohin mit dem Fenster? Letzter Platz, sonst der andere Monitor; `null` = der Browser soll es bei uns öffnen. Rein, getestet. */
export function choosePlace(d: ScreenDetails | null, last: Place | null): { box: Box; full: boolean } | null {
  const inside = (s: ScreenInfo, b: Box) => {
    const x = b.left + b.width / 2;
    const y = b.top + b.height / 2;
    return x >= s.availLeft && x < s.availLeft + s.availWidth && y >= s.availTop && y < s.availTop + s.availHeight;
  };
  const others = d ? d.screens.filter((s) => s !== d.currentScreen) : [];
  if (last && !(last.solo && others.length) && (!d || d.screens.some((s) => inside(s, last)))) return { box: last, full: !!last.full && others.some((s) => inside(s, last)) };
  const s = others[0];
  return s ? { box: { left: s.availLeft, top: s.availTop, width: s.availWidth, height: s.availHeight }, full: true } : null;
}

const readPlace = (): Place | null => {
  try {
    const v = JSON.parse(localStorage.getItem(PLACE_KEY) ?? 'null');
    return v && ['left', 'top', 'width', 'height'].every((k) => Number.isFinite(v[k])) && v.width >= 100 && v.height >= 60 ? v : null;
  } catch {
    return null;
  }
};
const boxOf = (w: Window): Box => ({ left: w.screenX, top: w.screenY, width: w.innerWidth, height: w.innerHeight });

/* ------------------------------------------------------------------- Fenster */

export function toggleProgramWindow(): void {
  const { win } = useProgramWindow.getState();
  if (win && !win.closed) win.close();
  else openWindow();
}

function openWindow() {
  // Ohne Erlaubnis kennt der Browser nur den aktuellen Monitor. Mit einem zweiten wird einmal gefragt (vor dem Öffnen
  // angestossen, solange der Klick noch gilt) und das Fenster nach dem «Zulassen» hinübergeschoben.
  const asking = !details && (screen as Screen & { isExtended?: boolean }).isExtended && api().getScreenDetails ? loadScreens() : null;
  const last = readPlace();
  const place = choosePlace(details, last);
  const width = Math.min(1280, Math.round(screen.availWidth * 0.5));
  const height = Math.round((width * 9) / 16);
  // Vorgabe: unten rechts, damit oben links Platz für die Rückfrage des Browsers bleibt
  const box = place?.box ?? { left: screen.availWidth - width - 40, top: screen.availHeight - height - 60, width, height };
  const win = window.open('', NAME, `popup,left=${Math.round(box.left)},top=${Math.round(box.top)},width=${Math.round(box.width)},height=${Math.round(box.height)}`);
  if (!win) return useUI.getState().toast('Der Browser hat das Fenster blockiert: Pop-ups für diese Seite erlauben und nochmals klicken', 'error');

  const d = win.document;
  d.open();
  d.write('<!doctype html><html lang="de" translate="no"><head><meta charset="utf-8"><title>Programm</title></head><body></body></html>');
  d.close();
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon) d.head.append(d.importNode(icon));

  // Platz laufend merken: Verschieben löst kein Ereignis aus, und beim Schliessen stimmen die Angaben nicht mehr
  let at = box;
  let full = false;
  const note = () => {
    if (win.closed) return onClose();
    full = !!d.fullscreenElement;
    if (full) return;
    // Kleine Abweichungen (gerundete Titelleiste) nicht übernehmen, sonst schrumpft das Fenster bei jedem Öffnen
    const now = boxOf(win);
    if ((Object.keys(now) as (keyof Box)[]).some((k) => Math.abs(now[k] - at[k]) > 10)) at = now;
  };
  const watch = window.setInterval(note, 700);
  const onFull = () => {
    full = !!d.fullscreenElement;
    useProgramWindow.setState({ full });
  };
  const onMessage = (e: MessageEvent) => {
    if (e.source === window && e.data === ASK) enterFullscreen(win);
  };
  const chooseHost = () => engine.setHost(document.hidden && !d.hidden ? win : window);
  const closeWithPage = () => win.close();
  const onClose = () => {
    window.clearInterval(watch);
    window.removeEventListener('pagehide', closeWithPage);
    document.removeEventListener('visibilitychange', chooseHost);
    engine.setHost(window);
    if (useProgramWindow.getState().win !== win) return;
    try {
      localStorage.setItem(PLACE_KEY, JSON.stringify({ ...at, full, solo: !details || details.screens.length < 2 } satisfies Place));
    } catch {
      /* Speicher nicht verfügbar */
    }
    useProgramWindow.setState({ win: null, full: false });
  };
  d.addEventListener('fullscreenchange', onFull);
  d.addEventListener('visibilitychange', chooseHost);
  document.addEventListener('visibilitychange', chooseHost);
  win.addEventListener('message', onMessage);
  win.addEventListener('pagehide', onClose);
  window.addEventListener('pagehide', closeWithPage);
  useProgramWindow.setState({ win, full: false });
  win.focus();
  // Vollbild braucht einen Klick oder eine Taste im Fenster – ausser der Browser erlaubt dieser Seite automatisches Vollbild
  if (place?.full) d.documentElement.requestFullscreen().catch(() => {});

  asking?.then(() => {
    const to = choosePlace(details, null);
    if (!to || win.closed) return;
    win.moveTo(to.box.left, to.box.top);
    win.resizeTo(to.box.width, to.box.height);
  }, () => {});
}

const enterFullscreen = (win: Window) =>
  void win.document.documentElement.requestFullscreen().catch(() => useUI.getState().toast('Vollbild: im Programmfenster doppelklicken oder dort F drücken'));

/** Vollbild des eigenen Fensters umschalten; false = es ist keines offen */
export function toggleProgramFullscreen(): boolean {
  const { win } = useProgramWindow.getState();
  if (!win || win.closed) return false;
  if (win.document.fullscreenElement) void win.document.exitFullscreen();
  else if (win.navigator.userActivation?.isActive) enterFullscreen(win);
  // Geklickt wurde im Hauptfenster: die Berechtigung dieses Klicks weitergeben (Capability Delegation, Chrome/Edge)
  else win.postMessage(ASK, { targetOrigin: '/', delegate: 'fullscreen' } as WindowPostMessageOptions);
  return true;
}
