import { describe, expect, it } from 'vitest';
import { choosePlace } from '../programWindow';

const A = { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040 };
const B = { availLeft: 1920, availTop: 0, availWidth: 2560, availHeight: 1400 };
const two = { screens: [A, B], currentScreen: A };
const box = (left: number, top: number, width = 800, height = 450) => ({ left, top, width, height });

describe('Platz des Programmfensters', () => {
  it('zweiter Monitor bekannt: ganze Fläche, Vollbild', () => {
    expect(choosePlace(two, null)).toEqual({ box: { left: 1920, top: 0, width: 2560, height: 1400 }, full: true });
    expect(choosePlace({ screens: [A, B], currentScreen: B }, null)?.box.left).toBe(0);
  });
  it('ein Monitor oder keine Erlaubnis: kein eigener Vorschlag, sonst der letzte Platz', () => {
    expect(choosePlace({ screens: [A], currentScreen: A }, null)).toBeNull();
    expect(choosePlace(null, null)).toBeNull();
    expect(choosePlace(null, box(100, 100))).toEqual({ box: box(100, 100), full: false });
  });
  it('gemerkter Platz gilt, auch auf dem Hauptmonitor und samt Vollbild auf dem zweiten', () => {
    expect(choosePlace(two, { ...box(200, 200), full: false })).toEqual({ box: { ...box(200, 200), full: false }, full: false });
    expect(choosePlace(two, { ...box(2100, 100), full: true })?.full).toBe(true);
    expect(choosePlace(two, { ...box(200, 200), full: true })?.full).toBe(false);
  });
  it('gemerkter Platz ausserhalb der Monitore oder von früher mit nur einem Monitor: der andere Monitor', () => {
    expect(choosePlace(two, box(9000, 100))?.box.left).toBe(1920);
    expect(choosePlace(two, { ...box(200, 200), solo: true })?.box.left).toBe(1920);
    expect(choosePlace({ screens: [A], currentScreen: A }, { ...box(2100, 100), full: true })).toBeNull();
  });
});
