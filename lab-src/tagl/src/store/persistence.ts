import { useProject } from './projectStore';
import { useUI } from './uiStore';
import { parseProject, serializeProject } from '../model/serialize';
import { allClips, sequencesOf } from '../model/tabs';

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

function restore(text: string): boolean {
  const p = parseProject(text);
  if (!allClips(p).length && !Object.keys(p.assets).length && sequencesOf(p).length < 2) return false;
  useProject.getState().replace(p);
  return true;
}

let warned = false;
let usedIdb = false;

/** Schreibt den Autosave: zuerst localStorage, bei vollem Speicher IndexedDB; meldet einmal, wenn beides scheitert. */
export async function writeAutosave(text: string): Promise<'local' | 'idb' | 'failed'> {
  try {
    localStorage.setItem(KEY, text);
    if (usedIdb) { usedIdb = false; void idbDelete().catch(() => {}); }
    return 'local';
  } catch {
    /* Speicher voll oder nicht verfügbar: Ausweichort versuchen */
  }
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

/** Autosave (nur Projektmodell; Medien müssen nach einem Neustart neu verknüpft werden). */
export function initPersistence() {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) restore(saved);
    else if (typeof indexedDB !== 'undefined') {
      // Ausweichort: asynchron laden, aber nur, wenn inzwischen nichts bearbeitet wurde
      void idbGet().then((t) => {
        if (t && !useProject.getState().dirty && Object.keys(useProject.getState().project.clips).length === 0) restore(t);
      }).catch(() => {});
    }
  } catch {
    /* defekter oder fehlender Autosave: ignorieren */
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  const flush = () => {
    if (!pending) return;
    pending = false;
    clearTimeout(timer);
    void writeAutosave(serializeProject(useProject.getState().project));
  };
  useProject.subscribe((s, prev) => {
    if (s.project === prev.project) return;
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(flush, 1500);
  });
  // Beim Verlassen oder Verstecken des Tabs sofort sichern (die letzten 1,5 s gehen sonst verloren)
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
}
