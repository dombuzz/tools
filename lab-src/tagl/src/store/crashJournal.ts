/**
 * Crash-Journal: hält neben dem Autosave jeden Schritt in IndexedDB fest, damit nach einem Absturz auch die letzten Sekunden da sind.
 *
 * Der Autosave (persistence.ts) schreibt das ganze Projekt, sobald 1,5 s lang nichts geschah; wer ohne Pause arbeitet, hat dort einen
 * alten Stand. Das Journal schreibt spätestens jede Sekunde, was sich seit dem letzten Eintrag geändert hat (model/patch.ts), und
 * dazwischen ab und zu das ganze Projekt:
 *
 *     Lauf:  [voll] [Δ] [Δ] [Δ] … [voll] [Δ] [Δ] …        ein Lauf = eine offene Seite
 *            └── Abschnitt ───┘   └── Abschnitt ─
 *
 * - Ringpuffer: Wird es zu viel oder zu alt, fällt vorne ein ganzer Abschnitt weg; der Rest beginnt wieder mit einem vollständigen Eintrag.
 * - Absturz: Wer die Seite normal verlässt, hinterlässt in localStorage eine Marke von wenigen Zeichen. Ein Lauf ohne Marke, dessen Seite
 *   nicht mehr lebt, ist abgestürzt. Gefragt wird nur, wenn sein Journal mehr enthält als die Sicherung.
 * - Fehler bleiben still: Ist der Speicher voll, gibt das Journal frühere Abschnitte frei und versucht es genau einmal neu; nach drei
 *   Fehlschlägen hintereinander gibt es für diesen Lauf auf. Der Autosave arbeitet unabhängig davon weiter.
 */
import { create } from 'zustand';
import { newId } from '../model/ids';
import { applyPatch, diff, type Patch } from '../model/patch';
import { parseProject, serializeProject } from '../model/serialize';
import { activeSequence, isBlank, stow, unstow, type Stowed } from '../model/tabs';
import type { Project } from '../model/types';
import { openJournalDb, type JournalDb } from './journalDb';
import type { Autosave, Persistence } from './persistence';
import { useProject } from './projectStore';

/** Ringpuffer: höchstens so viele Einträge und Zeichen je Lauf */
export const LIMIT = { entries: 200, chars: 16_000_000 };
/** So lange (ms) lässt sich ein Eintrag wiederherstellen */
export const TTL_MS = 7 * 86_400_000;
/** Nach so vielen Einträgen kommt wieder ein vollständiger, ebenso statt einer Änderung mit mehr Zeichen */
export const FULL_EVERY = 40;
const MAX_DELTA = 200_000;
/** Fehlschläge hintereinander, nach denen das Journal aufgibt */
export const MAX_FAILS = 3;
/** Änderungen so lange (ms) sammeln, während eines Zugs höchstens `BUSY_MS` */
const SETTLE_MS = 250;
const BUSY_MS = 1000;

export interface Entry {
  run: string;
  /** laufende Nummer im Lauf; eine Lücke heisst, dass etwas fehlt */
  k: number;
  /** Zeitpunkt (ms) */
  at: number;
  /** Kennungen des Projekts und der offenen Sequenz */
  project: string;
  sequence: string;
  /** Was geschah, z. B. «Clip einfügen · +2 Clips» */
  ops: string;
  full: boolean;
  /** JSON: das ganze Projekt (`stow`) oder die Änderungen seit dem vorigen Eintrag */
  data: string;
  /** Prüfsumme von `data` */
  sum: number;
}

/** FNV-1a: genügt, um abgeschnittene oder verfälschte Einträge zu erkennen */
export function checksum(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/* --------------------------------------------------------------- Schreiben */

/** Was der Schreiber über seine Einträge in der Datenbank weiss */
type Kept = Pick<Entry, 'k' | 'full' | 'at'> & { chars: number };

/** Wie viele Einträge vorne wegfallen: ganze Abschnitte, solange es zu viele, zu grosse oder zu alte sind. Der letzte Abschnitt bleibt immer. */
export function overflow(list: readonly Kept[], now: number, limit = LIMIT): number {
  let from = 0;
  let chars = list.reduce((sum, e) => sum + e.chars, 0);
  for (;;) {
    const next = list.findIndex((e, i) => i > from && e.full);
    const fits = list.length - from <= limit.entries && chars <= limit.chars;
    if (next < 0 || (fits && now - list[next - 1].at <= TTL_MS)) return from;
    for (; from < next; from++) chars -= list[from].chars;
  }
}

/** Kurze Zusammenfassung: was getan wurde und wie viele Clips es betraf */
export function summarize(labels: readonly string[], patch: Patch): string {
  const ids = { '+': new Set<unknown>(), '−': new Set<unknown>(), '': new Set<unknown>() };
  for (const [path, ...value] of patch) if (path[3] === 'clips' && path.length > 4) ids[path.length > 5 ? '' : value.length ? '+' : '−'].add(path[4]);
  if (ids['+'].size || ids['−'].size) ids[''].clear();
  const clips = Object.entries(ids).filter(([, s]) => s.size).map(([sign, s]) => `${sign}${s.size} ${s.size === 1 ? 'Clip' : 'Clips'}`);
  const names = [...new Set(labels)];
  const more = names.length - 3;
  return [`${names.slice(-3).join(', ')}${more > 0 ? ` und ${more} mehr` : ''}`, ...clips].join(' · ');
}

export class Journal {
  /** Stand, auf dem der nächste Eintrag aufbaut */
  private last: Stowed;
  private next: { project: Project; labels: string[] } | null = null;
  private kept: Kept[] = [];
  private k = 0;
  /** Einträge seit dem letzten vollständigen; der erste ist es immer */
  private since = FULL_EVERY;
  private fails = 0;
  private wroteAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private wanted = false;
  private working: Promise<void> | null = null;

  constructor(private db: Promise<JournalDb>, readonly run: string, start: Project, private now: () => number = Date.now) {
    this.last = stow(start);
  }

  /** Aufgegeben? */
  get off(): boolean {
    return this.fails >= MAX_FAILS;
  }
  /** Steht etwas in der Datenbank? */
  get used(): boolean {
    return this.k > 0;
  }

  /** Neuen Stand vormerken; geschrieben wird gleich danach */
  record(project: Project, label: string): void {
    if (this.off) return;
    const labels = this.next?.labels ?? [];
    this.next = { project, labels: labels[labels.length - 1] === label ? labels : [...labels, label].slice(-20) };
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), Math.max(0, Math.min(SETTLE_MS, this.wroteAt + BUSY_MS - this.now())));
  }
  /** Vorgemerktes jetzt schreiben; scheitert nie nach aussen */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.wanted = true;
    return (this.working ??= this.work());
  }
  private async work(): Promise<void> {
    while (this.wanted) {
      this.wanted = false;
      await this.write();
    }
    this.working = null;
  }

  private async write(): Promise<void> {
    const { next, last } = this;
    if (!next || this.off) return;
    this.next = null;
    const at = (this.wroteAt = this.now());
    try {
      const now = stow(next.project);
      const patch = diff(last, now);
      if (!patch.length && this.used) return; // der erste Eintrag hält den Stand auch ohne Änderung fest
      const delta = this.since < FULL_EVERY && now.id === last.id ? JSON.stringify(patch) : '';
      const full = !delta || delta.length > MAX_DELTA;
      const data = full ? JSON.stringify(now) : delta;
      const db = await this.db;
      await this.put(db, { run: this.run, k: this.k, at, project: now.id ?? '', sequence: activeSequence(now).id, ops: summarize(next.labels, patch), full, data, sum: checksum(data) });
      this.kept.push({ k: this.k++, full, at, chars: data.length });
      this.since = full ? 1 : this.since + 1;
      this.last = now;
      await this.free(db, overflow(this.kept, at));
      this.fails = 0;
    } catch {
      this.fails++;
      this.since = FULL_EVERY; // was hier fehlt, holt der nächste Eintrag mit dem ganzen Projekt nach
    }
  }
  /** Ablegen. Ist der Speicher voll, gehen alle Abschnitte ausser dem letzten; danach genau ein zweiter Versuch. */
  private async put(db: JournalDb, e: Entry): Promise<void> {
    try {
      await db.put(e);
    } catch (err) {
      const older = this.kept.findLastIndex((x) => x.full);
      if (older <= 0) throw err;
      await this.free(db, older);
      await db.put(e);
    }
  }
  /** Die ersten `n` Einträge löschen */
  private async free(db: JournalDb, n: number): Promise<void> {
    if (!n) return;
    await db.drop(this.run, this.kept[n - 1].k + 1);
    this.kept = this.kept.slice(n);
  }
}

/* ------------------------------------------------------------------- Lesen */

/** Ein Stand, der sich wiederherstellen lässt */
export interface Step extends Pick<Entry, 'at' | 'project' | 'sequence' | 'ops'> {
  /** Projekt nach diesem Schritt; wirft, wenn der Inhalt trotz stimmender Prüfsumme unbrauchbar ist */
  load: () => Project;
}

const usable = (x: unknown): x is Entry => {
  const e = x as Entry | null;
  return !!e && Number.isInteger(e.k) && Number.isFinite(e.at) && typeof e.data === 'string' && e.sum === checksum(e.data);
};
const replay = ([first, ...rest]: readonly Entry[]): Project => {
  const s = rest.reduce((base, e) => applyPatch(base, JSON.parse(e.data) as Patch), JSON.parse(first.data) as Stowed);
  return parseProject(serializeProject(unstow(s)));
};
/**
 * Einträge eines Laufs zu Ständen ordnen, der neueste zuerst; nur die des zuletzt geöffneten Projekts. Beschädigte zählen nicht: Fehlt in
 * einem Abschnitt etwas, endet er dort, und weiter geht es beim nächsten vollständigen Eintrag.
 */
export function recover(raw: readonly unknown[], now: number): Step[] {
  const steps: Step[] = [];
  /** Abschnitt bis hierher, lückenlos ab einem vollständigen Eintrag */
  let part: Entry[] = [];
  for (const e of raw.filter(usable).sort((a, b) => a.k - b.k)) {
    if (e.full) part = [e];
    else if (part[part.length - 1]?.k === e.k - 1) part = [...part, e];
    else part = [];
    const all = part;
    if (all.length && now - e.at <= TTL_MS) steps.unshift({ at: e.at, project: e.project, sequence: e.sequence, ops: String(e.ops), load: () => replay(all) });
  }
  return steps.filter((s) => s.project === steps[0].project);
}

/** Dieselbe Arbeit? Welche Tabs offen sind, zählt nicht */
function sameWork(a: Project, b: Project): boolean {
  const work = (p: Project) => {
    const { sequences, ...rest } = stow(p);
    return { ...rest, id: '', activeSequenceId: '', sequences: sequences!.map((s) => ({ ...s, closed: undefined })) };
  };
  return !diff(work(a), work(b)).length;
}
/** Enthält der Stand etwas, das die Sicherung nicht hat? Die Sicherung kann auch aus einem anderen Tab stammen, mit einem anderen Projekt. */
export function worthOffering(saved: Autosave | null, project: Project, at: number): boolean {
  if (isBlank(project)) return false;
  if (!saved) return true;
  return !sameWork(saved.project, project) && (at > saved.at || project.id !== saved.project.id);
}

/** Ein abgestürzter Lauf, dessen Journal mehr enthält als die Sicherung */
export interface Offer {
  run: string;
  /** Stände, die die Sicherung nicht hat, der neueste zuerst; mindestens einer */
  steps: Step[];
  /** Projekt nach dem neuesten Schritt */
  project: Project;
  saved: Autosave | null;
}
/** Abgestürzte Läufe durchsehen: Was lohnt sich anzubieten (der neueste zuerst), was braucht niemand mehr? */
export function sift(runs: readonly { run: string; entries: readonly unknown[] }[], saved: Autosave | null, now: number): { offers: Offer[]; useless: string[] } {
  const offers: Offer[] = [];
  const useless: string[] = [];
  for (const { run, entries } of runs) {
    const steps = recover(entries, now);
    let project: Project | null = null;
    while (steps.length && !project) {
      try {
        project = steps[0].load();
      } catch {
        steps.shift(); // unbrauchbar: den davor nehmen
      }
    }
    if (!project || !worthOffering(saved, project, steps[0].at)) useless.push(run);
    else offers.push({ run, project, saved, steps: saved?.project.id === project.id ? steps.filter((s) => s.at > saved!.at) : steps });
  }
  return { offers: offers.sort((a, b) => b.steps[0].at - a.steps[0].at), useless };
}

/* ------------------------------------------------------- Läufe im Browser */

/** Web Lock einer lebenden Seite und Marke einer normal verlassenen */
const ALIVE = 'tagl-lauf:';
const LEFT = 'tagl-beendet:';
function quiet<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}

/** Offene Fragen, die wichtigste zuerst */
export const useRecovery = create<{ offers: Offer[] }>()(() => ({ offers: [] }));
let db: Promise<JournalDb>;
/** Übernommene Läufe: Sie bleiben, bis dieser hier normal endet. Stürzt der übernommene Stand gleich wieder ab, ist ein früherer noch da. */
const taken: string[] = [];

/** Fertig, sobald keine Frage mehr offen ist */
const answered = () => new Promise<void>((ok) => {
  const look = () => !useRecovery.getState().offers.length;
  if (look()) return ok();
  const off = useRecovery.subscribe(() => { if (look()) { off(); ok(); } });
});
/**
 * Journal starten und nachsehen, ob nach einem Absturz etwas zu retten ist. Das Ergebnis kommt, sobald feststeht, mit welchem Projekt es
 * weitergeht: nichts zu retten oder die Frage beantwortet.
 */
export function initCrashJournal({ restored, saveNow }: Persistence): Promise<void> {
  const run = newId('run');
  db = openJournalDb();
  const journal = new Journal(db, run, useProject.getState().project);
  void quiet(() => navigator.locks.request(ALIVE + run, () => new Promise(() => {})))?.catch(() => {});
  useProject.subscribe((s, prev) => {
    if (s.project !== prev.project) journal.record(s.project, s.did);
  });

  const flush = () => void journal.flush();
  window.addEventListener('beforeunload', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  // Als normal beendet gilt ein Lauf nur, wenn der Autosave sicher alles hat; sonst vergleicht der nächste Start
  window.addEventListener('pagehide', () => {
    if (saveNow()) for (const r of [...(journal.used ? [run] : []), ...taken]) quiet(() => localStorage.setItem(LEFT + r, '1'));
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) quiet(() => localStorage.removeItem(LEFT + run)); });

  return findOffers(journal, restored).then((offers) => useRecovery.setState({ offers })).catch(() => {}).then(answered);
}

async function findOffers(journal: Journal, restored: Persistence['restored']): Promise<Offer[]> {
  const { runs, entries, drop } = await db;
  const left = quiet(() => Object.keys(localStorage).filter((k) => k.startsWith(LEFT))) ?? [];
  const alive = new Set((await navigator.locks?.query())?.held?.map((l) => l.name));
  const useless: string[] = [];
  const crashed: { run: string; entries: unknown[] }[] = [];
  for (const run of await runs()) {
    if (run === journal.run || alive.has(ALIVE + run)) continue;
    if (left.includes(LEFT + run)) useless.push(run);
    else crashed.push({ run, entries: await entries(run) });
  }
  const saved = await restored;
  const found = sift(crashed, saved, Date.now());
  // Chrome bringt localStorage oft erst nach einer Minute auf die Platte. Bevor ein altes Journal geht, steht der jetzige Stand im neuen.
  if (saved && useless.length + crashed.length) {
    journal.record(useProject.getState().project, 'Tagl geöffnet');
    await journal.flush();
  }
  await Promise.all([...useless, ...found.useless].map((run) => drop(run).catch(() => {})));
  for (const key of left) quiet(() => localStorage.removeItem(key));
  return found.offers;
}

/** Stand aus dem Journal übernehmen, als Undo-Schritt: Strg+Z führt zurück zur Sicherung. false = er lässt sich nicht laden */
export function acceptRecovery(offer: Offer, step: Step): boolean {
  const p = quiet(step.load);
  if (!p) return false;
  useProject.getState().commit('Stand aus dem Journal', (d) => {
    for (const k of Object.keys(d) as (keyof Project)[]) delete (d as Partial<Project>)[k];
    Object.assign(d, p);
  });
  taken.push(offer.run);
  useRecovery.setState({ offers: [] });
  return true;
}
/** Journal dieses Laufs löschen; gab es noch einen, kommt der an die Reihe */
export function dismissRecovery(offer: Offer): void {
  useRecovery.setState((s) => ({ offers: s.offers.filter((o) => o !== offer) }));
  void db.then((d) => d.drop(offer.run)).catch(() => {});
}
