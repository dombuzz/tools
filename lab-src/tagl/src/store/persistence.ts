import { useRecovery } from './crashJournal';
import { useProject } from './projectStore';
import { useUI } from './uiStore';
import { parseFile, serializeProject } from '../model/serialize';
import { isBlank } from '../model/tabs';
import type { Project } from '../model/types';

const KEY = 'nle-web:autosave';
const IDB_NAME = 'nle-web-autosave';
const IDB_STORE = 'projects';

/* ---- IndexedDB als Ausweichort, wenn localStorage voll ist (LUTs können über 1 MB gross sein) ---- */
function idbOpen(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbPut(text: string): Promise<void> {
  const db = await idbOpen();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put({ text, at: Date.now() }, KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
async function idbGet(): Promise<string | undefined> {
  const db = await idbOpen();
  const rec = await new Promise<{ text: string } | undefined>((resolve, reject) => {
    const req = db.transaction(IDB_STORE).objectStore(IDB_STORE).get(KEY);
    req.onsuccess = () => resolve(req.result as { text: string } | undefined);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return rec?.text;
}
async function idbDelete(): Promise<void> {
  const db = await idbOpen();
  await new Promise<void>((resolve) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

/** Sicherung, wie sie beim Start geöffnet wurde */
export interface Autosave {
  project: Project;
  /** Zeitpunkt (ms) */
  at: number;
}
function restore(text: string): Autosave | null {
  const { project, savedAt } = parseFile(text);
  if (isBlank(project)) return null;
  useProject.getState().replace(project);
  return { project, at: savedAt };
}

let warned = false;
let usedIdb = false;

/** Schreibt den Autosave: zuerst localStorage, bei vollem Speicher IndexedDB; meldet einmal, wenn beides scheitert. */
export const writeAutosave = async (text: string): Promise<'local' | 'idb' | 'failed'> => (saveLocal(text) ? 'local' : saveElsewhere(text));

/** Sofort und fertig, wenn die Funktion zurückkehrt; false = Speicher voll oder nicht verfügbar */
function saveLocal(text: string): boolean {
  try {
    localStorage.setItem(KEY, text);
  } catch {
    return false;
  }
  if (usedIdb) { usedIdb = false; void idbDelete().catch(() => {}); }
  return true;
}
async function saveElsewhere(text: string): Promise<'idb' | 'failed'> {
  try {
    await idbPut(text);
    usedIdb = true;
    try { localStorage.removeItem(KEY); } catch { /* egal */ }
    return 'idb';
  } catch {
    if (!warned) {
      warned = true;
      useUI.getState().toast('Automatisches Sichern nicht möglich (Speicher voll?). Bitte das Projekt mit Strg+S speichern.', 'error');
    }
    return 'failed';
  }
}

export interface Persistence {
  /** Die beim Start geöffnete Sicherung; null = es gab keine */
  restored: Promise<Autosave | null>;
  /** Vorgemerktes sofort sichern. true = der jetzige Stand liegt sicher im Autosave */
  saveNow: () => boolean;
}
/** Autosave (nur Projektmodell; Medien müssen nach einem Neustart neu verknüpft werden). */
export function initPersistence(): Persistence {
  let restored: Persistence['restored'] = Promise.resolve(null);
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) restored = Promise.resolve(restore(saved));
    else if (typeof indexedDB !== 'undefined') {
      // Ausweichort: asynchron laden, aber nur, wenn inzwischen nichts bearbeitet wurde
      restored = idbGet().then((t) => (t && !useProject.getState().dirty && Object.keys(useProject.getState().project.clips).length === 0 ? restore(t) : null)).catch(() => null);
    }
  } catch {
    /* defekter oder fehlender Autosave: ignorieren */
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  let safe = true;
  let writes = 0;
  /** Nach einem Absturz ist die Sicherung eine der beiden Möglichkeiten: Bis zur Entscheidung bleibt sie, wie sie ist */
  const asking = () => useRecovery.getState().offers.length > 0;
  const flush = () => {
    if (!pending) return safe;
    if (asking()) return false;
    pending = false;
    clearTimeout(timer);
    const mine = ++writes;
    const text = serializeProject(useProject.getState().project);
    safe = saveLocal(text);
    if (!safe) void saveElsewhere(text).then((r) => void (safe ||= r === 'idb' && mine === writes));
    return safe;
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void (asking() ? later() : flush()), 1500);
  };
  useProject.subscribe((s, prev) => {
    if (s.project === prev.project) return;
    pending = true;
    later();
  });
  // Beim Verlassen oder Verstecken des Tabs sofort sichern (die letzten 1,5 s gehen sonst verloren)
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  return { restored, saveNow: flush };
}
