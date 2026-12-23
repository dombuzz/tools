/** Ablage des Crash-Journals in einer eigenen IndexedDB. Schlüssel ist [Lauf, laufende Nummer]; jede Methode darf fehlschlagen. */
import type { Entry } from './crashJournal';

export interface JournalDb {
  put: (e: Entry) => Promise<unknown>;
  /** Kennungen aller Läufe */
  runs: () => Promise<string[]>;
  /** Einträge eines Laufs; was darin steht, prüft der Leser */
  entries: (run: string) => Promise<unknown[]>;
  /** Einträge eines Laufs mit k < `before` löschen, ohne Angabe alle */
  drop: (run: string, before?: number) => Promise<unknown>;
}

const STORE = 'entries';
/** Eine Liste sortiert IndexedDB hinter jede Zahl: [run, []] ist das Ende eines Laufs */
const span = (run: string, before: number | [] = []) => IDBKeyRange.bound([run], [run, before], false, true);

export async function openJournalDb(name = 'tagl-journal'): Promise<JournalDb> {
  const db = await new Promise<IDBDatabase>((ok, no) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: ['run', 'k'] });
    req.onsuccess = () => ok(req.result);
    req.onerror = () => no(req.error);
  });
  db.onversionchange = () => db.close();
  /** Eine Transaktion. Fertig ist sie erst, wenn der Browser sie abgeschlossen hat: Ein voller Speicher fällt oft erst dort auf. */
  const tx = <T>(mode: IDBTransactionMode, ask: (s: IDBObjectStore) => IDBRequest<T>) =>
    new Promise<T>((ok, no) => {
      const t = db.transaction(STORE, mode, { durability: 'strict' }); // bis auf die Platte, nicht nur bis zum Betriebssystem
      const req = ask(t.objectStore(STORE));
      t.oncomplete = () => ok(req.result);
      t.onabort = () => no(t.error ?? req.error);
    });
  return {
    put: (e) => tx('readwrite', (s) => s.put(e)),
    entries: (run) => tx('readonly', (s) => s.getAll(span(run))),
    drop: (run, before) => tx('readwrite', (s) => s.delete(span(run, before))),
    runs: async () => {
      const out: string[] = [];
      await tx('readonly', (s) => {
        const req = s.openKeyCursor();
        req.onsuccess = () => {
          if (!req.result) return;
          const [run] = req.result.key as [string];
          out.push(run);
          req.result.continue([run, []]); // gleich zum nächsten Lauf
        };
        return req;
      });
      return out;
    },
  };
}
