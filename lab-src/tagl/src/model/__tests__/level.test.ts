import { describe, expect, it } from 'vitest';
import { GAIN_MAX, clampGain, dbOf, fmtDb, gainOf, gainToHeight, heightToGain } from '../level';
import { parseTimecodeInput } from '../timecode';

describe('Pegel', () => {
  it('dB ↔ Faktor, Anzeige, Grenzen', () => {
    expect(dbOf(1)).toBe(0);
    expect(gainOf(-6)).toBeCloseTo(0.501, 3);
    expect(gainOf(-96)).toBe(0);
    expect(fmtDb(1)).toBe('0.0 dB');
    expect(fmtDb(gainOf(3))).toBe('+3.0 dB');
    expect(fmtDb(0.5)).toBe('−6.0 dB');
    expect(fmtDb(0)).toBe('−∞ dB');
    expect(clampGain(99)).toBe(GAIN_MAX);
    expect(clampGain(NaN)).toBe(1);
  });
  it('Lage auf der Pegellinie ist umkehrbar und monoton', () => {
    for (const g of [0, 0.01, 0.25, 1, 1.9]) expect(heightToGain(gainToHeight(g))).toBeCloseTo(g, 6);
    expect(gainToHeight(1)).toBeGreaterThan(0.65);
    expect(gainToHeight(GAIN_MAX)).toBe(1);
  });
});

describe('Timecode-Eingabe wie in Premiere', () => {
  it('Ziffern ohne Trenner, Teilangaben, relative Eingabe', () => {
    expect(parseTimecodeInput('1205', 25)).toBe(12 * 25 + 5);
    expect(parseTimecodeInput('10000', 25)).toBe(60 * 25);
    expect(parseTimecodeInput('01000000', 25)).toBe(3600 * 25);
    expect(parseTimecodeInput('30', 25)).toBe(30);
    expect(parseTimecodeInput('1:00:00', 25)).toBe(1500);
    expect(parseTimecodeInput('+10', 25, 100)).toBe(110);
    expect(parseTimecodeInput('-1.00', 25, 100)).toBe(75);
    expect(parseTimecodeInput('−200', 25, 40)).toBe(0);
    expect(parseTimecodeInput('abc', 25)).toBeNull();
  });
});
