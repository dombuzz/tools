/**
 * File System Access API: Datei-Handles für automatisches Relink.
 *
 * Beim Import über den Dateidialog (`showOpenFilePicker`) oder per Drag & Drop (`getAsFileSystemHandle`) wird das
 * `FileSystemFileHandle` in IndexedDB abgelegt, verknüpft mit der Asset-ID – NICHT in der `.nle.json`.
 * Beim Laden eines Projekts liest `restoreFromHandles` die Handles der fehlenden Assets, fragt bei Bedarf die
 * Berechtigung ab und liefert die Dateien; die Zuordnung zum Asset prüft anschliessend `relinkAssets` (Name + Grösse).
 * Browser ohne die API (Firefox, Safari) und alles, was hier scheitert, fällt auf den Relink-Dialog zurück.
 *
 * Die Kernlogik arbeitet gegen das schmale Interface `HandleStore` und ist ohne Browser testbar.
 */
import type { Asset } from '../model/types';

/* ----------------------------------------------------------- minimale Typen */

type PermissionState = 'granted' | 'denied' | 'prompt';
export interface FileHandleLike {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<File>;
  queryPermission?(desc: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(desc: { mode: 'read' }): Promise<PermissionState>;
}

export interface HandleStore {
  get(assetId: string): Promise<FileHandleLike | undefined>;
  put(assetId: string, handle: FileHandleLike): Promise<void>;
  delete(assetId: string): Promise<void>;
}

/* ------------------------------------------------------------- IndexedDB */

const DB_NAME = 'nle-web';
const STORE = 'fileHandles';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/** Handles in IndexedDB (strukturiert klonbar). Alle Fehler (Privatmodus, Quota …) schlagen still fehl. */
export const idbHandleStore: HandleStore = {
  async get(id) {
    try {
      const x = await tx<FileHandleLike | File | undefined>('readonly', (s) => s.get(id));
      return x instanceof File ? { kind: 'file', name: x.name, getFile: async () => x } : x ?? undefined;
    } catch {
      return undefined;
    }
  },
  async put(id, handle) {
    try {
      await tx('readwrite', (s) => s.put(handle, id));
    } catch {
      /* optional */
    }
  },
  async delete(id) {
    try {
      await tx('readwrite', (s) => s.delete(id));
    } catch {
      /* optional */
    }
  },
};

/** Ton aus einer Übergabe hat keine Datei auf der Platte: den Inhalt selbst ablegen, `get` liefert ihn wie ein Handle. */
export const keepFile = (assetId: string, file: File): Promise<void> => idbHandleStore.put(assetId, file as unknown as FileHandleLike);

/** Abgelegte Inhalte (keine Handles) löschen, die älter sind und in `keep` nicht vorkommen. */
export async function dropOldFiles(keep: ReadonlySet<string>, maxAge: number): Promise<void> {
  try {
    const db = await openDb();
    const rq = db.transaction(STORE, 'readwrite').objectStore(STORE).openCursor();
    rq.onsuccess = () => {
      const c = rq.result;
      if (!c) return db.close();
      if (c.value instanceof File && !keep.has(String(c.key)) && Date.now() - c.value.lastModified > maxAge) c.delete();
      c.continue();
    };
    rq.onerror = () => db.close();
  } catch {
    /* optional */
  }
}

/* ---------------------------------------------------------- Feature-Erkennung */

type PickerWindow = Window & {
  showOpenFilePicker?: (opts?: unknown) => Promise<FileHandleLike[]>;
};

export const supportsFileSystemAccess = (): boolean =>
  typeof window !== 'undefined' && typeof (window as PickerWindow).showOpenFilePicker === 'function' && typeof indexedDB !== 'undefined';

export interface PickedFile {
  file: File;
  handle?: FileHandleLike;
}

/** Dateidialog mit Handles. null = abgebrochen. Wirft nur bei echten Fehlern (nicht bei Abbruch). */
export async function pickMediaFiles(): Promise<PickedFile[] | null> {
  try {
    const handles = await (window as PickerWindow).showOpenFilePicker!({
      multiple: true,
      types: [
        { description: 'Medien', accept: { 'video/*': [], 'audio/*': [], 'image/*': [] } },
      ],
      excludeAcceptAllOption: false,
    });
    return await Promise.all(handles.map(async (h) => ({ file: await h.getFile(), handle: h })));
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null;
    throw e;
  }
}

/**
 * Dateien aus einem Drop samt Handles. MUSS synchron im Drop-Handler aufgerufen werden (die Einträge der
 * DataTransfer-Liste sind nach dem ersten await ungültig).
 */
export function filesFromDrop(dt: DataTransfer): Promise<PickedFile[]> {
  const jobs: Promise<PickedFile | null>[] = [];
  for (const item of [...dt.items]) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    const getHandle = (item as DataTransferItem & { getAsFileSystemHandle?: () => Promise<{ kind: string } | null> }).getAsFileSystemHandle;
    const h = getHandle ? getHandle.call(item).catch(() => null) : Promise.resolve(null);
    jobs.push(
      h.then((handle) => (file ? { file, handle: handle && handle.kind === 'file' ? (handle as FileHandleLike) : undefined } : null)),
    );
  }
  // Ohne items (alte Browser): Dateiliste
  if (!jobs.length) return Promise.resolve([...dt.files].map((file) => ({ file })));
  return Promise.all(jobs).then((r) => r.filter((x): x is PickedFile => !!x));
}

/* ---------------------------------------------------------------- Restore */

export interface RestoreResult {
  /** Dateien, die ohne weitere Nachfrage gelesen werden konnten */
  files: File[];
  /** Assets, deren Handle die Berechtigung noch braucht (Klick nötig) */
  needPermission: string[];
  /** Kein Handle, Datei verschoben/gelöscht oder Name/Grösse weicht ab */
  unresolved: string[];
}

export interface RestoreOptions {
  /** true: bei 'prompt' `requestPermission` aufrufen (nur in/kurz nach einer Nutzeraktion sinnvoll) */
  requestPermission?: boolean;
}

/** Liest für fehlende Assets die gespeicherten Handles. Wirft nie. */
export async function restoreFromHandles(assets: Asset[], store: HandleStore, opts: RestoreOptions = {}): Promise<RestoreResult> {
  const res: RestoreResult = { files: [], needPermission: [], unresolved: [] };
  for (const a of assets) {
    try {
      const h = await store.get(a.id);
      if (!h) {
        res.unresolved.push(a.id);
        continue;
      }
      let perm: PermissionState = (await h.queryPermission?.({ mode: 'read' })) ?? 'granted';
      if (perm === 'prompt' && opts.requestPermission) perm = (await h.requestPermission?.({ mode: 'read' }).catch(() => 'prompt' as const)) ?? 'prompt';
      if (perm === 'denied') {
        res.unresolved.push(a.id);
        continue;
      }
      if (perm !== 'granted') {
        res.needPermission.push(a.id);
        continue;
      }
      const file = await h.getFile();
      if (file.name !== a.name || file.size !== a.size) res.unresolved.push(a.id); // geändert/ersetzt
      else res.files.push(file);
    } catch {
      res.unresolved.push(a.id); // Datei verschoben, gelöscht oder nicht lesbar
    }
  }
  return res;
}
