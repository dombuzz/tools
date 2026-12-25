/** Übergabe aus Tun im Store: Ablage in IndexedDB, Kanal, Rückmeldung, Undo und alle Arten zu scheitern */
import { afterEach, beforeEach, describe as group, expect, it, vi } from 'vitest';
import { createProject } from '../../model/defaults';
import type { Placement } from '../../model/handoff';
import { clipEnd, deleteClips } from '../../model/ops';
import { addSequence } from '../../model/tabs';
import type { Asset, MediaClip } from '../../model/types';
import { describe as say, initHandoff, receive, type HandoffClip, type Receipt } from '../handoff';
import { useProject } from '../projectStore';
import { useTransport } from '../transportStore';
import { useUI } from '../uiStore';

/** Länge der Töne: Statt eines WAV steht im Blob nur die Zahl der Sekunden. «kaputt» lässt sich nicht lesen */
const media = vi.hoisted(() => ({ files: new Map<string, File>(), slow: 0 }));
vi.mock('../../engine/mediaRegistry', async (real) => ({
  ...(await real<typeof import('../../engine/mediaRegistry')>()),
  ensurePeaks: async () => {},
  importFile: async (file: File): Promise<Asset> => {
    const text = await file.text();
    await new Promise((r) => setTimeout(r, media.slow));
    if (text === 'kaputt') throw new Error('Format wird vom Browser nicht unterstützt');
    const id = `asset${media.files.size + 1}`;
    media.files.set(id, file);
    return { id, name: file.name, kind: 'audio', size: file.size, lastModified: file.lastModified, duration: +text };
  },
}));
vi.mock('../../engine/fileHandles', async (real) => ({ ...(await real<typeof import('../../engine/fileHandles')>()), keepFile: async () => {}, dropOldFiles: async () => {} }));

/** IndexedDB mit einem Speicher; `broken` = lässt sich nicht öffnen */
class Disk {
  data = new Map<string, unknown>();
  broken = false;
  open() {
    const rq: Record<string, any> = {};
    const task = (r: Record<string, any>, value: unknown) => { r.result = value; queueMicrotask(() => r.onsuccess?.()); return r; };
    const objectStore = () => ({
      get: (k: string) => task({}, structuredClone(this.data.get(k))),
      put: (v: unknown, k: string) => { this.data.set(k, structuredClone(v)); return task({}, k); },
      delete: (k: string) => { this.data.delete(k); return task({}, undefined); },
    });
    const transaction = () => { const tx: Record<string, any> = { objectStore }; setTimeout(() => tx.oncomplete?.(), 0); return tx; };
    queueMicrotask(() => (this.broken ? rq.onerror() : ((rq.result = { transaction, close() {} }), rq.onsuccess())));
    return rq;
  }
}
/** BroadcastChannel: alle anderen mit gleichem Namen bekommen eine Kopie */
class Channel {
  static all = new Set<Channel>();
  onmessage: ((e: { data: any }) => void) | null = null;
  constructor(readonly name: string) { Channel.all.add(this); }
  postMessage(data: unknown) { for (const c of Channel.all) if (c !== this && c.name === this.name) { const copy = structuredClone(data); setTimeout(() => c.onmessage?.({ data: copy }), 0); } }
  close() { Channel.all.delete(this); }
}

const S = useProject.getState;
const P = () => S().project;
const sound = () => Object.values(P().clips).filter((c): c is MediaClip => c.kind === 'audio').sort((a, b) => a.start - b.start);
const toasts = () => useUI.getState().toasts.map((t) => t.text);
const HOUR = 3_600_000;
let disk: Disk;
let time = 0;
const words = (n: number) => ({ lang: 'rm', words: Array.from({ length: n }, (_, i) => ({ a: i + 0.1, b: i + 0.8, t: `pled${i}` })) });
const clip = (id: string, seconds: number | string, o: Partial<HandoffClip> = {}): HandoffClip => ({ id, name: `O-Ton ${id}`, audio: new Blob([String(seconds)]), dur: +seconds || 1, text: words(+seconds || 1), ...o });
/** Was Tun ablegt */
const store = (clips: unknown, o: Record<string, unknown> = {}) => void disk.data.set('clip', { v: 1, from: 'tun', at: Date.now() - 1000 + ++time, id: `ask${time}`, clips, ...o });
const hand = (clips: unknown, o?: Record<string, unknown>) => { store(clips, o); return receive(); };
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  disk = new Disk();
  media.files.clear();
  media.slow = 0;
  Channel.all.clear();
  vi.stubGlobal('indexedDB', disk);
  vi.stubGlobal('BroadcastChannel', Channel);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout: () => 0 }));
  vi.stubGlobal('document', { hasFocus: () => true });
  vi.stubGlobal('history', { replaceState: vi.fn() });
  vi.stubGlobal('location', { search: '', pathname: '/lab/tagl' });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  S().replace(createProject({ fps: 25 }));
  useUI.setState({ toasts: [], selection: [] });
  useTransport.getState().setFrame(50);
});
afterEach(() => vi.unstubAllGlobals());

group('Einsetzen und ersetzen', () => {
  it('beim ersten Mal neu, beim zweiten ersetzt: ein Undo-Schritt, gleiche Stelle, der Eintrag ist weg', async () => {
    expect(await hand([clip('a', 10)])).toEqual({ n: 1, replaced: 0, added: 1, clips: [{ id: 'a', how: 'new' }], ask: 'ask1' });
    expect(disk.data.size).toBe(0);
    expect(toasts()).toEqual(['«O-Ton a» aus Tun eingesetzt, mit 2 Untertiteln']);
    expect(useTransport.getState().frame).toBe(300);
    const [first] = sound(), before = P();
    useTransport.getState().setFrame(1000);
    expect(await hand([clip('a', 8)])).toMatchObject({ n: 1, replaced: 1, added: 0, clips: [{ id: 'a', how: 'replaced' }] });
    expect(sound()).toHaveLength(1);
    expect(sound()[0]).toMatchObject({ id: first.id, start: 50, duration: 200 });
    expect(P().assets[sound()[0].assetId]).toMatchObject({ duration: 8, kept: true, handoff: { id: 'a' } });
    expect(Object.keys(P().assets)).toHaveLength(1);
    expect(useTransport.getState().frame).toBe(1000);
    expect(useUI.getState().selection).toContain(first.id);
    expect(S().past).toHaveLength(2);
    const after = P();
    S().undo();
    expect(P()).toBe(before);
    S().redo();
    expect(P()).toEqual(after);
  });
  it('mehrere zusammen: jeder für sich ersetzt oder hintereinander neu, ein Undo-Schritt', async () => {
    await hand([clip('a', 4), clip('b', 4)]);
    expect(sound().map((c) => c.start)).toEqual([50, 150]);
    S().commit('weg', (d) => void deleteClips(d, [sound()[0].id]));
    const steps = S().past.length;
    const r = await hand([clip('a', 3), clip('b', 3), clip('c', 3)]);
    expect(r).toMatchObject({ n: 3, replaced: 1, added: 2, clips: [{ id: 'a', how: 'new', why: 'deleted' }, { id: 'b', how: 'replaced' }, { id: 'c', how: 'new' }] });
    expect(S().past).toHaveLength(steps + 1);
    expect(sound().map((c) => [c.start, c.duration])).toEqual([[150, 75], [250, 75], [325, 75]]);
    expect(toasts()[toasts().length - 1]).toBe('3 O-Töne aus Tun: 1 ersetzt, 2 eingesetzt');
    expect(useTransport.getState().frame).toBe(clipEnd(sound()[2]));
  });
  it('in einer anderen Sequenz ersetzt: Ansicht und Auswahl bleiben, der Name steht dabei', async () => {
    await hand([clip('a', 4)]);
    S().commit('Neu', (d) => void addSequence(d, 'Social'));
    useUI.setState({ selection: [] });
    expect(await hand([clip('a', 3)])).toMatchObject({ replaced: 1, clips: [{ how: 'replaced', sequence: 'Sequenz 1' }] });
    expect(sound()).toEqual([]);
    expect(toasts()[toasts().length - 1]).toBe('«O-Ton a» ersetzt (Sequenz «Sequenz 1»)');
  });
  it('sagt in einem Satz, was geschah', () => {
    const p = (o: Partial<Placement>) => [{ name: 'X', id: 'x', how: 'replaced' as const, clip: 'c', captions: [], own: 0, ...o }];
    expect(say(p({ short: true, own: 1, older: ['A', 'B'] }))).toBe('«X» ersetzt. Er endet am nächsten Clip. 1 geänderter Untertitel ist geblieben. Eine frühere Fassung liegt noch in «A», «B»');
    expect(say(p({ how: 'new', why: 'many', captions: ['1'] }))).toBe('«X» aus Tun neu eingesetzt, mit 1 Untertitel: er kommt mehrfach vor');
    expect(say(p({ how: 'new', why: 'locked' }))).toBe('«X» aus Tun neu eingesetzt: die Spur des bisherigen ist gesperrt');
  });
});

group('Wenn etwas nicht geht', () => {
  const failed = (r: Receipt, error: string, text: RegExp) => { expect(r).toMatchObject({ n: 0, replaced: 0, added: 0, clips: [], error }); expect(r.text).toMatch(text); expect(toasts()).toContain(r.text); };
  it('verfallen nach zwölf Stunden: nichts passiert, der Eintrag wird weggeräumt', async () => {
    const before = P();
    failed(await hand([clip('a', 4)], { at: Date.now() - 12 * HOUR - 1000 }), 'expired', /älter als 12 Stunden/);
    expect(disk.data.size).toBe(0);
    expect(P()).toBe(before);
    expect(await hand([clip('a', 4)], { at: Date.now() - 12 * HOUR + 60_000 })).toMatchObject({ n: 1 });
  });
  it('leer, unvollständig, neuere Fassung: je eine eigene Meldung; die neuere bleibt für die neu geladene Seite liegen', async () => {
    failed(await receive(), 'empty', /liegt nichts mehr/);
    failed(await hand('x'), 'broken', /unvollständig/);
    expect(disk.data.size).toBe(0);
    failed(await hand([clip('a', 4)], { v: 2 }), 'newer', /neu laden/);
    expect(disk.data.size).toBe(1);
  });
  it('ein unlesbarer Ton hält die anderen nicht auf; ist keiner lesbar, bleibt das Projekt, wie es ist', async () => {
    const r = await hand([clip('a', 'kaputt'), clip('b', 4)]);
    expect(r).toMatchObject({ n: 1, added: 1, clips: [{ id: 'b' }], error: 'sound', text: '«O-Ton a»: Der Ton lässt sich nicht lesen. Bitte in Tun nochmals übergeben.' });
    const before = P();
    failed(await hand([clip('b', 'kaputt')]), 'sound', /O-Ton b/);
    expect(P()).toBe(before);
    expect(disk.data.size).toBe(0);
  });
  it('scheitert der Speicher, kommt trotzdem eine Antwort, und die nächste Übergabe geht wieder', async () => {
    store([clip('a', 4)]);
    disk.broken = true;
    failed(await receive(), 'failed', /fehlgeschlagen/);
    disk.broken = false;
    expect(await receive()).toMatchObject({ n: 1 });
  });
  it('ohne Kennung (oder mit einer unbrauchbaren) wird nie etwas ersetzt', async () => {
    const plain = { ...clip('', 4), id: undefined as unknown as string };
    await hand([plain]);
    expect(await hand([plain])).toMatchObject({ replaced: 0, added: 1, clips: [{ id: '', how: 'new' }] });
    expect(sound()).toHaveLength(2);
  });
});

group('Kanal', () => {
  /** Tun auf der andern Seite */
  const tun = () => { const got: any[] = [], ch = new Channel('dbz-handoff'); ch.onmessage = ({ data }) => got.push(data); return { got, ch, done: () => got.filter((m) => m.t === 'done') }; };
  it('antwortet, setzt nur ein, was ihm gegeben wird, und meldet ersetzt oder neu', async () => {
    initHandoff();
    const { got, ch, done } = tun();
    store([clip('a', 4)]);
    ch.postMessage({ t: 'ask', id: 'q1' });
    await wait();
    expect(got).toEqual([{ t: 'here', id: 'q1', tab: expect.any(String), seen: expect.any(Number) }]);
    ch.postMessage({ t: 'give', id: 'q1', tab: 'ein anderer' });
    await wait();
    expect(sound()).toEqual([]);
    ch.postMessage({ t: 'give', id: 'q1', tab: got[0].tab });
    await wait();
    expect(done()).toEqual([{ t: 'done', id: 'q1', n: 1, replaced: 0, added: 1, clips: [{ id: 'a', how: 'new' }], name: P().name }]);
    store([clip('a', 3)]);
    ch.postMessage({ t: 'give', id: 'q2', tab: got[0].tab });
    await wait();
    expect(done()[1]).toMatchObject({ id: 'q2', n: 1, replaced: 1, added: 0, clips: [{ id: 'a', how: 'replaced' }] });
    ch.postMessage({ t: 'give', id: 'q3', tab: got[0].tab });
    await wait();
    expect(done()[2]).toMatchObject({ id: 'q3', n: 0, error: 'empty', text: expect.stringMatching(/liegt nichts mehr/) });
  });
  it('zwei kurz hintereinander: die zweite wartet und geht nicht mit der ersten verloren', async () => {
    initHandoff();
    const { got, ch, done } = tun();
    ch.postMessage({ t: 'ask', id: 'q' });
    await wait();
    media.slow = 40;
    store([clip('a', 4)]);
    ch.postMessage({ t: 'give', id: 'q1', tab: got[0].tab });
    await wait(20);   // der erste Ton wird gerade gelesen
    store([clip('a', 3)]);
    ch.postMessage({ t: 'give', id: 'q2', tab: got[0].tab });
    await wait(200);
    expect(done().map((m) => [m.id, m.added, m.replaced])).toEqual([['q1', 1, 0], ['q2', 0, 1]]);
    expect(sound().map((c) => c.duration)).toEqual([75]);
  });
  it('neu geöffnet: wartet, bis das letzte Projekt wieder da ist, ersetzt darin und meldet sich mit der Kennung aus dem Eintrag', async () => {
    await hand([clip('a', 4)]);
    const last = P();
    S().replace(createProject({ fps: 25 }));
    const { done } = tun();
    vi.stubGlobal('location', { search: '?hand=clip', pathname: '/lab/tagl' });
    store([clip('a', 3)], { id: 'frage' });
    let ready = () => {};
    initHandoff(new Promise<void>((ok) => { ready = ok; }));
    await wait();
    expect(done()).toEqual([]);
    S().replace(last);
    ready();
    await wait();
    expect(done()).toMatchObject([{ id: 'frage', n: 1, replaced: 1 }]);
    expect(sound()[0]).toMatchObject({ start: 50, duration: 75 });
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/lab/tagl');
  });
});
