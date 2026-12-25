/**
 * Übergabe aus Tun (und später anderen Werkzeugen): fertige Töne samt Text, ohne Datei auf der Platte.
 *
 * Ablage: IndexedDB «dbz-handoff» (v1), Speicher «h», Schlüssel «clip». Meldung: BroadcastChannel «dbz-handoff».
 *   Tun legt ab und fragt {t:'ask', id}. Jeder offene Tagl-Tab antwortet {t:'here', id, tab, seen}; Tun gibt ihn dem zuletzt
 *   benutzten Tab: {t:'give', id, tab}, dieser setzt ein und meldet {t:'done', id, …Receipt}. Meldet sich niemand, öffnet Tun
 *   /lab/tagl?hand=clip; auch dann kommt am Ende {t:'done'}, mit der `id` aus dem Eintrag.
 * So landet der O-Ton im offenen Projekt, und es sind nie zwei Tabs mit demselben Autosave am Werk.
 *
 * Jeder O-Ton hat eine feste Kennung. Liegt er schon im Projekt, bekommt sein Clip den neuen Inhalt; die Regeln stehen in model/handoff.ts.
 */
import { dropOldFiles, keepFile } from '../engine/fileHandles';
import { ensurePeaks, importFile } from '../engine/mediaRegistry';
import { engine } from '../engine/playback';
import { cleanHandoff, handoffProblem, HANDOFF_ERRORS, placeHandoff, type HandoffError, type HandoffMark, type NotReplaced, type Part, type Placement } from '../model/handoff';
import { newId } from '../model/ids';
import { clipEnd } from '../model/ops';
import { cleanTranscript, putCaptions } from '../model/transcript';
import type { Asset, Clip, MediaClip } from '../model/types';
import { useProject } from './projectStore';
import { useTransport } from './transportStore';
import { useUI } from './uiStore';

const NAME = 'dbz-handoff';
const KEY = 'clip';
const DAY = 86_400_000;

/** Ein O-Ton. Zeiten in Sekunden ab seinem Beginn; Schnitte und Korrekturen sind schon eingerechnet */
export interface HandoffClip {
  /** bleibt gleich, wenn derselbe O-Ton nochmals kommt */
  id: string;
  name: string;
  audio: Blob | ArrayBuffer;
  dur: number;
  lufs?: number;
  text?: unknown;
  /** `id` fehlt bei älteren Fassungen von Tun; dann zählt die Reihenfolge */
  markers?: Partial<HandoffMark>[];
  /** aus welchen Stellen der Aufnahmen er besteht */
  parts?: Part[];
}
export interface Handoff { v: 1; from: string; at: number; id?: string; clips: HandoffClip[] }

/** Was aus einer Übergabe wurde; geht als {t:'done'} an Tun */
export interface Receipt {
  /** eingesetzte O-Töne, davon ersetzt und neu */
  n: number;
  replaced: number;
  added: number;
  clips: Pick<Placement, 'id' | 'how' | 'why' | 'sequence' | 'short' | 'older'>[];
  /** etwas ging schief; `text` sagt es in einem Satz */
  error?: HandoffError;
  text?: string;
}

const project = () => useProject.getState().project;
const toast = (text: string, kind?: 'error') => useUI.getState().toast(text, kind);
/** `run` bekommt den Speicher und liefert über `ok` ein Ergebnis; gilt erst, wenn die Transaktion durch ist */
const store = <T>(mode: IDBTransactionMode, run: (s: IDBObjectStore, ok: (v: T) => void) => void): Promise<T | undefined> => new Promise((ok, no) => {
  const rq = indexedDB.open(NAME, 1);
  rq.onupgradeneeded = () => rq.result.createObjectStore('h');
  rq.onerror = () => no(rq.error);
  rq.onsuccess = () => {
    const db = rq.result, tx = db.transaction('h', mode);
    let out: T | undefined;
    run(tx.objectStore('h'), (v) => { out = v; });
    tx.oncomplete = () => { db.close(); ok(out); };
    tx.onerror = tx.onabort = () => { db.close(); no(tx.error); };
  };
});
const load = () => store<Handoff>('readonly', (s, ok) => { const r = s.get(KEY); r.onsuccess = () => ok(r.result); });
/** Eintrag löschen, aber nur diesen: Tun kann inzwischen schon den nächsten abgelegt haben */
const drop = (at: number) => store<void>('readwrite', (s) => { const r = s.get(KEY); r.onsuccess = () => { if (r.result && Object.is(r.result.at, at)) s.delete(KEY); }; }).catch(() => undefined);

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const names = (l: string[]) => l.map((n) => `«${n}»`).join(', ');
const WHY: Record<NotReplaced, string> = {
  deleted: 'der bisherige Clip ist gelöscht',
  many: 'er kommt mehrfach vor',
  locked: 'die Spur des bisherigen ist gesperrt',
};
/** Meldung in Tagl */
export function describe(placed: readonly (Placement & { name: string })[]): string {
  const [one] = placed, done = placed.filter((p) => p.how === 'replaced'), cues = placed.reduce((n, p) => n + p.captions.length, 0), own = placed.reduce((n, p) => n + p.own, 0);
  if (placed.length > 1) return `${placed.length} O-Töne aus Tun: ${[done.length && `${done.length} ersetzt`, done.length < placed.length && `${placed.length - done.length} eingesetzt`].filter(Boolean).join(', ')}`;
  if (one.how === 'new') return `«${one.name}» aus Tun ${one.why ? 'neu eingesetzt' : 'eingesetzt'}${cues ? `, mit ${count(cues, 'Untertitel', 'Untertiteln')}` : ''}${one.why ? `: ${WHY[one.why]}` : ''}`;
  return [
    `«${one.name}» ersetzt${one.sequence ? ` (Sequenz «${one.sequence}»)` : ''}`,
    one.short && 'Er endet am nächsten Clip',
    own && `${count(own, 'geänderter Untertitel ist', 'geänderte Untertitel sind')} geblieben`,
    one.older && `Eine frühere Fassung liegt noch in ${names(one.older)}`,
  ].filter(Boolean).join('. ');
}

/** Ton lesen und als Medium anmelden; null = nicht lesbar */
async function take(c: HandoffClip, at: number): Promise<Asset | null> {
  try {
    const file = new File([c.audio], `${String(c.name).replace(/[\\/:*?"<>|]/g, '-').trim() || 'O-Ton'}.wav`, { type: 'audio/wav', lastModified: at });
    const a = await importFile(file);
    if (!a) return null;
    const text = cleanTranscript(c.text), from = cleanHandoff({ id: c.id, at, parts: c.parts, marks: c.markers });
    if (text) a.transcript = text;
    if (from) a.handoff = from;
    a.kept = true;
    await keepFile(a.id, file);
    return a;
  } catch {
    return null;
  }
}

async function fetchAndPlace(): Promise<Receipt & { ask?: string }> {
  const none = { n: 0, replaced: 0, added: 0, clips: [] };
  const rec = await load(), problem = handoffProblem(rec, Date.now());
  if (!rec || problem) {
    if (rec && problem !== 'newer') await drop(rec.at);
    toast(HANDOFF_ERRORS[problem!], 'error');
    return { ...none, error: problem!, text: HANDOFF_ERRORS[problem!], ask: rec?.id };
  }
  const got: { a: Asset; name: string }[] = [], bad: string[] = [];
  for (const c of rec.clips.filter(Boolean)) {
    const a = await take(c, rec.at), name = String(c.name || 'O-Ton');
    if (a) got.push({ a, name });
    else bad.push(name);
  }
  const placed: (Placement & { name: string })[] = [];
  if (got.length) {
    useProject.getState().commit(got.length > 1 ? `${got.length} O-Töne aus Tun` : 'O-Ton aus Tun', (d) => {
      let at = useTransport.getState().frame;
      for (const { a, name } of got) {
        const p = placeHandoff(d, a, at);
        placed.push({ ...p, name });
        if (p.how === 'new') at = clipEnd(d.clips[p.clip]);   // der nächste schliesst an
      }
    });
    for (const { a } of got) void ensurePeaks(a.id);
    const { clips } = project(), added = placed.filter((p) => p.how === 'new');
    const here = placed.flatMap((p) => [p.clip, ...p.captions]).filter((id) => clips[id]);
    if (here.length) useUI.getState().select(here);
    if (added.length) engine.seek(clipEnd(clips[added[added.length - 1].clip]));
    toast(describe(placed));
  }
  const text = bad.length ? `${names(bad)}: ${HANDOFF_ERRORS.sound}` : undefined;
  if (text) toast(text, 'error');
  await drop(rec.at);
  const replaced = placed.filter((p) => p.how === 'replaced').length;
  return {
    n: placed.length, replaced, added: placed.length - replaced,
    clips: placed.map(({ id, how, why, sequence, short, older }) => ({ id, how, ...(why ? { why } : {}), ...(sequence ? { sequence } : {}), ...(short ? { short } : {}), ...(older ? { older } : {}) })),
    ...(text ? { error: 'sound' as const, text } : {}), ask: rec.id,
  };
}

let queue: Promise<unknown> = Promise.resolve();
/** Abholen und einsetzen, in einem Undo-Schritt. Eine Übergabe nach der andern; wirft nie. Der Eintrag geht erst, wenn alles eingesetzt ist */
export function receive(): Promise<Receipt & { ask?: string }> {
  const run = queue.then(fetchAndPlace).catch((): Receipt => {
    toast(HANDOFF_ERRORS.failed, 'error');
    return { n: 0, replaced: 0, added: 0, clips: [], error: 'failed', text: HANDOFF_ERRORS.failed };
  });
  queue = run;
  return run;
}

/** Hat dieser Clip einen Text, aus dem sich Untertitel bilden lassen? */
export const hasTranscript = (c: Clip | undefined): c is MediaClip => c?.kind === 'audio' && !!project().assets[c.assetId]?.transcript;

/** Untertitel der gewählten O-Töne aus ihrem Text neu bilden, zum Beispiel nach dem Trimmen */
export function captionsFromText(ids: readonly string[]) {
  const list = ids.filter((id) => hasTranscript(project().clips[id]));
  if (!list.length) return;
  const made: string[] = [];
  useProject.getState().commit('Untertitel aus dem O-Ton-Text', (d) => {
    for (const id of list) made.push(...putCaptions(d, d.clips[id] as MediaClip));
  });
  useUI.getState().select([...list, ...made]);
  useUI.getState().toast(made.length ? `${made.length} Untertitel aus dem Text gebildet` : 'In diesem Ausschnitt gibt es keinen Text');
}

/** `ready`: Erst wenn das letzte Projekt wieder da ist, lässt sich darin etwas ersetzen */
export function initHandoff(ready: Promise<unknown> = Promise.resolve()) {
  if (typeof indexedDB === 'undefined') return;
  queue = ready.catch(() => undefined);
  setTimeout(() => {
    // Ton aus Übergaben, den das offene Projekt nicht mehr braucht, nach zwei Monaten wegräumen (gespeicherte Projektdateien können ihn bis dahin noch verlangen)
    void dropOldFiles(new Set(Object.keys(project().assets)), 60 * DAY);
    // Eine Übergabe, die niemand abgeholt hat
    void load().then((rec) => (rec && handoffProblem(rec, Date.now()) === 'expired' ? drop(rec.at) : undefined)).catch(() => undefined);
  }, 15_000);
  const ch = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(NAME);
  const done = (id: string | undefined, { ask: _, ...r }: Receipt & { ask?: string }) => void (id && ch?.postMessage({ t: 'done', id, ...r, name: project().name }));
  const q = new URLSearchParams(location.search);
  if (q.get('hand') === 'clip') {
    history.replaceState(null, '', location.pathname);
    void receive().then((r) => done(r.ask, r));
  }
  if (!ch) return;
  const tab = newId('tab');
  let seen = document.hasFocus() ? Date.now() : 0;
  for (const e of ['focus', 'blur']) window.addEventListener(e, () => { seen = Date.now(); });
  ch.onmessage = async ({ data: m }) => {
    if (m?.t === 'ask') ch.postMessage({ t: 'here', id: m.id, tab, seen });
    else if (m?.t === 'give' && m.tab === tab) done(m.id, await receive());
  };
}
