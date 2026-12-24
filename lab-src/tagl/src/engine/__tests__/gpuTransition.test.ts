/** GPU-Übergang im WebGL-Compositor (Reihenfolge der Durchgänge, Puffer) und sein Ersatz auf Canvas 2D */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NEUTRAL_FX } from '../../model/color';
import { createProject } from '../../model/defaults';
import { createTextClip, insertClip, setTransition } from '../../model/ops';
import { GPU_TRANSITIONS, transitionLook, type CutTransition } from '../../model/transitions';
import { lastBackend, lastFallback, renderFrame } from '../compositor';
import { evaluateFrame } from '../evaluate';
import { GlCompositor, STALE_FRAMES, type GlLayer } from '../gl/glCompositor';
import { fake2d, fakeCanvas, fakeGl } from './fakeGl';

const PICTURES = Object.fromEntries(['a', 'b', 'c'].map((id) => [id, { id } as unknown as CanvasImageSource]));
const layer = (id: string, extra: Partial<GlLayer> = {}): GlLayer => ({
  cx: 32, cy: 18, w: 64, h: 36, scale: 1, rotation: 0, opacity: 1, blend: 0, fx: { ...NEUTRAL_FX }, lut: null, snap: false,
  source: { type: 'image', id, src: PICTURES[id], w: 64, h: 36 }, ...extra,
});
const look = transitionLook('zoom', 0.4);
function setup(linear = false) {
  const { gl, log } = fakeGl({ extensions: ['EXT_color_buffer_float'] });
  vi.stubGlobal('OffscreenCanvas', fakeCanvas(gl));
  const c = new GlCompositor(64, 36, linear);
  /** ein Bild zeichnen; Rückgabe: Durchgänge ohne die einmaligen Umrechnungen */
  const draw = (layers: GlLayer[], groups = {}) => {
    log.draws.length = log.calls.length = log.cleared.length = 0;
    c.render(layers, groups);
    return log.draws.filter((d) => d.program !== 'linearize');
  };
  return { c, log, draw };
}
afterEach(() => vi.unstubAllGlobals());

describe('WebGL', () => {
  it('beide Seiten in eigene Puffer, dann ein Durchgang aufs Ziel', () => {
    const { log, draw } = setup();
    const [a, b, t, ...more] = draw([layer('a', { run: 0, opacity: 0.5 }), layer('b', { run: 0, transition: look })]);
    expect(more).toEqual([]);
    expect([a.program, b.program, t.program]).toEqual(['layer', 'layer', 'transition']);
    expect(a.to).not.toBe(b.to);
    expect(t.from).toEqual({ uFrom: a.to, uTo: b.to });
    expect(new Set([a.to, b.to, t.to]).size).toBe(3);
    expect([a.uniforms.uOpacity, b.uniforms.uOpacity]).toEqual([0.5, 1]);
    expect(t.blend).toBe(true); // liegt über dem, was schon da ist
    expect(t.uniforms).toMatchObject({ uMix: look.mix, uWipe: 0, uZoom: look.zoom, uStreak: look.streak, uBlurPx: 0, uRes: [64, 36] });
    expect(log.names().filter((n) => n === 'generateMipmap')).toHaveLength(2);
    expect(log.cleared).toEqual([t.to, a.to, b.to]); // nichts vom vorigen Bild bleibt in den Seiten
  });
  it('was darunter liegt, bleibt unberührt, was darüber liegt, kommt danach', () => {
    const { draw } = setup();
    const [under, a, b, t, over] = draw([layer('c'), layer('a', { run: 0 }), layer('b', { run: 0, transition: look }), layer('c', { opacity: 0.3 })]);
    expect([under.to, over.to]).toEqual([t.to, t.to]);
    expect([a.to, b.to]).not.toContain(t.to);
    expect(over.program).toBe('layer');
  });
  it('mit Mischmodus: erst mischen, dann als Ganzes gegen den Hintergrund rechnen', () => {
    const { draw } = setup();
    const [a, b, t, whole] = draw([layer('a', { run: 0, blend: 2 }), layer('b', { run: 0, blend: 2, transition: look })]);
    expect([a.uniforms.uBlend, b.uniforms.uBlend]).toEqual([0, 0]);
    expect(t.blend).toBe(false); // ersetzt den alten Inhalt des Puffers
    expect([whole.program, whole.from.uSrc, whole.uniforms.uBlend, whole.uniforms.uFull]).toEqual(['layer', t.to, 2, 1]);
    expect(new Set([a.to, b.to, t.to, whole.to]).size).toBe(4);
  });
  it('zwei überlappende Übergänge: das Ergebnis des ersten ist die abgehende Seite des zweiten', () => {
    const { draw } = setup();
    const second = transitionLook('wipeLeft', 0.2);
    const [a, b, t1, c, t2] = draw([layer('a', { run: 0 }), layer('b', { run: 0, transition: look }), layer('c', { run: 0, transition: second })]);
    expect(t1.from).toEqual({ uFrom: a.to, uTo: b.to });
    expect(t2.from).toEqual({ uFrom: t1.to, uTo: c.to });
    expect(t2.uniforms).toMatchObject({ uMix: second.mix, uWipe: 1 });
    expect([t1.blend, t2.blend]).toEqual([false, true]);
  });
  it('eine Überblendung nach einem GPU-Übergang liegt auf dessen Ergebnis', () => {
    const { draw } = setup();
    const [, , t, c, whole] = draw([layer('a', { run: 0 }), layer('b', { run: 0, transition: look }), layer('c', { run: 0, opacity: 0.4 })]);
    expect(c.to).toBe(t.to);
    expect(whole.from.uSrc).toBe(t.to);
  });
  it('kommende Seite ohne Bild: die alte weicht trotzdem', () => {
    const { draw } = setup();
    const d = draw([layer('a', { run: 0 }), layer('b', { run: 0, transition: look, source: { type: 'none' } })]);
    expect(d.map((x) => x.program)).toEqual(['layer', 'transition']);
  });
  it('in isolierten Gruppen zuerst in deren Puffer', () => {
    const { draw } = setup();
    const [, , t, group] = draw([layer('a', { run: 0, group: 'g' }), layer('b', { run: 0, group: 'g', transition: look })], { g: { blend: 1, opacity: 0.5 } });
    expect(group.from.uSrc).toBe(t.to);
    expect(group.uniforms).toMatchObject({ uBlend: 1, uOpacity: 0.5 });
  });
  it('Unschärfe: zuerst mischen, dann ein einziges Bild weichzeichnen', () => {
    const { draw } = setup();
    const soft = transitionLook('blurDissolve', 0.3);
    for (const blend of [0, 4]) {
      const [a, b, mixed, blurred, ...rest] = draw([layer('a', { run: 0, blend }), layer('b', { run: 0, blend, transition: soft })]);
      expect(mixed.from).toEqual({ uFrom: a.to, uTo: b.to });
      expect([mixed.uniforms.uMix, mixed.uniforms.uBlurPx, mixed.blend]).toEqual([soft.mix, 0, false]);
      expect(blurred.from.uFrom).toBe(mixed.to);
      expect([blurred.uniforms.uMix, blurred.uniforms.uBlurPx, blurred.blend]).toEqual([0, soft.blur * 36, !blend]);
      expect(rest.map((d) => d.from.uSrc)).toEqual(blend ? [blurred.to] : []);
    }
  });
  it('Mipmaps nur für die Bilder, die weichgezeichnet werden und zu sehen sind', () => {
    const { log, draw } = setup();
    const mips = (t: number) => GPU_TRANSITIONS.map((k) => (draw([layer('a', { run: 0 }), layer('b', { run: 0, transition: transitionLook(k, t) })]), log.names().filter((n) => n === 'generateMipmap').length));
    expect([mips(0.5), mips(0.2), mips(0.8)]).toEqual([[0, 0, 2, 1], [0, 0, 1, 1], [0, 0, 1, 1]]);
    // der Filter der weichgezeichneten Textur darf danach nicht mehr zurückgestellt werden
    const i = log.names().lastIndexOf('generateMipmap');
    expect(log.calls.slice(i).filter((c) => c[2] === 'TEXTURE_MIN_FILTER').map((c) => c[3])).toEqual(['LINEAR_MIPMAP_LINEAR', 'LINEAR']);
    expect(log.calls.slice(i).filter((c) => c[0] === 'bindTexture')[0][2]).not.toBe(log.calls.slice(0, i).filter((c) => c[0] === 'bindTexture').at(-1)![2]);
  });
  it('viele Bilder hintereinander, sRGB und Linear-Light: nie ist das Ziel zugleich Quelle', () => {
    for (const linear of [false, true]) {
      const { draw } = setup(linear);
      for (let i = 0; i < 12; i++) {
        const t = transitionLook(GPU_TRANSITIONS[i % 4], (i + 0.5) / 12);
        const blend = i % 3 === 2 ? 3 : 0;
        const group = i % 5 === 4 ? 'g' : undefined;
        // der nachgebaute Kontext wirft bei einer Rückkopplung
        draw([layer('c'), layer('a', { run: 0, blend, group }), layer('b', { run: 0, blend, group, transition: t }), layer('c', { run: 0, blend, group, transition: t }), layer('a', { run: 1, blend: 1 }), layer('b', { run: 1, blend: 1, transition: t })], { g: { blend: 1, opacity: 1 } });
      }
    }
  });
  it('die Puffer werden nach einer Weile wieder frei', () => {
    const { log, draw } = setup();
    draw([layer('a', { run: 0 }), layer('b', { run: 0, transition: look })]);
    const targets = () => log.names().filter((n) => n === 'deleteFramebuffer').length;
    let freed = 0;
    for (let i = 0; i <= STALE_FRAMES; i++) {
      draw([layer('a')]);
      freed += targets();
    }
    expect(freed).toBe(2);
    expect(draw([layer('a', { run: 0 }), layer('b', { run: 0, transition: look })])).toHaveLength(3); // und bei Bedarf neu
  });
});

it('Vorbereiten übersetzt den Shader einmal, danach kostet es nichts', () => {
  const { c, log } = setup();
  const compiled = () => log.names().filter((n) => n === 'linkProgram').length;
  c.warm();
  expect([compiled(), log.draws.map((d) => d.program)]).toEqual([2, ['transition']]);
  c.warm();
  expect([compiled(), log.draws.length]).toEqual([2, 1]);
  c.render([layer('a', { run: 0 }), layer('b', { run: 0, transition: look })]);
  expect(compiled()).toBe(2);
});

describe('Bild eines Projekts', () => {
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => fake2d() }) });
  let scope = 0;
  function project(kind: CutTransition, change?: (a: any, b: any) => void) {
    const p = createProject({ width: 64, height: 36 });
    for (const id of ['a', 'b']) p.assets[id] = { id, kind: 'image', name: id, duration: 0, width: 64, height: 36 } as any;
    const t = p.tracks.find((x) => x.kind === 'graphic')!.id;
    const clips = ['a', 'b'].map((assetId, i) => insertClip(p, { ...createTextClip(t, p.fps), id: `clip-${assetId}`, kind: 'image', assetId, duration: 50 } as any, i * 50));
    change?.(clips[0], clips[1]);
    expect(setTransition(p, clips[1].id, 'in', { kind, duration: 20 })).toBe(true);
    return p;
  }
  /** Aufrufe auf dem 2D-Ziel beim Zeichnen eines Frames */
  const paint = (gl: WebGL2RenderingContext | null, p: ReturnType<typeof project>, frame: number, media: object = {}) => {
    vi.stubGlobal('OffscreenCanvas', fakeCanvas(gl));
    const log: unknown[][] = [];
    renderFrame(fake2d(log), 64, 36, evaluateFrame(p, frame), { glScope: `u${scope++}`, video: () => null, image: (id: string) => ({ src: PICTURES[id], w: 64, h: 36 }), ...media } as any);
    return log;
  };
  it('ohne WebGL2 Strich für Strich die Überblendung', () => {
    for (const kind of GPU_TRANSITIONS) for (const change of [undefined, (a: any, b: any) => { a.transform.opacity = 0.8; b.transform.opacity = 0.5; b.transform.scale = 0.5; }, (a: any, b: any) => void (a.blend = b.blend = 'screen')]) for (let f = 38; f < 62; f++) {
      const got = paint(null, project(kind, change), f);
      expect(lastBackend).toBe('2d');
      expect(lastFallback).toBe('permanent');
      expect(got).toEqual(paint(null, project('dissolve', change), f));
      if (!change && f === 44) expect(got.filter((c) => c[0] === 'globalAlpha').map((c) => c[1])).toEqual([1, 1, 4.5 / 20]);
    }
  });
  it('mit WebGL2 zeichnet er den Verlauf der Art', () => {
    for (const kind of GPU_TRANSITIONS) {
      const { gl, log } = fakeGl();
      paint(gl, project(kind), 44);
      expect([lastBackend, lastFallback]).toEqual(['gl', false]);
      const want = transitionLook(kind, 4.5 / 20);
      const passes = log.draws.filter((d) => d.program === 'transition');
      expect(passes[0].uniforms).toMatchObject({ uMix: want.mix, uWipe: want.wipe, uZoom: want.zoom, uStreak: want.streak });
      expect(passes.at(-1)!.uniforms.uBlurPx).toBe(want.blur * 36);
    }
  });
  it('SVG und Video kommen so in WebGL an wie in Canvas 2D, ältere Projekte bleiben beim bisherigen Weg', () => {
    const src = { id: 'svg', src: 'blob:x' };
    const el = { id: 'video' };
    const media = { image: () => ({ src, w: 16, h: 9, vector: true }), video: () => ({ w: 64, h: 36, ready: true, image: el, version: 1, draw() {} }) };
    /** Aufrufe, mit denen das Bild hochgeladen wird: Name, Quelle (oder Breite der Zwischenfläche) */
    const uploads = (change: (p: ReturnType<typeof project>) => void) => {
      const { gl, log } = fakeGl();
      const p = project('dissolve', (a, b) => { a.transform.scale = 3; Object.assign(b, { kind: 'video', srcIn: 0 }); });
      change(p);
      paint(gl, p, 10, media);
      paint(gl, p, 60, media);
      expect(lastBackend).toBe('gl');
      return log.calls.filter((c) => /^tex(Sub)?Image2D$/.test(c[0]) && typeof c.at(-1) === 'object' && c.at(-1)).map((c) => [c[0], c.at(-1).id ?? c.at(-1).width]);
    };
    const a = (p: ReturnType<typeof project>) => p.clips['clip-a'];
    const b = (p: ReturnType<typeof project>) => p.clips['clip-b'];
    // Effekte wie bisher: SVG in seiner eigenen Grösse, Video direkt
    expect(uploads((p) => void (a(p).blend = b(p).blend = 'screen'))).toEqual([['texImage2D', 'svg'], ['texImage2D', 'video']]);
    const exact = [['texImage2D', 48], ['texSubImage2D', 'video']]; // 16 × 3 Bildpunkte breit gerastert
    expect(uploads((p) => void setTransition(p, 'clip-b', 'in', { kind: 'zoom', duration: 20 }))).toEqual(exact);
    expect(uploads((p) => void (p.colorSpace = 'linear'))).toEqual(exact);
  });
  it('fehlt das Medium einer Seite, bleibt der Übergang', () => {
    for (const gone of ['a', 'b']) {
      const { gl, log } = fakeGl();
      paint(gl, project('wipeLeft'), 50, { image: (id: string) => (id === gone ? null : { src: PICTURES[id], w: 64, h: 36 }) });
      expect(log.draws.map((d) => d.program)).toEqual(['layer', 'transition']);
      expect(() => paint(null, project('wipeLeft'), 50, { image: (id: string) => (id === gone ? null : { src: PICTURES[id], w: 64, h: 36 }) })).not.toThrow();
    }
  });
});
