import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { createTextClip, insertClip } from '../ops';
import { parseProject, serializeProject } from '../serialize';
import { BLEND_IDS, blendChannel, compactFx, compositePixel, fxIsNeutral, gradePixel, NEUTRAL_FX, normalizeBlend, resolveFx, vignetteFactor } from '../color';
import { decodeLut, identityLut, lutToAsset, parseCube, sampleLut } from '../cube';
import { evaluateFrame } from '../../engine/evaluate';
import { BackendHealth, chooseBackend, MAX_CONSECUTIVE_FAILURES, stateNeedsGl } from '../../engine/backend';

const cubeText = (n: number, extra = '') => {
  const rows: string[] = [];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) rows.push(`${r / (n - 1)} ${g / (n - 1)} ${b / (n - 1)}`);
  return `# Kommentar\nTITLE "Test"\n${extra}LUT_3D_SIZE ${n}\n${rows.join('\n')}\n`;
};

describe('.cube-Parser', () => {
  it('liest Titel, Grösse und Daten (R am schnellsten)', () => {
    const l = parseCube(cubeText(3));
    expect(l.title).toBe('Test');
    expect(l.size).toBe(3);
    expect(l.data.length).toBe(81);
    expect([...l.data.slice(3, 6)]).toEqual([0.5, 0, 0]);
    expect([...l.data.slice(9, 12)]).toEqual([0, 0.5, 0]);
  });
  it('Kommentare, CRLF, BOM und unbekannte Schlüsselwörter werden toleriert', () => {
    const t = '\uFEFF' + cubeText(2, 'LUT_IN_VIDEO_RANGE 0 1\n').replace(/\n/g, '\r\n');
    expect(parseCube(t).size).toBe(2);
  });
  it('klemmt Werte ausserhalb 0…1', () => {
    const t = 'LUT_3D_SIZE 2\n' + Array.from({ length: 8 }, () => '-0.5 1.7 0.25').join('\n');
    const l = parseCube(t);
    expect([...l.data.slice(0, 3)]).toEqual([0, 1, 0.25]);
  });
  it('lehnt fehlerhafte Dateien ab', () => {
    expect(() => parseCube('hallo')).toThrow(/LUT_3D_SIZE/);
    expect(() => parseCube('LUT_1D_SIZE 4\n0 0 0')).toThrow(/1D/);
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0 0\n1 1 1')).toThrow(/Anzahl/);
    expect(() => parseCube('LUT_3D_SIZE 1\n0 0 0')).toThrow(/Ungültige/);
    expect(() => parseCube('LUT_3D_SIZE 300\n')).toThrow(/zu gross/);
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0\n')).toThrow(/drei Werte/);
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0 x\n')).toThrow(/Zahl/);
    expect(() => parseCube('LUT_3D_SIZE 2\nDOMAIN_MIN 1 1 1\nDOMAIN_MAX 0 0 0\n' + '0 0 0\n'.repeat(8))).toThrow(/DOMAIN/);
  });
  it('Identität: trilineare Abtastung gibt den Eingang zurück', () => {
    const l = identityLut(9);
    for (const [r, g, b] of [[0, 0, 0], [1, 1, 1], [0.13, 0.77, 0.4], [0.5, 0.25, 0.9]]) {
      const o = sampleLut(l, r, g, b);
      expect(o[0]).toBeCloseTo(r, 6);
      expect(o[1]).toBeCloseTo(g, 6);
      expect(o[2]).toBeCloseTo(b, 6);
    }
  });
  it('Ablage im Projekt (8 Bit) überlebt Hin- und Rückweg', () => {
    const a = lutToAsset('x', 'T', parseCube(cubeText(5)));
    const back = decodeLut(a);
    const o = sampleLut(back, 0.5, 0.5, 0.5);
    expect(o[0]).toBeCloseTo(0.5, 2);
    expect(decodeLut(a)).toBe(back); // Cache
  });
});

describe('Farbkorrektur (CPU-Referenz)', () => {
  it('neutrale Werte ändern nichts', () => {
    for (const c of [[0, 0, 0], [1, 1, 1], [0.2, 0.5, 0.9]] as [number, number, number][]) {
      const o = gradePixel(c, NEUTRAL_FX as any);
      c.forEach((v, i) => expect(o[i]).toBeCloseTo(v, 9));
    }
  });
  it('Belichtung +1 Blende verdoppelt (geklemmt), Sättigung −1 = Graustufen', () => {
    expect(gradePixel([0.2, 0.2, 0.2], { ...NEUTRAL_FX, exposure: 1 } as any)[0]).toBeCloseTo(0.4, 9);
    expect(gradePixel([0.8, 0.8, 0.8], { ...NEUTRAL_FX, exposure: 2 } as any)[0]).toBe(1);
    const g = gradePixel([1, 0, 0], { ...NEUTRAL_FX, saturation: -1 } as any);
    expect(g[0]).toBeCloseTo(0.2126, 6);
    expect(g[1]).toBeCloseTo(0.2126, 6);
  });
  it('Kontrast dreht um 0.5; Temperatur wärmt (R hoch, B runter)', () => {
    expect(gradePixel([0.5, 0.5, 0.5], { ...NEUTRAL_FX, contrast: 0.7 } as any)[0]).toBeCloseTo(0.5, 9);
    expect(gradePixel([0.75, 0.75, 0.75], { ...NEUTRAL_FX, contrast: 1 } as any)[0]).toBe(1);
    const w = gradePixel([0.5, 0.5, 0.5], { ...NEUTRAL_FX, temperature: 1 } as any);
    expect(w[0]).toBeGreaterThan(0.5);
    expect(w[2]).toBeLessThan(0.5);
  });
  it('LUT mit Stärke 0 = aus, 1 = voll, 0.5 = Mitte', () => {
    const inv = identityLut(5);
    for (let i = 0; i < inv.data.length; i++) inv.data[i] = 1 - inv.data[i];
    const px: [number, number, number] = [0.25, 0.5, 0.75];
    expect(gradePixel(px, { ...NEUTRAL_FX, lutIntensity: 0 } as any, inv)[0]).toBeCloseTo(0.25, 9);
    expect(gradePixel(px, { ...NEUTRAL_FX, lutIntensity: 1 } as any, inv)[0]).toBeCloseTo(0.75, 6);
    expect(gradePixel(px, { ...NEUTRAL_FX, lutIntensity: 0.5 } as any, inv)[0]).toBeCloseTo(0.5, 6);
  });
  it('Vignette: Mitte unverändert, Ecke dunkler', () => {
    expect(vignetteFactor(0.5, 0.5, 1)).toBe(1);
    expect(vignetteFactor(0, 0, 1)).toBeCloseTo(0, 9);
    expect(vignetteFactor(0, 0, 0)).toBe(1);
  });
});

describe('Mischmodi', () => {
  it('Kanalformeln', () => {
    expect(blendChannel('multiply', 0.5, 0.5)).toBe(0.25);
    expect(blendChannel('screen', 0.5, 0.5)).toBe(0.75);
    expect(blendChannel('overlay', 0.25, 0.5)).toBe(0.25);
    expect(blendChannel('overlay', 0.75, 0.5)).toBe(0.75);
    expect(blendChannel('darken', 0.2, 0.6)).toBe(0.2);
    expect(blendChannel('lighten', 0.2, 0.6)).toBe(0.6);
    expect(blendChannel('add', 0.7, 0.6)).toBe(1);
    expect(blendChannel('difference', 0.2, 0.6)).toBeCloseTo(0.4, 12);
    expect(blendChannel('normal', 0.2, 0.6)).toBe(0.6);
  });
  it('Komposition: normal bei Alpha 1 ersetzt, Alpha 0 lässt Hintergrund; vormultiplizierte Summe stimmt', () => {
    expect(compositePixel('normal', [0.1, 0.2, 0.3, 1], [0.9, 0.8, 0.7, 1])).toEqual([0.9, 0.8, 0.7, 1]);
    expect(compositePixel('multiply', [0.1, 0.2, 0.3, 1], [0.9, 0.8, 0.7, 0])).toEqual([0.1, 0.2, 0.3, 1]);
    const h = compositePixel('multiply', [1, 1, 1, 1], [0.5, 0.5, 0.5, 0.5]);
    expect(h[0]).toBeCloseTo(0.75, 12); // 0.5·0.5 + 0.5·1
    expect(h[3]).toBe(1);
  });
  it('alle Modi kennen einen Index und werden normalisiert', () => {
    expect(BLEND_IDS).toHaveLength(8);
    expect(normalizeBlend('quatsch')).toBe('normal');
    expect(normalizeBlend(undefined)).toBe('normal');
    expect(normalizeBlend('screen')).toBe('screen');
  });
});

describe('Modell: Defaults, Normalisierung, Kompatibilität', () => {
  it('resolveFx klemmt und ersetzt Müll', () => {
    const r = resolveFx({ exposure: 99, contrast: NaN as any, saturation: -5, lutIntensity: 7 } as any);
    expect(r.exposure).toBe(4);
    expect(r.contrast).toBe(0);
    expect(r.saturation).toBe(-1);
    expect(r.lutIntensity).toBe(1);
    expect(resolveFx(undefined)).toEqual(NEUTRAL_FX);
  });
  it('compactFx speichert nur Abweichungen', () => {
    expect(compactFx({ exposure: 0, contrast: 0 })).toBeUndefined();
    expect(compactFx({ exposure: 0.5, lutIntensity: 0.3 })).toEqual({ exposure: 0.5 }); // Stärke ohne LUT ist wirkungslos
    expect(compactFx({ lutId: 'a', lutIntensity: 0.3 })).toEqual({ lutId: 'a', lutIntensity: 0.3 });
  });
  it('fxIsNeutral berücksichtigt fehlende LUT', () => {
    expect(fxIsNeutral(resolveFx({ lutId: 'a' }), true)).toBe(false);
    expect(fxIsNeutral(resolveFx({ lutId: 'a' }), false)).toBe(true);
    expect(fxIsNeutral(resolveFx({ lutId: 'a', lutIntensity: 0 }), true)).toBe(true);
    expect(fxIsNeutral(resolveFx({ vignette: 0.2 }))).toBe(false);
  });
  const mk = () => {
    const p = createProject();
    const t = p.tracks.find((x) => x.kind === 'graphic')!;
    const c = createTextClip(t.id, p.fps);
    insertClip(p, c, 0);
    return { p, c };
  };
  it('alte Projektdatei ohne blend/fx/luts lädt neutral und serialisiert unverändert klein', () => {
    const { p, c } = mk();
    const json = JSON.parse(serializeProject(p));
    expect(json.project.luts).toBeUndefined();
    expect(json.project.clips[c.id].blend).toBeUndefined();
    expect(json.project.clips[c.id].fx).toBeUndefined();
    const q = parseProject(JSON.stringify(json));
    const L = evaluateFrame(q, 0).visual[0];
    expect(L.blend).toBe('normal');
    expect(L.fx).toEqual(NEUTRAL_FX);
  });
  it('Roundtrip mit Mischmodus, Effekten und LUT', () => {
    const { p, c } = mk();
    p.luts = { l1: lutToAsset('l1', 'Test', identityLut(3)) };
    p.clips[c.id].blend = 'multiply';
    p.clips[c.id].fx = { exposure: 0.5, lutId: 'l1', lutIntensity: 0.4 };
    const q = parseProject(serializeProject(p));
    expect(q.clips[c.id].blend).toBe('multiply');
    expect(q.clips[c.id].fx).toEqual({ exposure: 0.5, lutId: 'l1', lutIntensity: 0.4 });
    expect(q.luts!.l1.size).toBe(3);
    const s = evaluateFrame(q, 0);
    expect(s.luts).toBe(q.luts);
    expect(s.visual[0].blend).toBe('multiply');
  });
  it('kaputte Werte beim Laden: ungültiger Modus, fehlende/defekte LUT, Müll-Effekte', () => {
    const { p, c } = mk();
    (p.clips[c.id] as any).blend = 'zzz';
    (p.clips[c.id] as any).fx = { exposure: 'viel', lutId: 'weg', vignette: 3 };
    p.luts = { kaputt: { id: 'kaputt', name: 'x', size: 3, data: 'AAAA' } as any };
    const q = parseProject(serializeProject(p));
    expect(q.clips[c.id].blend).toBeUndefined();
    expect(q.clips[c.id].fx).toEqual({ vignette: 1 });
    expect(q.luts).toBeUndefined();
  });
});

describe('Backend-Wahl und Fallback', () => {
  const ok = { usable: true };
  it('auto: nur bei Bedarf WebGL', () => {
    expect(chooseBackend('auto', false, ok)).toBe('2d');
    expect(chooseBackend('auto', true, ok)).toBe('gl');
    expect(chooseBackend('gl', false, ok)).toBe('gl');
    expect(chooseBackend('2d', true, ok)).toBe('2d');
  });
  it('nicht nutzbar → immer 2D', () => {
    expect(chooseBackend('gl', true, { usable: false })).toBe('2d');
    expect(chooseBackend('auto', true, { usable: false })).toBe('2d');
  });
  it('Gesundheit: Nichtverfügbarkeit, Kontextverlust und Wiederherstellung', () => {
    const h = new BackendHealth();
    expect(h.usable).toBe(true);
    h.markAvailable();
    h.onContextLost();
    expect(h.usable).toBe(false);
    h.onContextRestored();
    expect(h.usable).toBe(true);
    const n = new BackendHealth();
    n.markUnavailable();
    expect(n.usable).toBe(false);
  });
  it('wiederholte Fehler schalten WebGL dauerhaft ab, ein Erfolg setzt den Zähler zurück', () => {
    const h = new BackendHealth();
    for (let i = 0; i < MAX_CONSECUTIVE_FAILURES - 1; i++) expect(h.recordFailure()).toBe(false);
    h.recordSuccess();
    for (let i = 0; i < MAX_CONSECUTIVE_FAILURES - 1; i++) h.recordFailure();
    expect(h.usable).toBe(true);
    expect(h.recordFailure()).toBe(true);
    expect(h.usable).toBe(false);
  });
  it('stateNeedsGl erkennt Mischmodus, wirksame Effekte, fehlende LUT und unsichtbare Ebenen', () => {
    const { p, c } = (() => {
      const p = createProject();
      const t = p.tracks.find((x) => x.kind === 'graphic')!;
      const c = createTextClip(t.id, p.fps);
      insertClip(p, c, 0);
      return { p, c };
    })();
    expect(stateNeedsGl(evaluateFrame(p, 0))).toBe(false);
    p.clips[c.id].blend = 'screen';
    expect(stateNeedsGl(evaluateFrame(p, 0))).toBe(true);
    delete p.clips[c.id].blend;
    p.clips[c.id].fx = { contrast: 0.2 };
    expect(stateNeedsGl(evaluateFrame(p, 0))).toBe(true);
    p.clips[c.id].fx = { lutId: 'fehlt' };
    expect(stateNeedsGl(evaluateFrame(p, 0))).toBe(false);
    p.clips[c.id].blend = 'add';
    p.clips[c.id].transform.opacity = 0;
    expect(stateNeedsGl(evaluateFrame(p, 0))).toBe(false);
  });
});
