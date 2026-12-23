import { describe, expect, it } from 'vitest';
import { applyPatch, diff } from '../patch';

const json = <T>(x: T): T => JSON.parse(JSON.stringify(x));
/** Über JSON, wie im Journal */
const there = (a: object, b: object) => applyPatch(json(a), json(diff(a, b)));

describe('Änderungslisten', () => {
  it('halten nur fest, was sich geändert hat', () => {
    const a = { name: 'x', clips: { c1: { start: 0, gain: 1 }, c2: { start: 50 } }, list: [1, 2, 3] };
    const b = { ...a, clips: { ...a.clips, c1: { start: 25, gain: 1 } } };
    expect(diff(a, b)).toEqual([[['clips', 'c1', 'start'], 25]]);
    expect(diff(a, a)).toEqual([]);
    expect(diff(a, json(a))).toEqual([]);
  });
  it('setzen, löschen und ersetzen', () => {
    const a = { x: 1, weg: { a: 1 }, list: [{ v: 1 }, { v: 2 }], art: [1, 2] };
    const b = { x: 2, neu: { b: [1] }, list: [{ v: 1 }, { v: 3 }], art: { 0: 1, 1: 2 } };
    expect(there(a, b)).toEqual(b);
    expect(diff(a, b)).toContainEqual([['list', '1', 'v'], 3]);
    // andere Länge: die ganze Liste
    expect(diff({ l: [1, 2] }, { l: [1, 2, 3] })).toEqual([[['l'], [1, 2, 3]]]);
  });
  it('undefined gilt wie in JSON als nicht vorhanden, null ist ein Wert', () => {
    expect(diff({ a: undefined, b: 1 }, { b: 1 })).toEqual([]);
    expect(diff({ b: 1 }, { a: undefined, b: 1 })).toEqual([]);
    expect(diff({ a: 1 }, { a: undefined })).toEqual([[['a']]]);
    expect(there({ a: 1 }, { a: null })).toEqual({ a: null });
    expect(there({ a: null }, { a: { b: 1 } })).toEqual({ a: { b: 1 } });
  });
  it('zufällige Bäume kommen genau an', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const tree = (depth: number): unknown => {
      const n = depth ? rnd(6) : 5;
      if (n === 0) return null;
      if (n === 1) return rnd(9);
      if (n === 2) return Array.from({ length: rnd(4) }, () => tree(depth - 1));
      if (n === 5) return `t${rnd(4)}`;
      return Object.fromEntries(Array.from({ length: rnd(5) }, () => [`k${rnd(5)}`, tree(depth - 1)]));
    };
    for (let i = 0; i < 500; i++) {
      const [a, b] = [{ r: tree(4) }, { r: tree(4) }];
      expect(there(a, b)).toEqual(b);
    }
  });
  it('eine Liste, die nicht zum Baum passt, wirft', () => {
    expect(() => applyPatch({ a: 1 }, [[['b', 'c'], 1]])).toThrow('b.c');
    expect(() => applyPatch({ a: 1 }, [[['a', 'c'], 1]])).toThrow();
    expect(() => applyPatch({}, [[['__proto__', 'x'], 1]])).toThrow();
    expect(({} as { x?: number }).x).toBeUndefined();
  });
});
