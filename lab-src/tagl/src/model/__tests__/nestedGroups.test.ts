/** Gruppen in Gruppen: Modell (Zyklen, Tiefe, Migration, Spurreihenfolge), Auswertung, Bild-Schlüssel */
import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { stateNeedsGl } from '../../engine/backend';
import { evaluateFrame, makeEvaluator } from '../../engine/evaluate';
import { frameKey } from '../../engine/frameKey';
import { createProject, makeTrack } from '../defaults';
import { assignTrackGroup, canNest, groupLabel, groupList, groupPath, groupTracks, leaveGroup, MAX_GROUP_DEPTH, nestGroup, normalizeGroups, setGroup, ungroup } from '../groups';
import { addTrack, createTextClip, insertClip, moveTrack, removeTrack } from '../ops';
import { parseProject, serializeProject } from '../serialize';
import { duplicateSequence } from '../tabs';
import type { Project, TrackGroup } from '../types';

/** Projekt mit Grafikspuren `names` (oben → unten), auf jeder ein Titel */
function build(names: string): Project {
  const p = createProject();
  p.tracks = [...names].map((n) => makeTrack('graphic', n));
  for (const t of p.tracks) {
    t.id = t.name;
    const c = createTextClip(t.id, p.fps);
    c.id = `c${t.name}`;
    c.text = { ...c.text, text: t.name };
    insertClip(p, c, 0);
  }
  return p;
}
const group = (id: string, parentGroupId?: string, extra: Partial<TrackGroup> = {}): TrackGroup => ({ id, name: id, isolated: true, ...extra, ...(parentGroupId ? { parentGroupId } : {}) });
/** Gruppen eintragen: `where` nennt je Spur die innerste Gruppe ('.' = keine) */
function put(p: Project, groups: TrackGroup[], where: string) {
  p.groups = Object.fromEntries(groups.map((g) => [g.id, g]));
  p.tracks.forEach((t, i) => where[i] !== '.' && (t.groupId = where[i]));
  return p;
}
/** Spuren mit ihren Gruppen von aussen nach innen, z. B. `a:XY b:X c` */
const show = (p: Project) => p.tracks.map((t) => t.name + (t.groupId ? `:${groupPath(p.groups, t.groupId).join('')}` : '')).join(' ');
const load = (p: Project) => parseProject(serializeProject(p));

/** Was immer gelten muss */
function check(p: Project, info: string) {
  const groups = p.groups ?? {};
  for (const g of Object.values(groups)) {
    const path = groupPath(groups, g.id);
    expect(path.length, `${info}: ${g.id} liegt zu tief`).toBeLessThanOrEqual(MAX_GROUP_DEPTH);
    expect(path[0] && groups[path[0]].parentGroupId, `${info}: Kette von ${g.id} endet nicht aussen`).toBeUndefined();
    const at = p.tracks.flatMap((t, i) => (groupPath(groups, t.groupId).includes(g.id) ? [i] : []));
    expect(at.length, `${info}: ${g.id} ist leer`).toBeGreaterThan(0);
    expect(at.at(-1)! - at[0], `${info}: ${g.id} ist unterbrochen in ${show(p)}`).toBe(at.length - 1);
  }
  for (const t of p.tracks) if (t.groupId) expect(groups[t.groupId], `${info}: ${t.name} verweist ins Leere`).toBeDefined();
  if (p.groups) expect(Object.keys(p.groups).length, info).toBeGreaterThan(0);
}

describe('Zyklen und Tiefe', () => {
  it('Ringe werden beim Laden gelöst: in sich selbst, gegenseitig, zu dritt, mit Zubringer', () => {
    const cases: [TrackGroup[], string, string][] = [
      [[group('X', 'X')], 'XX', 'a:X b:X'],
      [[group('X', 'Y'), group('Y', 'X')], 'XY', 'a:YX b:Y'],
      [[group('X', 'Y'), group('Y', 'Z'), group('Z', 'X')], 'XYZ', 'a:ZYX b:ZY c:Z'],
      [[group('W', 'X'), group('X', 'Y'), group('Y', 'X')], 'WXY', 'a:YXW b:YX c:Y'],
    ];
    for (const [groups, where, want] of cases) {
      const p = load(put(build('abc'.slice(0, where.length)), groups, where));
      expect(show(p)).toBe(want);
      check(p, want);
      expect(evaluateFrame(p, 0).visual).toHaveLength(where.length);
    }
  });
  it('der Weg endet auch bei einem Ring, der noch im Projekt steht', () => {
    const ring = { X: group('X', 'Y'), Y: group('Y', 'X') };
    expect(groupPath(ring, 'X')).toEqual(['Y', 'X']);
    expect(groupPath({ X: group('X', 'X') }, 'X')).toEqual(['X']);
    expect([groupPath(ring, 'fehlt'), groupPath(undefined, 'X'), groupPath(ring, undefined)]).toEqual([[], [], []]);
  });
  it('verschachteln: nicht in sich selbst, nicht in eine eigene Untergruppe, nicht ins Leere', () => {
    const p = put(build('abcd'), [group('X'), group('Y', 'X'), group('Z', 'Y'), group('W')], 'XYZW');
    for (const [id, parent] of [['X', 'X'], ['X', 'Y'], ['X', 'Z'], ['Y', 'Z'], ['X', 'fehlt'], ['fehlt', 'X']]) {
      expect(canNest(p, id, parent), `${id} in ${parent}`).toBe(false);
      const before = JSON.stringify(p);
      expect(nestGroup(p, id, parent)).toBe(false);
      expect(JSON.stringify(p)).toBe(before);
    }
    expect(nestGroup(p, 'W', 'Z')).toBe(true);
    expect(show(p)).toBe('a:X b:XY c:XYZ d:XYZW');
    expect(nestGroup(p, 'Y', null)).toBe(true); // samt Z und W hinaus
    expect(show(p)).toBe('a:X b:Y c:YZ d:YZW');
    check(p, 'hinaus');
  });
  it('höchstens vier Ebenen: anlegen und verschachteln hören dort auf', () => {
    const p = build('ab');
    const ids: string[] = [];
    for (let i = 0; i < MAX_GROUP_DEPTH; i++) ids.push(groupTracks(p, ['a'], `G${i}`)!);
    expect(groupPath(p.groups, ids[3])).toEqual(ids);
    expect(groupLabel(p.groups, ids[2])).toBe('G0 › G1 › G2');
    const before = JSON.stringify(p);
    expect(groupTracks(p, ['a'])).toBeNull();
    expect(JSON.stringify(p)).toBe(before);
    const other = groupTracks(p, ['b'])!;
    expect(MAX_GROUP_DEPTH).toBe(4);
    expect([...ids, null].map((g) => canNest(p, other, g))).toEqual([true, true, true, false, true]);
    expect(canNest(p, ids[0], other)).toBe(false); // vier Ebenen passen in keine fünfte
    expect(canNest(p, ids[1], other)).toBe(true);
  });
  it('zu tiefe Dateien: Die Spuren fallen in die tiefste erlaubte Gruppe', () => {
    const p = load(put(build('abcd'), [group('1'), group('2', '1'), group('3', '2'), group('4', '3'), group('5', '4'), group('6', '5')], '4564'));
    expect(show(p)).toBe('a:1234 b:1234 c:1234 d:1234');
    expect(Object.keys(p.groups!)).toEqual(['1', '2', '3', '4']);
    check(p, 'tief');
  });
  it('unbekannte und unbrauchbare Verweise fallen weg', () => {
    for (const bad of ['fehlt', '', 7, null, {}, ['X']] as any[]) {
      const p = load(put(build('ab'), [group('X'), { ...group('Y'), parentGroupId: bad }], 'XY'));
      expect(show(p), JSON.stringify(bad)).toBe('a:X b:Y');
      expect('parentGroupId' in p.groups!.Y).toBe(false);
    }
  });
});

describe('Projektdatei', () => {
  it('Projekte mit einfachen Gruppen und ohne Gruppen: laden und speichern ändert kein Zeichen, ausgewertet wird wie bisher', () => {
    const p = load(put(build('abc'), [group('X', undefined, { blend: 'multiply', opacity: 0.5 })], '.XX'));
    expect(JSON.stringify(p.groups)).toBe('{"X":{"id":"X","name":"X","isolated":true,"blend":"multiply","opacity":0.5}}');
    expect(JSON.stringify(load(p))).toBe(JSON.stringify(p));
    const s = evaluateFrame(p, 0);
    expect(JSON.stringify(s.groups)).toBe('{"X":{"blend":"multiply","opacity":0.5}}');
    expect(s.visual.map((L) => L.group)).toEqual(['X', 'X', undefined]);
    // Schlüssel wie vor den verschachtelten Gruppen
    const rest = s.visual.map(({ clipId: _c, localFrame: _l, srcSeconds: _s, ...L }) => L);
    expect(frameKey(s, 64, 36)).toBe(JSON.stringify([64, 36, 0, rest, s.groups, false]));
    const none = load(build('ab'));
    expect('groups' in none).toBe(false);
    expect('groups' in JSON.parse(serializeProject(none)).project).toBe(false);
  });
  it('verschachtelte Gruppen überstehen speichern und laden', () => {
    const p = put(build('abcd'), [group('X', undefined, { opacity: 0.4 }), group('Y', 'X', { blend: 'screen' }), group('Z', 'Y', { isolated: false })], 'XYZX');
    const q = load(p);
    expect(q.groups).toEqual(p.groups);
    expect(show(q)).toBe('a:X b:XY c:XYZ d:X');
    expect(JSON.stringify(load(q))).toBe(JSON.stringify(q));
  });
  it('eine unterbrochene Gruppe behält ihre erste Reihe, spätere Spuren fallen eine Ebene zurück', () => {
    expect(show(load(put(build('abcde'), [group('X'), group('Y', 'X')], 'YXYYX')))).toBe('a:XY b:X c:X d:X e:X');
    expect(show(load(put(build('abcde'), [group('X'), group('Y', 'X')], 'Y.YXY')))).toBe('a:XY b c d e');
  });
  it('Kopie einer Sequenz: eigene Gruppen mit derselben Verschachtelung', () => {
    const p = put(build('abc'), [group('X'), group('Y', 'X'), group('Z', 'Y')], 'XYZ');
    const before = { ...p.groups! };
    duplicateSequence(p, p.activeSequenceId ?? '');
    duplicateSequence(p, p.activeSequenceId!);
    const g = p.groups!;
    expect(Object.keys(g).some((id) => id in before)).toBe(false);
    expect(p.tracks.map((t) => groupLabel(g, t.groupId!))).toEqual(['X', 'X › Y', 'X › Y › Z']);
    check(p, 'Kopie');
  });
});

describe('Bearbeiten', () => {
  it('Untergruppe anlegen: in der Gruppe, an derselben Stelle', () => {
    const p = put(build('abcde'), [group('X')], '.XXX.');
    const id = groupTracks(p, ['c'], 'Innen')!;
    expect(p.tracks.map((t) => t.name).join('')).toBe('abcde');
    expect(groupPath(p.groups, id)).toEqual(['X', id]);
    expect(p.tracks.map((t) => t.groupId)).toEqual([undefined, 'X', id, 'X', undefined]);
    check(p, 'Untergruppe');
  });
  it('Spuren aus verschiedenen Gruppen: Die neue liegt in der gemeinsamen, ohne eine andere zu unterbrechen', () => {
    const p = put(build('abcdef'), [group('X'), group('Y', 'X'), group('Z', 'X')], 'YYYZZX');
    const id = groupTracks(p, ['b', 'e'])!;
    expect(groupPath(p.groups, id)).toEqual(['X', id]);
    expect(p.tracks.map((t) => t.name).join('')).toBe('beacdf'); // über Y statt mitten hinein
    check(p, 'gemischt');
    const q = put(build('abcd'), [group('X'), group('W')], 'XXWW');
    const alone = groupTracks(q, ['b', 'c'])!;
    expect(groupPath(q.groups, alone)).toEqual([alone]);
    expect(q.tracks.map((t) => t.name).join('')).toBe('abcd');
    check(q, 'ohne gemeinsame');
  });
  it('aus Gruppe lösen: eine Ebene hinauf, an den näheren Rand', () => {
    const p = put(build('abcdefg'), [group('X'), group('Y', 'X')], 'XYYYYX.');
    leaveGroup(p, 'd');
    expect(show(p)).toBe('a:X b:XY c:XY e:XY d:X f:X g');
    leaveGroup(p, 'd');
    expect(show(p)).toBe('a:X b:XY c:XY e:XY f:X d g');
    leaveGroup(p, 'd'); // liegt in keiner mehr
    leaveGroup(p, 'fehlt');
    expect(show(p)).toBe('a:X b:XY c:XY e:XY f:X d g');
    leaveGroup(p, 'b');
    expect(show(p)).toBe('a:X b:X c:XY e:XY f:X d g');
    assignTrackGroup(p, 'c', null);
    expect(show(p)).toBe('c a:X b:X e:XY f:X d g');
    leaveGroup(p, 'e'); // letzte Spur: Die Untergruppe verschwindet
    expect(show(p)).toBe('c a:X b:X e:X f:X d g');
    expect(Object.keys(p.groups!)).toEqual(['X']);
  });
  it('zuweisen: ans Ende der Gruppe, samt ihren Untergruppen', () => {
    const p = put(build('abcd'), [group('X'), group('Y', 'X')], '.XY.');
    assignTrackGroup(p, 'a', 'X');
    expect(show(p)).toBe('b:X c:XY a:X d');
    assignTrackGroup(p, 'd', 'Y');
    expect(show(p)).toBe('b:X c:XY d:XY a:X');
    assignTrackGroup(p, 'b', 'fehlt');
    expect(show(p)).toBe('b:X c:XY d:XY a:X');
  });
  it('auflösen: Spuren und Untergruppen gehören danach zur Gruppe darum', () => {
    const p = put(build('abc'), [group('X'), group('Y', 'X'), group('Z', 'Y')], 'XYZ');
    ungroup(p, 'Y');
    expect(show(p)).toBe('a:X b:X c:XZ');
    ungroup(p, 'X');
    expect(show(p)).toBe('a b c:Z');
    ungroup(p, 'Z');
    expect(p.groups).toBeUndefined();
  });
  it('Gruppe ändern lässt ihre Lage unberührt', () => {
    const p = put(build('ab'), [group('X'), group('Y', 'X')], 'XY');
    setGroup(p, 'Y', { opacity: 0.5, parentGroupId: 'Y' } as any);
    expect(p.groups!.Y).toEqual({ ...group('Y', 'X'), opacity: 0.5 });
  });
  it('Liste: in der Reihenfolge der Spuren, äussere vor inneren', () => {
    const p = put(build('abcd'), [group('Z', 'Y'), group('Y', 'X'), group('W'), group('X')], 'WZX.');
    expect(groupList(p)).toEqual(['W', 'X', 'Y', 'Z']);
  });
  it('ein commit ohne Änderung bleibt ohne Folgen (kein leerer Undo-Schritt)', () => {
    const p = load(put(build('abc'), [group('X', undefined, { opacity: 0.5 }), group('Y', 'X')], 'XYX'));
    expect(produce(p, normalizeGroups)).toBe(p);
  });
});

describe('Spuren umsortieren', () => {
  const move = (where: string, groups: TrackGroup[], track: string, to: number) => {
    const p = put(build('abcdef'.slice(0, where.length)), groups, where);
    moveTrack(p, track, to);
    normalizeGroups(p);
    check(p, `${where} ${track}→${to}`);
    return show(p);
  };
  const XY = [group('X'), group('Y', 'X')];
  it('mitten in eine Gruppe gezogen gehört die Spur dazu, am Rand nicht', () => {
    expect(move('XYYX.', XY, 'e', 2)).toBe('a:X b:XY e:XY c:XY d:X');
    expect(move('XYYX.', XY, 'e', 1)).toBe('a:X e:X b:XY c:XY d:X'); // zwischen Gruppe und Untergruppe
    expect(move('XYYX.', XY, 'e', 0)).toBe('e a:X b:XY c:XY d:X');
  });
  it('aus der Untergruppe in die Gruppe und ganz hinaus', () => {
    expect(move('XYYXX.', XY, 'b', 3)).toBe('a:X c:XY d:X b:X e:X f');
    expect(move('XYYX.', XY, 'b', 4)).toBe('a:X c:XY d:X e b');
    expect(move('XYYX.', XY, 'c', 1)).toBe('a:X c:XY b:XY d:X e'); // bleibt am Rand der Untergruppe drin
  });
  it('eine Gruppe mit einer einzigen Spur zieht mit, statt sich aufzulösen', () => {
    expect(move('XYX.', XY, 'b', 0)).toBe('b:XY a:X c:X d');
    expect(move('XYX..', XY, 'b', 3)).toBe('a:X c:X d b e'); // ausserhalb von X: Y kann nicht mit, X hat andere Spuren
    expect(move('XXYX', XY, 'c', 1)).toBe('a:X c:XY b:X d:X');
    expect(move('.X..', [group('X')], 'b', 3)).toBe('a c d b:X');
    expect(move('.Y..', XY, 'b', 0)).toBe('b:XY a c d');
    expect(move('.XWW', [group('X'), group('W')], 'b', 2)).toBe('a c:W b:W d:W'); // mitten in einer anderen gehört sie zu dieser
  });
  it('zwischen zwei Untergruppen derselben Gruppe', () => {
    expect(move('YZ.', [group('X'), group('Y', 'X'), group('Z', 'X')], 'c', 1)).toBe('a:XY c:X b:XZ');
  });
  it('eine neue Videospur unterbricht keine Gruppe', () => {
    const p = createProject();
    const [g, v] = [p.tracks.find((t) => t.kind === 'graphic')!, p.tracks.find((t) => t.kind === 'video')!];
    const id = groupTracks(p, [g.id, v.id])!;
    const neu = addTrack(p, 'video');
    normalizeGroups(p);
    expect(p.tracks.filter((t) => t.groupId === id).map((t) => t.id)).toEqual([g.id, neu, v.id]);
  });
});

it('zufällige Bearbeitung: Reihen bleiben zusammen, keine Ringe, nie zu tief, Aufräumen ändert nichts mehr', () => {
  let seed = 0;
  const rnd = () => ((seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0) >>> 0) / 2 ** 32;
  const int = (n: number) => Math.floor(rnd() * n);
  let deep = 0;
  for (let run = 0; run < 250; run++) {
    seed = run * 7919 + 1;
    const p = build('abcdefghij'.slice(0, 4 + int(7)));
    for (let step = 0; step < 40; step++) {
      const before = JSON.parse(JSON.stringify(p)) as Project;
      const t = p.tracks[int(p.tracks.length)]?.id ?? '';
      const ids = Object.keys(p.groups ?? {});
      const g = ids[int(ids.length)];
      const op = int(9);
      const info = `Lauf ${run}, Schritt ${step}, Vorgang ${op}: ${show(before)}`;
      if (op < 3) {
        const at = int(p.tracks.length + 2) - 1;
        moveTrack(p, t, at);
        // schon ohne Aufräumen zusammenhängend, und nur die gezogene Spur hat ihre Gruppe gewechselt
        const kept = Object.fromEntries(before.tracks.map((x) => [x.id, x.groupId]));
        for (const x of p.tracks) if (x.id !== t) expect(x.groupId, info).toBe(kept[x.id]);
        const raw = JSON.stringify(p.tracks);
        normalizeGroups(p);
        expect(JSON.stringify(p.tracks), info).toBe(raw);
      } else if (op === 3) groupTracks(p, [t, ...(rnd() < 0.5 ? [p.tracks[int(p.tracks.length)].id] : [])], `G${step}`);
      else if (op === 4) leaveGroup(p, t);
      else if (op === 5 && g) assignTrackGroup(p, t, rnd() < 0.2 ? null : g);
      else if (op === 6 && g) {
        const parent = rnd() < 0.2 ? null : ids[int(ids.length)];
        expect(nestGroup(p, g, parent), info).toBe(canNest(before, g, parent));
      } else if (op === 7 && g && rnd() < 0.4) ungroup(p, g);
      else if (op === 8) {
        if (rnd() < 0.5 && p.tracks.length > 3) removeTrack(p, t);
        else addTrack(p, rnd() < 0.5 ? 'graphic' : 'video');
        const raw = JSON.stringify(p.tracks);
        normalizeGroups(p);
        expect(JSON.stringify(p.tracks), info).toBe(raw);
      }
      check(p, info);
      if (op !== 8) expect(p.tracks.map((x) => x.id).sort(), info).toEqual(before.tracks.map((x) => x.id).sort());
      const once = JSON.stringify(p);
      normalizeGroups(p);
      expect(JSON.stringify(p), info).toBe(once);
      deep = Math.max(deep, ...Object.keys(p.groups ?? {}).map((x) => groupPath(p.groups, x).length));
    }
    expect(JSON.stringify(load(p))).toBe(JSON.stringify(load(load(p))));
  }
  expect(deep).toBe(MAX_GROUP_DEPTH);
});

describe('Auswertung und Schlüssel', () => {
  const nested = (over: Partial<TrackGroup> = {}, inner: Partial<TrackGroup> = {}) => put(build('abcd'), [group('X', undefined, over), group('Y', 'X', inner)], '.XYX');
  it('jede Ebene kennt ihre innerste Gruppe, jede Gruppe die darum', () => {
    const s = evaluateFrame(nested({ opacity: 0.5 }, { blend: 'add' }), 0);
    expect(s.visual.map((L) => [L.text!.text, L.group])).toEqual([['d', 'X'], ['c', 'Y'], ['b', 'X'], ['a', undefined]]);
    expect(s.groups).toEqual({ X: { blend: 'normal', opacity: 0.5 }, Y: { blend: 'add', opacity: 1, parentGroupId: 'X' } });
    expect(JSON.stringify(makeEvaluator(nested({ opacity: 0.5 }, { blend: 'add' }))(0))).toBe(JSON.stringify(s));
  });
  it('nicht isolierte Gruppen werden übersprungen, auch mitten in der Kette', () => {
    const p = put(build('abc'), [group('X'), group('Y', 'X', { isolated: false, opacity: 0.2 }), group('Z', 'Y')], 'XYZ');
    const s = evaluateFrame(p, 0);
    expect(s.visual.map((L) => L.group)).toEqual(['Z', 'X', 'X']);
    expect(s.groups).toEqual({ X: { blend: 'normal', opacity: 1 }, Z: { blend: 'normal', opacity: 1, parentGroupId: 'X' } });
    p.groups!.X.isolated = false;
    expect(evaluateFrame(p, 0).groups).toEqual({ Z: { blend: 'normal', opacity: 1 } });
    expect(evaluateFrame(p, 0).visual.map((L) => L.group)).toEqual(['Z', undefined, undefined]);
  });
  it('liegt nur in der Untergruppe etwas, zählt die äussere trotzdem', () => {
    const p = nested({ opacity: 0.3 });
    for (const t of ['b', 'd']) delete p.clips[`c${t}`];
    expect(Object.keys(evaluateFrame(p, 0).groups!)).toEqual(['X', 'Y']);
  });
  it('WebGL braucht es, sobald irgendeine Gruppe in der Kette etwas bewirkt', () => {
    const needs = (over?: Partial<TrackGroup>, inner?: Partial<TrackGroup>) => {
      const p = nested(over, inner);
      for (const t of ['a', 'b', 'd']) delete p.clips[`c${t}`]; // nur die innerste Spur zeigt etwas
      return stateNeedsGl(evaluateFrame(p, 0));
    };
    expect([needs(), needs({ opacity: 0.5 }), needs({ blend: 'screen' }), needs({}, { opacity: 0.5 }), needs({ opacity: 0.5, isolated: false })]).toEqual([false, true, true, true, false]);
  });
  it('gleiche Spuren, andere Verschachtelung = anderer Schlüssel', () => {
    const key = (groups: TrackGroup[], where = 'XYZ') => {
      const p = put(build('abc'), groups, where);
      return frameKey(evaluateFrame(p, 0), 64, 36);
    };
    const keys = [
      key([group('X'), group('Y'), group('Z')]),
      key([group('X'), group('Y', 'X'), group('Z')]),
      key([group('X'), group('Y', 'X'), group('Z', 'X')]),
      key([group('X'), group('Y', 'X'), group('Z', 'Y')]),
      key([group('X'), group('Y', 'X'), group('Z', 'Y', { opacity: 0.5 })]),
      key([group('X'), group('Y', 'X', { opacity: 0.5 }), group('Z', 'Y')]),
      key([group('X', undefined, { opacity: 0.5 }), group('Y', 'X'), group('Z', 'Y')]),
      key([group('X'), group('Y', 'X', { isolated: false }), group('Z', 'Y')]),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    expect(key([group('X'), group('Y', 'X'), group('Z', 'Y')])).toBe(keys[3]);
  });
});
