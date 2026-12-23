import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { GAIN_MAX } from '../level';
import { TARGET_LUFS, clipLoudness, levelPerFrame, measureLoudness } from '../loudness';
import { addClipFromRange, setTrackSolo } from '../ops';
import { parseProject, serializeProject } from '../serialize';
import { ROLES, audibleClips, cleanRole, matchClips, roleOf, setClipRole, setTrackRole, takeLevels } from '../sound';

const file = (project: unknown) => JSON.stringify({ format: 'nle-project', version: 1, project });
const setup = () => {
  const p = createProject();
  p.assets = { a: { id: 'a', name: 'a.wav', kind: 'audio', size: 1, lastModified: 0, duration: 60 }, v: { id: 'v', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: 60 } };
  const [a1, a2] = p.tracks.filter((t) => t.kind === 'audio').map((t) => t.id);
  const v1 = p.tracks.find((t) => t.kind === 'video')!.id;
  const put = (trackId: string, at: number, mode: 'audio' | 'video' = 'audio') => addClipFromRange(p, { assetId: mode === 'audio' ? 'a' : 'v', sourceInFrame: 0, sourceOutFrame: 100, trackId, timelineStartFrame: at, mode })!;
  return { p, a1, a2, v1, put };
};

describe('Rollen', () => {
  it('ein Clip hat seine eigene Rolle, sonst die der Spur', () => {
    const { p, a1, put } = setup();
    const c = put(a1, 0);
    expect(roleOf(p, c)).toBeUndefined();
    setTrackRole(p, a1, 'dialogue');
    expect(roleOf(p, c)).toBe('dialogue');
    setClipRole(p, [c.id], 'music');
    expect(roleOf(p, c)).toBe('music');
    setClipRole(p, [c.id], undefined);
    expect('role' in c).toBe(false);
    setTrackRole(p, a1, undefined);
    expect('role' in p.tracks.find((t) => t.id === a1)!).toBe(false);
  });
  it('nur was Ton hat, bekommt eine Rolle; gesperrte Spuren bleiben', () => {
    const { p, a1, v1, put } = setup();
    const picture = put(v1, 0, 'video');
    const graphic = p.tracks.find((t) => t.kind === 'graphic')!;
    const c = put(a1, 0);
    setTrackRole(p, graphic.id, 'music');
    setClipRole(p, [picture.id, 'gibt es nicht'], 'music');
    p.tracks.find((t) => t.id === a1)!.locked = true;
    setClipRole(p, [c.id], 'music');
    expect([graphic.role, picture.role, c.role]).toEqual([undefined, undefined, undefined]);
  });
  it('Laden: alte Dateien ohne neue Felder, Unbekanntes fällt weg', () => {
    const { p, a1, put } = setup();
    const c = put(a1, 0);
    const old = parseProject(file(p));
    expect('role' in old.clips[c.id]).toBe(false);
    setTrackRole(p, a1, 'ambience');
    setClipRole(p, [c.id], 'sfx');
    const q = parseProject(serializeProject(p));
    expect([q.tracks.find((t) => t.id === a1)!.role, q.clips[c.id].role]).toEqual(['ambience', 'sfx']);
    (p as any).tracks.forEach((t: any) => (t.role = 'laut'));
    (p.clips[c.id] as any).role = 7;
    const r = parseProject(file(p));
    expect(r.tracks.some((t) => 'role' in t) || 'role' in r.clips[c.id]).toBe(false);
    expect(ROLES.map((x) => cleanRole(x.id))).toEqual(ROLES.map((x) => x.id));
  });
});

describe('Angleichen', () => {
  it('jeder Clip kommt auf die Lautheit seiner Rolle, ohne Rolle bleibt er', () => {
    const { p, a1, a2, put } = setup();
    const [c1, c2, c3, c4] = [put(a1, 0), put(a1, 200), put(a2, 0), put(a2, 200)];
    setTrackRole(p, a1, 'dialogue');
    setClipRole(p, [c3.id], 'music');
    c2.gain = 0.5;
    const r = matchClips(p, new Map([[c1.id, -33], [c2.id, -19], [c3.id, -25], [c4.id, -10]]));
    expect(c1.gain).toBeCloseTo(10 ** (10 / 20), 9);
    expect(c2.gain).toBeCloseTo(0.5 * 10 ** (-4 / 20), 9);
    expect([c3.gain, c4.gain]).toEqual([1, 1]); // passt schon · keine Rolle
    expect(r).toEqual({ changed: 2, limited: [] });
  });
  it('Pegel-Keyframes behalten ihre Form; am Anschlag wird gemeldet', () => {
    const { p, a1, put } = setup();
    const c = put(a1, 0);
    setTrackRole(p, a1, 'dialogue');
    c.keyframes.gain = [{ t: 0, v: 0.5, ease: 'linear' }, { t: 50, v: 1, ease: 'linear' }];
    matchClips(p, new Map([[c.id, -29]]));
    expect(c.keyframes.gain.map((k) => k.v / 10 ** (6 / 20))).toEqual([expect.closeTo(0.5, 9), expect.closeTo(1, 9)]);
    const r = matchClips(p, new Map([[c.id, -60]]));
    expect(r.limited).toEqual([c.name]);
    expect(c.keyframes.gain[1].v).toBeCloseTo(GAIN_MAX, 9);
    expect(c.keyframes.gain[0].v).toBeCloseTo(GAIN_MAX / 2, 9);
  });
  it('Stille, gelöschte Clips und gesperrte Spuren bleiben unberührt', () => {
    const { p, a1, a2, put } = setup();
    const [c1, c2] = [put(a1, 0), put(a2, 0)];
    setTrackRole(p, a1, 'dialogue');
    setTrackRole(p, a2, 'dialogue');
    p.tracks.find((t) => t.id === a2)!.locked = true;
    expect(matchClips(p, new Map([[c1.id, -Infinity], [c2.id, -40], ['weg', -40]]))).toEqual({ changed: 0, limited: [] });
    expect([c1.gain, c2.gain]).toEqual([1, 1]);
  });
  it('gemessen wird nur, was man hört: Mute, Solo, ausgeschaltete Clips, reine Bilder', () => {
    const { p, a1, a2, v1, put } = setup();
    const [c1, c2, c3] = [put(a1, 0), put(a1, 200), put(a2, 100)];
    put(v1, 0, 'video');
    const ids = (role?: any) => audibleClips(p, role).map((c) => c.id);
    expect(ids()).toEqual([c1.id, c3.id, c2.id]); // nach Beginn
    c2.disabled = true;
    expect(ids()).toEqual([c1.id, c3.id]);
    setTrackSolo(p, a2, true);
    expect(ids()).toEqual([c3.id]);
    setTrackSolo(p, a2, false);
    p.tracks.find((t) => t.id === a2)!.muted = true;
    expect(ids()).toEqual([c1.id]);
    setTrackRole(p, a1, 'dialogue');
    expect(ids('dialogue')).toEqual([c1.id]);
    expect(ids('music')).toEqual([]);
  });
  it('übernommen werden nur Pegel, nichts sonst', () => {
    const { p, a1, a2, put } = setup();
    const c = put(a1, 0);
    const q = structuredClone(p);
    q.clips[c.id].gain = 0.3;
    q.clips[c.id].start = 77;
    q.tracks.find((t) => t.id === a2)!.gainKeyframes = [{ t: 0, v: 1, ease: 'linear' }];
    q.tracks.find((t) => t.id === a2)!.name = 'anders';
    q.master = { gain: 1.5 };
    takeLevels(p, q);
    expect([p.clips[c.id].gain, p.clips[c.id].start, p.master]).toEqual([0.3, 0, { gain: 1.5 }]);
    expect(p.tracks.find((t) => t.id === a2)).toMatchObject({ gainKeyframes: [{ t: 0, v: 1 }], name: 'Audio 2' });
  });
});

describe('Lautheit von Clips und Verlauf', () => {
  const RATE = 48_000;
  const tone = (s: number, amp: number, from = 0, to = s) => Float32Array.from({ length: Math.round(s * RATE) }, (_, i) => (i >= from * RATE && i < to * RATE ? amp * Math.sin((2 * Math.PI * 997 * i) / RATE) : 0));
  it('Clips ab 0,4 s wie der ganze Mix, kürzere mit Stille ergänzt', () => {
    const x = tone(2, 0.1);
    expect(clipLoudness([x, x])).toBe(measureLoudness([x, x]).integrated);
    const short = tone(0.2, 0.1);
    expect(clipLoudness([short, short])).toBeCloseTo(-20 - 3, 1); // halb so lang wie ein Block: 3 dB leiser
    expect(clipLoudness([new Float32Array(100), new Float32Array(100)])).toBe(-Infinity);
  });
  it('Pegel je Frame folgt dem Ton auf einen Frame genau', () => {
    const x = tone(4, 0.1, 1, 2);
    const l = levelPerFrame([x, x], 25, 110); // länger als der Ton
    expect(l).toHaveLength(110);
    for (let f = 0; f < 110; f++) {
      if (f >= 26 && f < 49) expect(l[f]).toBeCloseTo(-20, 1);
      if (f < 24 || f > 52) expect(l[f]).toBeLessThan(-60);
    }
  });
  it('das Ziel des ganzen Mixes ist −23 LUFS, Dialoge ebenso', () => {
    expect(TARGET_LUFS).toBe(-23);
    expect(ROLES.find((r) => r.id === 'dialogue')!.lufs).toBe(TARGET_LUFS);
  });
});
