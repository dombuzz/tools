/** Autosave: was beim Start zurückkommt, ob der jetzige Stand sicher liegt, und Ruhe, solange der Wiederherstellungsdialog fragt */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../../model/defaults';
import { serializeProject } from '../../model/serialize';
import { useRecovery, type Offer } from '../crashJournal';
import { initPersistence } from '../persistence';
import { useProject } from '../projectStore';

const KEY = 'nle-web:autosave';
const S = useProject.getState;
const change = (name: string) => S().commit('Name', (d) => void (d.name = name));
let disk: Map<string, string>;
let room: number;
let page: EventTarget;
const saved = () => (disk.has(KEY) ? JSON.parse(disk.get(KEY)!).project.name : null);
/** Projekt mit einem Medium, damit es nicht als leer gilt */
const project = (name: string) => {
  const p = createProject({ name });
  p.assets.a = { id: 'a', name: 'a.wav', kind: 'audio', size: 1, lastModified: 0 };
  return p;
};

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 23) });
  disk = new Map();
  room = Infinity;
  page = new EventTarget();
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => { if (v.length > room) throw new DOMException('voll', 'QuotaExceededError'); disk.set(k, v); },
    removeItem: (k: string) => void disk.delete(k),
  });
  S().replace(project('Start'));
});
afterEach(() => {
  useRecovery.setState({ offers: [] });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Autosave', () => {
  it('öffnet die Sicherung und nennt ihren Zeitpunkt; leere und beschädigte zählen nicht', async () => {
    disk.set(KEY, serializeProject(project('Gestern')));
    expect(await initPersistence().restored).toMatchObject({ project: { name: 'Gestern' }, at: Date.now() });
    expect(S().project.name).toBe('Gestern');
    for (const text of [serializeProject(createProject()), '{', '{"format":"nle-project"}']) {
      disk.set(KEY, text);
      expect(await initPersistence().restored).toBeNull();
    }
    disk.clear();
    expect(await initPersistence().restored).toBeNull();
  });
  it('schreibt 1,5 s nach der letzten Änderung, mit saveNow sofort', () => {
    const { saveNow } = initPersistence();
    expect(saveNow()).toBe(true);
    expect(saved()).toBeNull();
    change('a');
    vi.advanceTimersByTime(1400);
    change('b');
    vi.advanceTimersByTime(1400);
    expect(saved()).toBeNull();
    vi.advanceTimersByTime(100);
    expect(saved()).toBe('b');
    change('c');
    expect(saveNow()).toBe(true);
    expect(saved()).toBe('c');
    change('d');
    page.dispatchEvent(new Event('pagehide'));
    expect(saved()).toBe('d');
  });
  it('sicher ist der Stand erst, wenn er wirklich liegt', () => {
    vi.stubGlobal('indexedDB', undefined);
    const { saveNow } = initPersistence();
    room = 0;
    change('a');
    expect(saveNow()).toBe(false);
    expect(saveNow()).toBe(false); // auch wenn sich seither nichts geändert hat
    room = Infinity;
    change('b');
    expect(saveNow()).toBe(true);
  });
  it('während der Frage nach einem Absturz bleibt die Sicherung, wie sie ist', () => {
    const { saveNow } = initPersistence();
    change('vorher');
    saveNow();
    useRecovery.setState({ offers: [{} as Offer] });
    change('von selbst');
    vi.advanceTimersByTime(10_000);
    page.dispatchEvent(new Event('pagehide'));
    expect([saveNow(), saved()]).toEqual([false, 'vorher']);
    useRecovery.setState({ offers: [] });
    expect(saved()).toBe('vorher'); // nicht gleich: Der übernommene Stand muss zuerst kurz laufen
    vi.advanceTimersByTime(1500);
    expect(saved()).toBe('von selbst');
  });
});
