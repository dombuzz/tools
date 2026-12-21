import { describe, expect, it } from 'vitest';
import { LruCache } from '../frameCache';
import { frameIsCacheable, frameKey } from '../frameKey';
import { evaluateFrame } from '../evaluate';
import { createProject } from '../../model/defaults';
import { createAdjustmentClip, createTextClip, insertClip } from '../../model/ops';
import { groupTracks, setGroup } from '../../model/groups';

describe('LruCache', () => {
  it('verdrängt die am längsten unbenutzten Einträge zuerst (Byte-Budget)', () => {
    const gone: string[] = [];
    const c = new LruCache<string>(100, 10, (v) => gone.push(v));
    c.set('a', 'A', 40);
    c.set('b', 'B', 40);
    expect(c.get('a')).toBe('A'); // a jetzt jüngster
    c.set('c', 'C', 40); // 120 > 100 -> b raus
    expect(gone).toEqual(['B']);
    expect(c.has('a') && c.has('c') && !c.has('b')).toBe(true);
    expect(c.bytes).toBe(80);
  });
  it('Eintragslimit, Ersetzen gleicher Schlüssel, zu grosse Werte, clear', () => {
    const gone: number[] = [];
    const c = new LruCache<number>(1000, 2, (v) => gone.push(v));
    c.set('a', 1, 1); c.set('b', 2, 1); c.set('c', 3, 1);
    expect(gone).toEqual([1]);
    c.set('b', 22, 5);
    expect(gone).toEqual([1, 2]);
    expect(c.bytes).toBe(6);
    expect(c.set('big', 9, 5000)).toBe(false);
    expect(gone).toEqual([1, 2, 9]);
    c.clear();
    expect(c.size).toBe(0);
    expect(c.bytes).toBe(0);
    expect(gone.length).toBe(5);
  });
  it('zählt Treffer und Fehlgriffe; Limits nachträglich senken', () => {
    const c = new LruCache<number>(100, 10);
    c.set('a', 1, 10); c.set('b', 2, 10);
    c.get('a'); c.get('x');
    expect([c.hits, c.misses]).toEqual([1, 1]);
    c.setLimits(10, 10);
    expect(c.size).toBe(1);
    expect(c.has('a')).toBe(true);
  });
});

describe('frameKey', () => {
  const build = () => {
    const p = createProject();
    const g = p.tracks.find((t) => t.kind === 'graphic')!;
    const t = createTextClip(g.id, p.fps);
    t.duration = 100;
    insertClip(p, t, 0);
    return { p, g, t };
  };
  it('gleiche Bildinhalte → gleicher Schlüssel, unabhängig von Frame-Nummer und Clip-ID', () => {
    const { p } = build();
    const a = frameKey(evaluateFrame(p, 10), p.width, p.height);
    const b = frameKey(evaluateFrame(p, 50), p.width, p.height);
    expect(a).toBe(b); // statischer Text, keine Animation
    const q = structuredClone(p);
    const id = Object.keys(q.clips)[0];
    q.clips['neu'] = { ...q.clips[id], id: 'neu' };
    delete q.clips[id];
    expect(frameKey(evaluateFrame(q, 10), q.width, q.height)).toBe(a);
  });
  it('Änderungen, die Pixel verändern, ändern den Schlüssel', () => {
    const { p, t } = build();
    const base = frameKey(evaluateFrame(p, 10), p.width, p.height);
    const k = (mut: (q: typeof p) => void, w = p.width, h = p.height, v = 0) => {
      const q = structuredClone(p);
      mut(q);
      return frameKey(evaluateFrame(q, 10), w, h, v);
    };
    expect(k((q) => void ((q.clips[t.id] as any).text.text = 'anders'))).not.toBe(base);
    expect(k((q) => void ((q.clips[t.id].fx = { contrast: 0.2 })))).not.toBe(base);
    expect(k((q) => void ((q.clips[t.id].blend = 'multiply')))).not.toBe(base);
    expect(k(() => {}, 1280, 720)).not.toBe(base);
    expect(k(() => {}, p.width, p.height, 1)).not.toBe(base);
    expect(k(() => {})).toBe(base);
  });
  it('Gruppen und Einstellungsebenen gehen in den Schlüssel ein', () => {
    const { p, g } = build();
    const adj = insertClip(p, createAdjustmentClip(g.id, p.fps), 200);
    p.clips[adj.id].fx = { exposure: 1 };
    const none = frameKey(evaluateFrame(p, 10), p.width, p.height);
    const within = frameKey(evaluateFrame(p, 210), p.width, p.height);
    expect(within).not.toBe(none);
    const id = groupTracks(p, [g.id])!;
    const grouped = frameKey(evaluateFrame(p, 10), p.width, p.height);
    expect(grouped).not.toBe(none);
    setGroup(p, id, { opacity: 0.5 });
    expect(frameKey(evaluateFrame(p, 10), p.width, p.height)).not.toBe(grouped);
  });
  it('frameIsCacheable: nicht bei wartenden Medien oder gehaltenen Partnerbildern', () => {
    const { p } = build();
    const s = evaluateFrame(p, 10);
    expect(frameIsCacheable(s, true)).toBe(true);
    expect(frameIsCacheable(s, false)).toBe(false);
    expect(frameIsCacheable({ ...s, visual: [{ ...s.visual[0], hold: true }] }, true)).toBe(false);
  });
});
