/** Linear-Light ohne GPU: Kurve, Farbkorrektur und Mischung (Referenz des Shaders), Projektfeld, Weg-Wahl und Bild-Schlüssel */
import { describe, expect, it } from 'vitest';
import { stateNeedsGl } from '../../engine/backend';
import { evaluateFrame, makeEvaluator } from '../../engine/evaluate';
import { frameKey } from '../../engine/frameKey';
import { BLEND_IDS, NEUTRAL_FX, blendChannel, compositePixel, gradePixel, linearToSrgb, srgbToLinear, vignetteFactor } from '../color';
import { identityLut } from '../cube';
import { createProject } from '../defaults';
import { createTextClip, insertClip } from '../ops';
import { parseProject, serializeProject } from '../serialize';
import { activate, addSequence, duplicateSequence, sequencesOf } from '../tabs';
import type { Project } from '../types';

const levels = Array.from({ length: 256 }, (_, i) => i);
const byte = (v: number) => Math.round(v * 255);
/** Genauigkeit von RGBA16F: 11 Bit Mantisse */
const half = (v: number) => {
  if (v === 0) return 0;
  const step = 2 ** (Math.max(-14, Math.floor(Math.log2(v))) - 10);
  return Math.round(v / step) * step;
};
type Rgb = [number, number, number];
const each = (c: Rgb, f: (v: number) => number): Rgb => [f(c[0]), f(c[1]), f(c[2])];

describe('sRGB-Kurve', () => {
  it('trifft die bekannten Werte', () => {
    expect([srgbToLinear(0), srgbToLinear(1), linearToSrgb(0)]).toEqual([0, 1, 0]);
    expect(linearToSrgb(1)).toBeCloseTo(1, 12);
    expect(srgbToLinear(0.5)).toBeCloseTo(0.2140411, 6);
    expect(linearToSrgb(0.5)).toBeCloseTo(0.7353570, 6);
    expect(srgbToLinear(0.02)).toBeCloseTo(0.02 / 12.92, 12); // gerader Teil im Schatten
  });
  it('ist an der Nahtstelle stetig und steigt überall', () => {
    expect(Math.abs(0.04045 / 12.92 - srgbToLinear(0.04045))).toBeLessThan(1e-7);
    expect(Math.abs(0.0031308 * 12.92 - linearToSrgb(0.0031308))).toBeLessThan(1e-6);
    for (let i = 1; i <= 2000; i++) {
      expect(srgbToLinear(i / 2000)).toBeGreaterThan(srgbToLinear((i - 1) / 2000));
      expect(linearToSrgb(i / 2000)).toBeGreaterThan(linearToSrgb((i - 1) / 2000));
    }
  });
  it('hin und zurück bleibt jeder der 256 Werte erhalten, auch in den Puffern der GPU', () => {
    for (const i of levels) {
      const lin = srgbToLinear(i / 255);
      expect(linearToSrgb(lin)).toBeCloseTo(i / 255, 12);
      expect(byte(linearToSrgb(half(lin)))).toBe(i); // RGBA16F
      expect(byte(linearToSrgb(srgbToLinear(byte(linearToSrgb(lin)) / 255)))).toBe(i); // SRGB8_ALPHA8
    }
    // Gewöhnliche 8 Bit (RGBA8) verlören ein Viertel der Stufen, vor allem im Schatten; darum ist das nicht der Ausweg
    expect(new Set(levels.map((i) => byte(srgbToLinear(i / 255)))).size).toBeLessThan(200);
  });
  it('setzt sich über Weiss fort (Belichtung vor dem Kontrast)', () => {
    expect(linearToSrgb(2)).toBeGreaterThan(1.3);
    expect(srgbToLinear(linearToSrgb(2))).toBeCloseTo(2, 10);
  });
});

describe('Farbkorrektur in Linear-Light', () => {
  it('neutral ändert keinen Wert', () => {
    for (const i of levels) for (const v of gradePixel([srgbToLinear(i / 255), srgbToLinear(i / 255), srgbToLinear(i / 255)], NEUTRAL_FX, null, 'linear')) expect(byte(linearToSrgb(v))).toBe(i);
  });
  it('eine Blende mehr ist doppelt so viel Licht', () => {
    const [r, g, b] = gradePixel([0.05, 0.2, 0.4], { ...NEUTRAL_FX, exposure: 1 }, null, 'linear');
    expect([r, g, b].map((v) => +v.toFixed(9))).toEqual([0.1, 0.4, 0.8]);
    expect(gradePixel([0.4, 0.4, 0.4], { ...NEUTRAL_FX, exposure: -2 }, null, 'linear')[0]).toBeCloseTo(0.1, 9);
    expect(gradePixel([0.6, 0.6, 0.6], { ...NEUTRAL_FX, exposure: 1 }, null, 'linear')[0]).toBe(1); // abgeschnitten
    // in sRGB verdoppelt derselbe Regler den kodierten Wert, das ist viel mehr Licht
    expect(gradePixel([0.25, 0.25, 0.25], { ...NEUTRAL_FX, exposure: 1 })[0]).toBe(0.5);
  });
  it('Weissabgleich, Kontrast, Sättigung und LUT sehen aus wie in sRGB', () => {
    const lut = identityLut(9);
    lut.data = lut.data.map((v) => 1 - v); // Negativ
    for (const fx of [{ contrast: 0.4 }, { saturation: -0.6 }, { temperature: 0.7 }, { tint: -0.5 }, { lutId: 'l', lutIntensity: 0.8 }, { contrast: -0.3, saturation: 0.5, temperature: -0.2, tint: 0.3, lutId: 'l' }]) {
      const full = { ...NEUTRAL_FX, ...fx };
      for (const c of [[0.1, 0.5, 0.9], [0.8, 0.02, 0.4], [1, 1, 1], [0, 0, 0]] as Rgb[]) {
        const srgb = gradePixel(c, full, full.lutId ? lut : null);
        const lin = each(gradePixel(each(c, srgbToLinear), full, full.lutId ? lut : null, 'linear'), linearToSrgb);
        lin.forEach((v, i) => expect(v).toBeCloseTo(srgb[i], 9));
      }
    }
  });
  it('die Vignette nimmt Licht weg', () => {
    const f = vignetteFactor(1, 1, 0.5);
    expect(f).toBeCloseTo(0.5, 12);
    expect(byte(linearToSrgb(srgbToLinear(1) * f))).toBe(188); // halbes Licht, in sRGB wären es 128
  });
});

describe('Mischen in Linear-Light', () => {
  /** kodierte Werte mischen und wieder kodieren */
  const mix = (mode: (typeof BLEND_IDS)[number], back: Rgb, src: Rgb, a: number) => {
    const [r, g, b] = compositePixel(mode, [...each(back, srgbToLinear), 1], [...each(src, srgbToLinear), a]);
    return each([r, g, b], linearToSrgb).map(byte);
  };
  it('halb durchsichtiges Weiss über Schwarz ist halb so viel Licht', () => {
    expect(mix('normal', [0, 0, 0], [1, 1, 1], 0.5)).toEqual([188, 188, 188]);
    expect(mix('normal', [1, 0, 0], [0, 1, 0], 0.5)).toEqual([188, 188, 0]); // kein dunkler Matsch zwischen Rot und Grün
  });
  it('deckende Ebenen und Überblendungen gleicher Farben ändern nichts', () => {
    for (const i of levels) {
      const c: Rgb = [i / 255, (255 - i) / 255, 0.5];
      expect(mix('normal', [0.3, 0.6, 0.9], c, 1)).toEqual(c.map(byte));
      expect(mix('normal', c, c, 0.37)).toEqual(c.map(byte));
    }
  });
  it('Addieren addiert Licht, Abdunkeln und Aufhellen sind in beiden Räumen gleich', () => {
    const half = linearToSrgb(0.3);
    expect(mix('add', [half, half, half], [half, half, half], 1)[0]).toBe(byte(linearToSrgb(0.6)));
    for (const mode of ['darken', 'lighten'] as const) expect(mix(mode, [0.2, 0.7, 0.5], [0.6, 0.3, 0.5], 1)).toEqual([blendChannel(mode, 0.2, 0.6), blendChannel(mode, 0.7, 0.3), 0.5].map(byte));
  });
});

describe('Projekt', () => {
  const project = (): Project => {
    const p = createProject();
    insertClip(p, createTextClip(p.tracks[0].id, p.fps), 0);
    return p;
  };
  it('Standard ist sRGB und wird nicht gespeichert; ältere Dateien bleiben unverändert', () => {
    const p = project();
    expect(p).not.toHaveProperty('colorSpace');
    const raw = JSON.parse(serializeProject(p));
    expect(parseProject(JSON.stringify(raw))).not.toHaveProperty('colorSpace');
    for (const bad of ['srgb', 'rec2020', 1, null]) expect(parseProject(JSON.stringify({ ...raw, project: { ...raw.project, colorSpace: bad } }))).not.toHaveProperty('colorSpace');
    expect(parseProject(JSON.stringify({ ...raw, project: { ...raw.project, colorSpace: 'linear' } })).colorSpace).toBe('linear');
  });
  it('gehört zur Sequenz: neue übernehmen ihn, andere behalten ihren', () => {
    const p = project();
    p.colorSpace = 'linear';
    const first = p.activeSequenceId!;
    addSequence(p);
    expect(p.colorSpace).toBe('linear');
    delete p.colorSpace;
    activate(p, first);
    expect(p.colorSpace).toBe('linear');
    duplicateSequence(p, first);
    expect(p.colorSpace).toBe('linear');
    const back = parseProject(serializeProject(p));
    expect(sequencesOf(back).map((s) => (s.content ?? back).colorSpace)).toEqual(['linear', 'linear', undefined]);
  });
  it('jedes Bild mit Inhalt läuft über WebGL, leere nicht; der Schlüssel unterscheidet die Farbräume', () => {
    const p = project();
    const srgb = evaluateFrame(p, 0);
    expect([srgb.linear, stateNeedsGl(srgb)]).toEqual([undefined, false]);
    p.colorSpace = 'linear';
    const lin = evaluateFrame(p, 0);
    expect([lin.linear, stateNeedsGl(lin)]).toEqual([true, true]);
    expect(makeEvaluator(p)(0).linear).toBe(true);
    expect(stateNeedsGl(evaluateFrame(p, 100_000))).toBe(false);
    expect(frameKey(lin, 1920, 1080)).not.toBe(frameKey(srgb, 1920, 1080));
    expect(frameKey({ ...lin, linear: undefined }, 1920, 1080)).toBe(frameKey(srgb, 1920, 1080));
  });
});
