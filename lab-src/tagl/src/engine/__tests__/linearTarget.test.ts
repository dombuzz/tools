/** Puffer des WebGL-Compositors je Farbraum: Gleitkomma, Rückfall ohne die Erweiterung, und sRGB so wie immer */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NEUTRAL_FX } from '../../model/color';
import { GlCompositor, rendersFloat, type GlLayer } from '../gl/glCompositor';
import { FRAG, linear } from '../gl/shaders';
import { fakeCanvas, fakeGl } from './fakeGl';

const FLOAT = ['EXT_color_buffer_float'];
const PICTURE = {} as CanvasImageSource;
const layer = (extra: Partial<GlLayer> = {}): GlLayer => ({
  cx: 32, cy: 32, w: 64, h: 64, scale: 1, rotation: 0, opacity: 1, blend: 0, fx: { ...NEUTRAL_FX }, lut: null, snap: false,
  source: { type: 'image', id: 'i', src: PICTURE, w: 64, h: 64 }, ...extra,
});
/** Compositor auf dem nachgebauten Kontext, dazu das Protokoll ab dem ersten Bild */
function setup(on: boolean, opts?: Parameters<typeof fakeGl>[0]) {
  const { gl, log } = fakeGl(opts);
  vi.stubGlobal('OffscreenCanvas', fakeCanvas(gl));
  const c = new GlCompositor(64, 64, on);
  return { c, log, fresh: () => void log.calls.splice(0) };
}
afterEach(() => vi.unstubAllGlobals());

describe('Farbraum der Puffer', () => {
  it('Linear-Light rechnet in Gleitkomma', () => {
    for (const ext of ['EXT_color_buffer_float', 'EXT_color_buffer_half_float']) {
      const { c, log } = setup(true, { extensions: [ext] });
      expect([c.usable, c.bufferFormat()]).toEqual([true, 'RGBA16F']);
      expect(log.calls.filter((x) => x[0] === 'texImage2D').at(-1)).toEqual(['texImage2D', 'TEXTURE_2D', 0, 'RGBA16F', 64, 64, 0, 'RGBA', 'HALF_FLOAT', null]);
    }
  });
  it('ohne die Erweiterung mit 8 Bit, sRGB-kodiert', () => {
    const { c, log } = setup(true);
    expect([c.usable, c.bufferFormat()]).toEqual([true, 'SRGB8_ALPHA8']);
    expect(log.formats()).toEqual(['SRGB8_ALPHA8', 'SRGB8_ALPHA8']); // Hintergrundkopie und Hauptziel
    c.render([layer({ blend: 1 }), layer({ group: 'g' })], { g: { blend: 2, opacity: 0.5 } });
    expect(new Set(log.formats())).toEqual(new Set(['SRGB8_ALPHA8', 'RGBA8'])); // RGBA8 ist nur das hochgeladene Bild
    expect(c.bufferFormat()).toBe('SRGB8_ALPHA8');
  });
  it('ebenso, wenn der Treiber die Erweiterung meldet, aber nicht hinein zeichnen kann', () => {
    const { c } = setup(true, { extensions: FLOAT, incomplete: ['RGBA16F'] });
    expect([c.usable, c.bufferFormat()]).toEqual([true, 'SRGB8_ALPHA8']);
    expect(rendersFloat(fakeGl({ extensions: FLOAT, incomplete: ['RGBA16F'] }).gl)).toBe(false);
    expect(rendersFloat(fakeGl({ extensions: FLOAT }).gl)).toBe(true);
    expect(rendersFloat(fakeGl().gl)).toBe(false);
  });
  it('ohne WebGL2 ist der Compositor nicht brauchbar (Canvas 2D übernimmt)', () => {
    vi.stubGlobal('OffscreenCanvas', fakeCanvas(null));
    expect(new GlCompositor(64, 64, true).usable).toBe(false);
  });
});

describe('Ablauf', () => {
  it('sRGB: RGBA8, kein Umrechnen, Ergebnis per Blit wie bisher', () => {
    const { c, log, fresh } = setup(false, { extensions: FLOAT });
    expect(log.names()).not.toContain('getExtension');
    expect(new Set(log.formats())).toEqual(new Set(['RGBA8']));
    fresh();
    c.render([layer()]);
    expect(log.formats()).toEqual(['RGBA8']);
    expect(log.names().filter((n) => n === 'drawArrays' || n === 'blitFramebuffer')).toEqual(['drawArrays', 'blitFramebuffer']);
    expect(log.names()).not.toContain('createProgram');
  });
  it('Linear-Light: Bild einmal umrechnen, mischen, am Schluss kodieren statt kopieren', () => {
    const { c, log, fresh } = setup(true, { extensions: FLOAT });
    fresh();
    c.render([layer()]);
    expect(log.names().filter((n) => n === 'drawArrays' || n === 'blitFramebuffer')).toEqual(['drawArrays', 'drawArrays', 'drawArrays']); // umrechnen, Ebene, kodieren
    const targets = log.calls.filter((x) => x[0] === 'bindFramebuffer').map((x) => x[2]?.id ?? null);
    expect(targets).toEqual([targets[0], expect.any(Number), targets[0], null]); // Hauptziel, Umrechnung, zurück, Canvas
    fresh();
    c.render([layer()]);
    expect(log.names().filter((n) => n === 'drawArrays')).toHaveLength(2); // dasselbe Bild nicht nochmals umrechnen
    expect(log.formats()).toEqual([]);
  });
  it('neutral ohne Umweg: keine Farbkorrektur, und Punkt auf Punkt wird nicht gefiltert', () => {
    const { c, log, fresh } = setup(true, { extensions: FLOAT });
    const flag = (name: string, extra: Partial<GlLayer>) => {
      fresh();
      c.render([layer(extra)]);
      return log.calls.find((x) => x[0] === 'uniform1i' && x[1]?.name === name)![2];
    };
    const grade = (fx: Partial<GlLayer['fx']>) => flag('uGrade', { fx: { ...NEUTRAL_FX, ...fx } });
    expect([grade({}), grade({ blur: 0.5, vignette: 1 }), grade({ exposure: 1 }), grade({ tint: 0.1 })]).toEqual([0, 0, 1, 1]);
    const exact = (extra: Partial<GlLayer>) => flag('uExact', extra);
    expect([exact({}), exact({ cx: 40, cy: -7 }), exact({ rotation: 360 })]).toEqual([1, 1, 1]);
    expect([exact({ cx: 32.5 }), exact({ scale: 1.01 }), exact({ rotation: 90 }), exact({ w: 128 })]).toEqual([0, 0, 0, 0]);
    expect(exact({ cx: 32.4, snap: true })).toBe(1); // Text rastet aufs Pixelraster ein
  });
  it('Umschalten wirft die Quelltexturen weg und wechselt die Puffer, hin und zurück', () => {
    const { c, log, fresh } = setup(false, { extensions: FLOAT });
    c.render([layer()]);
    expect(c.textureCount()).toBe(1);
    fresh();
    c.configure(64, 64, false);
    expect(log.calls).toEqual([]);
    c.configure(64, 64, true);
    expect([c.textureCount(), c.bufferFormat()]).toEqual([0, 'RGBA16F']);
    c.render([layer()]);
    c.configure(64, 64, false);
    expect([c.textureCount(), c.bufferFormat()]).toEqual([0, 'RGBA8']);
    fresh();
    c.render([layer()]);
    expect(log.formats()).toEqual(['RGBA8']);
  });
});

it('der sRGB-Shader enthält nach dem Präprozessor nichts von Linear-Light', () => {
  const pre = (src: string, defined: boolean) => {
    const out: string[] = [];
    let skip = false;
    for (const l of src.split('\n')) {
      if (l.startsWith('#ifdef LINEAR')) skip = !defined;
      else if (l.startsWith('#else')) skip = defined;
      else if (l.startsWith('#endif')) skip = false;
      else if (!skip) out.push(l);
    }
    return out.join('\n');
  };
  expect(pre(FRAG, false)).not.toMatch(/toLinear|toSrgb|uGrade|uExact|texelFetch/);
  expect(pre(linear(FRAG), true)).toMatch(/toLinear/);
  expect(linear(FRAG).startsWith('#version 300 es\n#define LINEAR\n')).toBe(true);
});
