/**
 * Übergabe aus Tun (und später anderen Werkzeugen): fertige Töne samt Text, ohne Datei auf der Platte.
 *
 * Ablage: IndexedDB «dbz-handoff» (v1), Speicher «h», Schlüssel «clip». Meldung: BroadcastChannel «dbz-handoff».
 *   Tun legt ab und fragt {t:'ask', id}. Jeder offene Tagl-Tab antwortet {t:'here', id, tab, seen}; Tun gibt ihn dem zuletzt
 *   benutzten Tab: {t:'give', id, tab}, dieser setzt ein und meldet {t:'done', id, n, name}. Meldet sich niemand, öffnet Tun /lab/tagl?hand=clip.
 * So landet der O-Ton im offenen Projekt, und es sind nie zwei Tabs mit demselben Autosave am Werk.
 */
import { dropOldFiles, keepFile } from '../engine/fileHandles';
import { ensurePeaks, importFile } from '../engine/mediaRegistry';
import { engine } from '../engine/playback';
import { newId } from '../model/ids';
import * as ops from '../model/ops';
import { cleanTranscript, freeTrack, putCaptions } from '../model/transcript';
import type { Asset, Clip, MediaClip } from '../model/types';
import { useProject } from './projectStore';
import { useTransport } from './transportStore';
import { useUI } from './uiStore';

const NAME = 'dbz-handoff';
const KEY = 'clip';
const DAY = 86_400_000;

/** Zeiten in Sekunden ab Beginn des O-Tons; Schnitte und Korrekturen sind schon eingerechnet */
export interface HandoffClip { id: string; name: string; audio: Blob | ArrayBuffer; dur: number; lufs?: number; text?: unknown; markers?: { t: number; name: string }[] }
export interface Handoff { v: 1; from: string; at: number; clips: HandoffClip[] }

const project = () => useProject.getState().project;
const store = <T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => new Promise((ok, no) => {
  const rq = indexedDB.open(NAME, 1);
  rq.onupgradeneeded = () => rq.result.createObjectStore('h');
  rq.onerror = () => no(rq.error);
  rq.onsuccess = () => {
    const db = rq.result, tx = db.transaction('h', mode), r = run(tx.objectStore('h'));
    tx.oncomplete = () => { db.close(); ok(r.result); };
    tx.onerror = tx.onabort = () => { db.close(); no(tx.error); };
  };
});

/** Abholen und am Playhead einsetzen; ein Undo-Schritt. Der Eintrag wird erst gelöscht, wenn alles eingesetzt ist. */
export async function receive(): Promise<number> {
  const toast = useUI.getState().toast;
  const rec = await store('readonly', (s) => s.get(KEY) as IDBRequest<Handoff | undefined>);
  if (!rec || rec.v !== 1 || !Array.isArray(rec.clips) || Date.now() - rec.at > DAY / 2) {
    toast('In der Übergabe liegt nichts mehr. Bitte in Tun nochmals übergeben.', 'error');
    return 0;
  }
  const got: { a: Asset; c: HandoffClip }[] = [];
  for (const c of rec.clips) {
    const file = new File([c.audio], `${String(c.name).replace(/[\\/:*?"<>|]/g, '-').trim() || 'O-Ton'}.wav`, { type: 'audio/wav', lastModified: rec.at });
    const a = await importFile(file);
    if (!a) continue;
    a.transcript = cleanTranscript(c.text);
    a.kept = true;
    await keepFile(a.id, file);
    got.push({ a, c });
  }
  if (!got.length) return 0;
  const picked: string[] = [];
  let cues = 0, end = 0;
  useProject.getState().commit(got.length > 1 ? `${got.length} O-Töne aus Tun` : 'O-Ton aus Tun', (d) => {
    let at = useTransport.getState().frame;
    for (const { a, c } of got) {
      d.assets[a.id] = a;
      const clip = ops.createMediaClip(a, 'audio', '', d.fps);
      clip.trackId = freeTrack(d, 'audio', at, clip.duration);
      clip.role = 'dialogue';   // damit «Angleichen» und das Ducking ihn kennen, auch auf einer Spur ohne Rolle
      ops.insertClip(d, clip, at);
      const ids = putCaptions(d, d.clips[clip.id] as MediaClip);
      cues += ids.length;
      picked.push(clip.id, ...ids);
      for (const m of c.markers ?? []) (d.markers ??= []).push({ id: newId('marker'), frame: clip.start + Math.round(m.t * d.fps), name: m.name });
      end = at = clip.start + clip.duration;
    }
  });
  for (const { a } of got) void ensurePeaks(a.id);
  useUI.getState().select(picked);
  engine.seek(end);   // der nächste O-Ton schliesst an
  await store('readwrite', (s) => s.delete(KEY) as unknown as IDBRequest<undefined>).catch(() => undefined);
  toast(`${got.length === 1 ? `«${got[0].c.name}»` : `${got.length} O-Töne`} aus Tun eingesetzt${cues ? `, mit ${cues} Untertitel${cues === 1 ? '' : 'n'}` : ''}`);
  return got.length;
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

export function initHandoff() {
  if (typeof indexedDB === 'undefined') return;
  // Ton aus Übergaben, den das offene Projekt nicht mehr braucht, nach zwei Monaten wegräumen (gespeicherte Projektdateien können ihn bis dahin noch verlangen)
  setTimeout(() => void dropOldFiles(new Set(Object.keys(project().assets)), 60 * DAY), 15_000);
  const q = new URLSearchParams(location.search);
  if (q.get('hand') === 'clip') {
    history.replaceState(null, '', location.pathname);
    void receive().catch(() => useUI.getState().toast('Die Übergabe aus Tun ist fehlgeschlagen. Bitte nochmals versuchen.', 'error'));
  }
  if (typeof BroadcastChannel === 'undefined') return;
  const tab = newId('tab'), ch = new BroadcastChannel(NAME);
  let seen = document.hasFocus() ? Date.now() : 0;
  for (const e of ['focus', 'blur']) window.addEventListener(e, () => { seen = Date.now(); });
  ch.onmessage = async ({ data: m }) => {
    if (m?.t === 'ask') ch.postMessage({ t: 'here', id: m.id, tab, seen });
    else if (m?.t === 'give' && m.tab === tab) ch.postMessage({ t: 'done', id: m.id, n: await receive().catch(() => 0), name: project().name });
  };
}
