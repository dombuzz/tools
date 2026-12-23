/** Crash-Journal: Ringpuffer, TTL, Fehler in der Datenbank, beschädigte Einträge und die Frage, was angeboten wird */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../../model/defaults';
import { addClipFromRange } from '../../model/ops';
import { parseProject, serializeProject } from '../../model/serialize';
import { activeSequence, sequencesOf, stow, unstow } from '../../model/tabs';
import type { Project } from '../../model/types';
import { FULL_EVERY, Journal, LIMIT, MAX_FAILS, TTL_MS, acceptRecovery, checksum, overflow, recover, sift, summarize, useRecovery, worthOffering, type Entry, type Step } from '../crashJournal';
import type { JournalDb } from '../journalDb';
import { useProject } from '../projectStore';
import { closeSequence, duplicateSequence, newSequence, openSequence } from '../sequences';

const S = useProject.getState;
const P = () => S().project;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 23, 20);
let now = T0;

/** Datenbank im Speicher; `room` = Platz in Zeichen, `broken` = jeder Zugriff scheitert */
class MemoryDb implements JournalDb {
  all = new Map<string, Entry>();
  room = Infinity;
  broken = false;
  puts = 0;
  drops = 0;
  private async open() {
    if (this.broken) throw new Error('Datenbank geschlossen');
  }
  list = (run = 'A') => [...this.all.values()].filter((e) => e.run === run).sort((a, b) => a.k - b.k);
  put = async (e: Entry) => {
    this.puts++;
    await this.open();
    if (this.list().reduce((n, x) => n + x.data.length, e.data.length) > this.room) throw new DOMException('voll', 'QuotaExceededError');
    this.all.set(`${e.run}/${e.k}`, e);
  };
  entries = async (run: string) => this.list(run);
  runs = async () => [...new Set([...this.all.values()].map((e) => e.run))];
  drop = async (run: string, before = Infinity) => {
    this.drops++;
    await this.open();
    for (const [key, e] of this.all) if (e.run === run && e.k < before) this.all.delete(key);
  };
}

let db: MemoryDb;
let j: Journal;
const start = (run = 'A') => (j = new Journal(Promise.resolve(db), run, P(), () => now));
/** Eine Änderung machen und festhalten */
async function step(label = 'Name', recipe: (d: Project) => void = (d) => void (d.name += '.')) {
  now += 1000;
  if (S().commit(label, recipe)) j.record(P(), S().did);
  await j.flush();
}
const addClip = (at: number) => (d: Project) => void addClipFromRange(d, { assetId: 'a', sourceInFrame: 0, sourceOutFrame: 50, trackId: d.tracks.find((t) => t.kind === 'audio')!.id, timelineStartFrame: at });
/** Was ankommt, ist normalisiert wie eine geladene Datei */
const clean = (p: Project) => parseProject(serializeProject(p));

beforeEach(() => {
  now = T0;
  db = new MemoryDb();
  const p = createProject();
  p.assets.a = { id: 'a', name: 'a.wav', kind: 'audio', size: 1, lastModified: 0, duration: 600 };
  S().replace(p);
  start();
});
afterEach(() => vi.useRealTimers());

describe('Einträge', () => {
  it('zuerst das ganze Projekt, dann nur die Änderungen', async () => {
    await step('Clip einfügen', addClip(0));
    await step('Name', (d) => void (d.name = 'Neu'));
    const [a, b] = db.list();
    expect([a.full, b.full]).toEqual([true, false]);
    expect(b.data).toBe('[[["name"],"Neu"]]');
    expect(a).toMatchObject({ run: 'A', k: 0, at: T0 + 1000, project: P().id, sequence: activeSequence(P()).id, ops: 'Clip einfügen · +1 Clip' });
    expect(a.sum).toBe(checksum(a.data));
  });
  it('kurz nacheinander Geändertes wird ein Eintrag', async () => {
    vi.useFakeTimers({ now: T0 });
    j = new Journal(Promise.resolve(db), 'A', P());
    const drag = (n: number) => { S().commit('Clip verschieben', (d) => void (d.name = `n${n}`), { coalesce: 'drag:1' }); j.record(P(), S().did); };
    drag(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(db.puts).toBe(1); // der erste gleich
    for (let i = 1; i <= 180; i++) { drag(i); await vi.advanceTimersByTimeAsync(16); }
    expect(db.puts).toBeGreaterThanOrEqual(3);
    expect(db.puts).toBeLessThanOrEqual(4); // knapp 3 s Ziehen: höchstens einer je Sekunde
    await vi.advanceTimersByTimeAsync(300);
    expect(recover(db.list(), Date.now())[0].load().name).toBe('n180');
    const n = db.puts;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(db.puts).toBe(n); // danach ruht das Journal
  });
  it('ohne Unterschied kein Eintrag, ausser es ist der erste', async () => {
    j.record(P(), 'Tagl geöffnet');
    await j.flush();
    j.record(P(), 'nichts');
    await j.flush();
    expect(db.list().map((e) => [e.full, e.ops])).toEqual([[true, 'Tagl geöffnet']]);
    expect(recover(db.list(), now)[0].load()).toEqual(clean(P()));
  });
  it('ein Tabwechsel ist ein kurzer Eintrag, auch wenn beide Sequenzen voll sind', async () => {
    const first = activeSequence(P()).id;
    await step('Clips', (d) => { for (let i = 0; i < 100; i++) addClip(i * 50)(d); });
    duplicateSequence();
    j.record(P(), S().did);
    await j.flush();
    openSequence(first);
    j.record(P(), S().did);
    await j.flush();
    const e = db.list().at(-1)!;
    expect([e.full, e.ops, e.sequence]).toEqual([false, 'Sequenz geöffnet', first]);
    expect(e.data.length).toBeLessThan(100);
  });
  it('ein anderes Projekt beginnt mit einem vollständigen Eintrag', async () => {
    await step();
    S().replace(createProject({ name: 'Zweites' }));
    j.record(P(), S().did);
    await j.flush();
    expect(db.list().map((e) => [e.full, e.ops])).toEqual([[true, 'Name'], [true, 'Projekt geöffnet']]);
  });
  it('Zusammenfassung', () => {
    const at = (id: string, ...rest: string[]) => ['sequences', 0, 'content', 'clips', id, ...rest];
    expect(summarize(['EQ'], [[at('c1', 'gain'), 1], [at('c1', 'start'), 1], [at('c2', 'gain'), 1]])).toBe('EQ · 2 Clips');
    expect(summarize(['Schnitt'], [[at('c1', 'duration'), 1], [at('c2'), {}], [at('c3')]])).toBe('Schnitt · +1 Clip · −1 Clip');
    expect(summarize(['a', 'b', 'a', 'c', 'd', 'e'], [[['name'], 1]])).toBe('c, d, e und 2 mehr');
  });
});

describe('Ringpuffer', () => {
  const list = (...full: number[]) => Array.from({ length: 20 }, (_, k) => ({ k, full: full.includes(k), at: T0 + k * 1000, chars: 10 }));
  const roomy = { entries: 100, chars: 1000 };

  it('wirft nur ganze Abschnitte weg und behält den letzten', () => {
    expect(overflow(list(0, 5, 10), T0, roomy)).toBe(0);
    expect(overflow(list(0, 5, 10), T0, { ...roomy, entries: 19 })).toBe(5);
    expect(overflow(list(0, 5, 10), T0, { ...roomy, entries: 14 })).toBe(10);
    expect(overflow(list(0, 5, 10), T0, { ...roomy, entries: 1 })).toBe(10);
    expect(overflow(list(0, 5, 10), T0, { ...roomy, chars: 150 })).toBe(5);
    expect(overflow(list(0, 5, 10), T0, { ...roomy, chars: 0 })).toBe(10);
    expect(overflow([], T0, roomy)).toBe(0);
  });
  it('und die abgelaufenen, wenn auch ihr letzter Eintrag zu alt ist', () => {
    expect(overflow(list(0, 5, 10), T0 + 4000 + TTL_MS, roomy)).toBe(0);
    expect(overflow(list(0, 5, 10), T0 + 4001 + TTL_MS, roomy)).toBe(5);
    expect(overflow(list(0, 5, 10), T0 + 99 * DAY, roomy)).toBe(10);
  });
  it('über viele Schritte bleibt die Menge begrenzt und der neueste Stand lesbar', async () => {
    for (let i = 0; i < 700; i++) {
      await step('Clip einfügen', addClip(i * 50));
      expect(db.list().length).toBeLessThanOrEqual(LIMIT.entries);
      expect(db.list()[0].full).toBe(true);
    }
    expect(db.list().length).toBeGreaterThan(LIMIT.entries - FULL_EVERY);
    const steps = recover(db.list(), now);
    expect(steps).toHaveLength(db.list().length);
    expect(steps[0].load()).toEqual(clean(P()));
    expect(Object.keys(steps[10].load().clips)).toHaveLength(690);
    expect(steps[10].ops).toBe('Clip einfügen · +1 Clip');
  });
});

describe('Wiederherstellen', () => {
  it('jeder Schritt ergibt genau das Projekt von damals, auch über Undo, Redo und Sequenzen hinweg', async () => {
    const states: Project[] = [];
    const did: string[] = [];
    let seed = 11;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 150; i++) {
      const clips = Object.keys(P().clips);
      const pick = clips[rnd(clips.length || 1)];
      const open = sequencesOf(P());
      [
        () => S().commit('Einfügen', addClip(rnd(400) * 50)),
        () => S().commit('Pegel', (d) => void (pick && (d.clips[pick].gain = rnd(9) / 4))),
        () => S().commit('Löschen', (d) => void (pick && delete d.clips[pick])),
        () => S().commit('Automation', (d) => void (d.tracks[2].gainKeyframes = rnd(2) ? [{ t: rnd(50), v: 0.5, ease: 'linear' } as never] : undefined)),
        () => S().commit('Spur', (d) => void d.tracks.push({ ...d.tracks[2], id: `t${i}` })),
        () => S().undo(),
        () => S().redo(),
        () => open.length < 4 && newSequence(),
        () => openSequence(open[rnd(open.length)].id),
        () => closeSequence(),
      ][rnd(10)]();
      const puts = db.puts;
      now += 1000;
      j.record(P(), S().did);
      await j.flush();
      if (db.puts === puts) continue; // nichts geändert
      states.unshift(P());
      did.unshift(S().did);
    }
    expect(states.length).toBeGreaterThan(80);
    const steps = recover(JSON.parse(JSON.stringify(db.list())), now);
    expect(steps).toHaveLength(states.length);
    steps.forEach((s, i) => {
      expect(s.load()).toEqual(clean(states[i]));
      expect(s.ops.startsWith(did[i])).toBe(true);
    });
  });
  it('Ablegeform: hin und zurück dasselbe', () => {
    newSequence();
    S().commit('Clip', addClip(0));
    expect(unstow(stow(P()))).toEqual(P());
    expect(stow(P())).not.toHaveProperty('tracks');
  });
  it('abgelaufene Schritte fallen weg, neuere desselben Abschnitts nicht', async () => {
    await step('alt');
    await step('auch alt');
    now += TTL_MS;
    await step('neu');
    expect(recover(db.list(), now).map((s) => s.ops)).toEqual(['neu']);
    expect(recover(db.list(), now)[0].load()).toEqual(clean(P()));
    expect(recover(db.list(), now + TTL_MS + 1)).toEqual([]);
  });
  it('nur Schritte des zuletzt geöffneten Projekts', async () => {
    await step('erstes');
    S().replace(createProject({ name: 'Zweites' }));
    j.record(P(), S().did);
    await step('zweites');
    expect(recover(db.list(), now).map((s) => s.ops)).toEqual(['Projekt geöffnet, zweites']);
  });
});

describe('beschädigte Einträge', () => {
  const many = async (n: number) => { for (let i = 0; i < n; i++) await step(`S${i}`); };
  const ops = (list: unknown[]) => recover(list, now).map((s) => s.ops);

  it('eine Lücke beendet den Abschnitt, der nächste vollständige Eintrag zählt wieder', async () => {
    await many(FULL_EVERY + 3);
    const list = db.list();
    list[5] = { ...list[5], data: list[5].data.slice(0, -3) };
    expect(ops(list)).toEqual(['S42', 'S41', 'S40', 'S4', 'S3', 'S2', 'S1', 'S0']);
    expect(recover(list, now)[0].load()).toEqual(clean(P()));
    expect(ops(list.filter((e) => e.k !== 40))).toEqual(['S4', 'S3', 'S2', 'S1', 'S0']); // auch der vollständige fehlt
  });
  it('Fremdes, Halbes und Unsinniges wird übergangen', async () => {
    await many(2);
    const [a, b] = db.list();
    expect(ops([null, 1, 'x', {}, { ...a, k: 'x' }, { ...a, at: NaN }, { ...a, data: 5 }, { ...a, sum: 0 }, a, b])).toEqual(['S1', 'S0']);
    expect(ops([])).toEqual([]);
    expect(ops([b])).toEqual([]); // ohne Anfang
  });
  it('unbrauchbarer Inhalt mit richtiger Prüfsumme: Es gilt der Schritt davor', async () => {
    await many(3);
    const list = db.list();
    const bad = (data: string) => sift([{ run: 'A', entries: [list[0], list[1], { ...list[2], data, sum: checksum(data) }] }], null, now);
    for (const data of ['{', 'null', '7', '[[["gibt","es","nicht"],1]]', '[[["sequences"]]]']) {
      const { offers } = bad(data);
      expect(offers).toHaveLength(1);
      expect(offers[0].steps.map((s) => s.ops)).toEqual(['S1', 'S0']);
    }
    // ist alles unbrauchbar, kommt keine Frage, und der Lauf wird gelöscht
    const junk = { ...list[0], data: '{}', sum: checksum('{}') };
    expect(sift([{ run: 'A', entries: [junk] }], null, now)).toEqual({ offers: [], useless: ['A'] });
  });
});

describe('Fehler in der Datenbank', () => {
  it('lässt sie sich nicht öffnen, gibt das Journal still auf', async () => {
    const closed = Promise.reject<JournalDb>(new Error('gesperrt'));
    j = new Journal(closed, 'A', P(), () => now);
    for (let i = 0; i < 10; i++) await step();
    expect([j.off, j.used]).toEqual([true, false]);
  });
  it('nach drei Fehlschlägen hintereinander kein weiterer Versuch', async () => {
    await step();
    db.broken = true;
    for (let i = 0; i < 50; i++) await step();
    expect(j.off).toBe(true);
    expect(db.puts).toBe(1 + MAX_FAILS);
    db.broken = false;
    await step();
    expect(db.puts).toBe(1 + MAX_FAILS);
  });
  it('nach einem einzelnen Fehlschlag geht es mit einem vollständigen Eintrag weiter', async () => {
    await step('a');
    await step('b');
    db.broken = true;
    await step('verloren');
    db.broken = false;
    await step('c');
    await step('d');
    expect(db.list().map((e) => [e.k, e.full])).toEqual([[0, true], [1, false], [2, true], [3, false]]);
    expect(recover(db.list(), now)[0].load()).toEqual(clean(P()));
    for (let i = 0; i < 5; i++) { // vereinzelte Fehler summieren sich nicht
      db.broken = true;
      await step();
      db.broken = false;
      await step();
    }
    expect(j.off).toBe(false);
  });
  it('voller Speicher: frühere Abschnitte gehen, der letzte bleibt, genau ein zweiter Versuch', async () => {
    for (let i = 0; i < FULL_EVERY + 5; i++) await step();
    expect(db.list().filter((e) => e.full).map((e) => e.k)).toEqual([0, 40]);
    db.room = db.list().reduce((n, e) => n + e.data.length, 0);
    const puts = db.puts;
    await step();
    expect(db.puts).toBe(puts + 2);
    expect(db.list()[0].k).toBe(40);
    expect(recover(db.list(), now)).toHaveLength(6);
    expect(recover(db.list(), now)[0].load()).toEqual(clean(P()));
  });
  it('bleibt er voll, hört das Journal auf und lässt den letzten Abschnitt stehen', async () => {
    for (let i = 0; i < 5; i++) await step();
    db.room = 0;
    const puts = db.puts;
    for (let i = 0; i < 20; i++) await step();
    expect(j.off).toBe(true);
    expect(db.puts).toBe(puts + MAX_FAILS); // es gibt nichts freizugeben, also auch keinen zweiten Versuch
    expect(recover(db.list(), now)).toHaveLength(5);
  });
  it('hängt die Datenbank, sammelt sich nichts an', async () => {
    let open!: (d: JournalDb) => void;
    j = new Journal(new Promise((ok) => (open = ok)), 'A', P(), () => now);
    for (let i = 0; i < 500; i++) {
      S().commit(`Schritt ${i}`, (d) => void (d.name = `n${i}`));
      j.record(P(), S().did);
      void j.flush();
    }
    open(db);
    await j.flush();
    await j.flush();
    expect(db.puts).toBe(2); // der erste Stand und der letzte
    expect(db.list()[1].ops).toBe('Schritt 497, Schritt 498, Schritt 499 und 17 mehr');
    expect(recover(db.list(), now)[0].load().name).toBe('n499');
  });
});

describe('Was angeboten wird', () => {
  const saved = (project = P(), at = now) => ({ project: clean(project), at });
  const run = (name = 'A') => ({ run: name, entries: db.list(name) });

  it('nichts, wenn die Sicherung schon alles hat', async () => {
    await step();
    expect(sift([run()], saved(), now)).toEqual({ offers: [], useless: ['A'] });
    // auch nicht, wenn nur ein anderer Tab offen oder geschlossen war oder das Projekt vor dem Speichern noch keine Kennung hatte
    const first = activeSequence(P()).id;
    newSequence();
    await step();
    const before = saved();
    closeSequence();
    expect(activeSequence(P()).id).toBe(first);
    j.record(P(), S().did);
    await j.flush();
    expect(sift([run()], before, now).useless).toEqual(['A']);
    expect(worthOffering({ ...before, project: { ...before.project, id: 'andere' } }, clean(P()), now + 1)).toBe(false);
  });
  it('die Schritte, die der Sicherung fehlen, der neueste zuerst', async () => {
    await step('a');
    await step('b');
    const s = saved();
    now += 1;
    await step('c');
    await step('d');
    const { offers, useless } = sift([run()], s, now);
    expect(useless).toEqual([]);
    expect(offers[0].steps.map((x) => x.ops)).toEqual(['d', 'c']);
    expect(offers[0].project).toEqual(clean(P()));
  });
  it('kein älterer Stand desselben Projekts', async () => {
    await step('a');
    S().commit('b', (d) => void (d.name = 'weiter'));
    expect(sift([run()], saved(P(), now + 1), now).useless).toEqual(['A']);
  });
  it('ein anderes Projekt auch dann, wenn die Sicherung (aus einem zweiten Tab) neuer ist', async () => {
    await step('a');
    await step('b');
    const other = createProject({ name: 'Zweiter Tab' });
    other.assets.x = { id: 'x', name: 'x', kind: 'audio', size: 1, lastModified: 0 };
    const { offers } = sift([run()], saved(other, now + 5000), now);
    expect(offers[0].steps.map((x) => x.ops)).toEqual(['b', 'a']);
  });
  it('ohne Sicherung alles, ein leeres Projekt nie', async () => {
    await step('a');
    expect(sift([run()], null, now).offers).toHaveLength(1);
    S().replace(createProject());
    j.record(P(), S().did);
    await j.flush();
    expect(sift([run()], null, now)).toEqual({ offers: [], useless: ['A'] });
  });
  it('von mehreren Läufen der neueste zuerst, abgelaufene und leere gehen weg', async () => {
    await step('a');
    start('B');
    await step('b');
    expect(sift([run('A'), run('B'), { run: 'C', entries: [] }], null, now)).toMatchObject({ offers: [{ run: 'B' }, { run: 'A' }], useless: ['C'] });
    expect(sift([run('A'), run('B')], null, now + 8 * DAY)).toEqual({ offers: [], useless: ['A', 'B'] });
  });
  it('übernehmen ist ein Undo-Schritt', async () => {
    await step('Clip', addClip(0));
    await step('Clip', addClip(100));
    const [offer] = sift([run()], null, now).offers;
    const old = createProject({ name: 'Sicherung' });
    S().replace(old);
    useRecovery.setState({ offers: [offer] });
    expect(acceptRecovery(offer, offer.steps[1])).toBe(true);
    expect(P()).toEqual(offer.steps[1].load());
    expect([Object.keys(P().clips).length, S().past.length, S().dirty, useRecovery.getState().offers.length]).toEqual([1, 1, true, 0]);
    S().undo();
    expect(P()).toBe(old);
    S().redo();
    expect(Object.keys(P().clips)).toHaveLength(1);
  });
  it('ein Stand, der sich nicht laden lässt, ändert nichts', () => {
    const bad = { load: () => { throw new Error('kaputt'); } } as never as Step;
    const before = P();
    const offers = [{ run: 'A', steps: [bad], project: P(), saved: null }];
    useRecovery.setState({ offers });
    expect(acceptRecovery(offers[0], bad)).toBe(false);
    expect([P(), useRecovery.getState().offers]).toEqual([before, offers]);
  });
});
