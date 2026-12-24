/**
 * Woraus ein Bild besteht, als Text: aus dem Mitschnitt des nachgebauten WebGL abgelesen (`composed`), geradewegs aus Ebenen und Gruppen
 * hergeleitet (`expected`) oder von Leinwänden, die sich ihren Inhalt merken (`paper`). Stimmen die Texte überein, stimmt die Reihenfolge.
 *
 * Ebene `7`, mit Mischmodus `7~2`, Einstellungsebene `*7`, Gruppe `(…)mischmodus/deckkraft`, Übergang `<ab|kommend>`, verschachtelte
 * Sequenz `[…]7`, vor dem Auflegen in Lichtmengen (`→L`) oder nach sRGB (`→S`) umgerechnet. Zahlen sind Deckkräfte in Tausendsteln.
 */
import { expect, vi } from 'vitest';
import { NEUTRAL_FX } from '../../model/color';
import { createProject } from '../../model/defaults';
import { groupPath } from '../../model/groups';
import { renderFrame } from '../compositor';
import { evaluateFrame } from '../evaluate';
import { GlCompositor, type GlGroup, type GlLayer } from '../gl/glCompositor';
import { fakeCanvas, fakeGl, type FakeGl } from './fakeGl';

export const PICTURE = {} as CanvasImageSource;
/** `n` ist zugleich die Deckkraft in Tausendsteln: daran erkennt man die Ebene in den Zeichenbefehlen */
export const layer = (n: number, extra: Partial<GlLayer> = {}): GlLayer => ({
  cx: 32, cy: 18, w: 64, h: 36, scale: 1, rotation: 0, opacity: n / 1000, blend: 0, fx: { ...NEUTRAL_FX }, lut: null, snap: false,
  source: { type: 'image', id: 'a', src: PICTURE, w: 64, h: 36 }, ...extra,
});
/** Ebene mit einer verschachtelten Sequenz */
export const nest = (n: number, layers: GlLayer[], extra: Partial<GlLayer> = {}, { w = 64, h = 36, linear = false, groups = {} as Record<string, GlGroup> } = {}): GlLayer =>
  layer(n, { source: { type: 'nested', w, h, linear, layers, groups }, ...extra });

export function setup(linear = false, extensions = ['EXT_color_buffer_float']) {
  const { gl, log } = fakeGl({ extensions });
  vi.stubGlobal('OffscreenCanvas', fakeCanvas(gl));
  const c = new GlCompositor(64, 36, linear);
  const draw = (layers: GlLayer[], groups: Record<string, GlGroup> = {}) => {
    log.draws.length = log.calls.length = log.cleared.length = 0;
    c.render(layers, groups);
    return composed(log);
  };
  return { c, log, draw };
}

export function composed(log: FakeGl): string {
  const content = new Map<object | null, string>();
  const [draws, cleared] = [[...log.draws], [...log.cleared]];
  let fbo: any = null;
  let unit = '';
  const bound: Record<string, any> = {};
  let view = '';
  let shown: string | undefined;
  for (const [name, a, b, c, d] of log.calls) {
    if (name === 'bindFramebuffer') {
      if (a !== 'DRAW_FRAMEBUFFER') fbo = b;
    } else if (name === 'viewport') view = `${c}x${d}`;
    else if (name === 'activeTexture') unit = a;
    else if (name === 'bindTexture' && a === 'TEXTURE_2D') bound[unit] = b;
    else if (name === 'copyTexSubImage2D') content.set(bound[unit], content.get(fbo.tex)!);
    else if (name === 'blitFramebuffer') shown = content.get(fbo.tex)!;
    else if (name === 'clear') content.set(cleared.shift()!, '');
    else if (name === 'drawArrays') {
      const draw = draws.shift()!;
      const u = draw.uniforms;
      const src = content.get(draw.from.uSrc);
      const { size, linear } = log.about(draw.to);
      expect(view, 'Zeichenfläche').toBe(size); // sonst wäre das Bild verzogen oder abgeschnitten
      if (draw.program === 'linearize') {
        if (src !== undefined) content.set(draw.to, `${src}→L`); // sonst: ein Medium wird hochgeladen
        continue;
      }
      if (draw.program === 'encodeAlpha') {
        content.set(draw.to, `${src}→S`);
        continue;
      }
      if (draw.program === 'encode') {
        shown = src;
        continue;
      }
      expect(u.uRes.join('x'), 'uRes').toBe(size);
      const under = content.get(draw.to)!;
      if (draw.program === 'transition') {
        const both = `<${content.get(draw.from.uFrom)}|${content.get(draw.from.uTo)}>`;
        content.set(draw.to, draw.blend ? `${under} ${both}`.trim() : both);
        continue;
      }
      expect(draw.linear, 'Shader und Puffer im selben Farbraum').toBe(linear);
      // Mischmodus und Einstellungsebene lesen den Hintergrund: Es muss der jetzige Stand des Ziels sein
      if (u.uBlend) expect(content.get(draw.from.uBack)).toBe(under);
      if (u.uForce) expect(src).toBe(under);
      const n = Math.round(u.uOpacity * 1000);
      const what = u.uForce ? `*${n}` : u.uFull ? `(${src})${u.uBlend}/${n}` : `${src === undefined ? '' : `[${src}]`}${n}${u.uBlend ? `~${u.uBlend}` : ''}`;
      content.set(draw.to, `${under} ${what}`.trim());
    }
  }
  return shown!;
}

/** Eine Ebene ohne Mischmodus; `linear` = Farbraum, in dem sie liegt */
function plain(L: GlLayer, linear: boolean): string {
  const n = `${Math.round(L.opacity * 1000)}`;
  if (L.source.type === 'backdrop') return `*${n}`;
  if (L.source.type !== 'nested') return n;
  const own = L.source.linear;
  return `[${expected(L.source.layers, L.source.groups, own)}${own === linear ? '' : linear ? '→L' : '→S'}]${n}`;
}
export function expected(layers: GlLayer[], groups: Record<string, GlGroup>, linear = false, depth = 0): string {
  const out: string[] = [];
  for (let i = 0; i < layers.length; ) {
    const L = layers[i];
    const g = groupPath(groups, L.group)[depth];
    let j = i + 1;
    if (g) {
      while (j < layers.length && groupPath(groups, layers[j].group)[depth] === g) j++;
      out.push(`(${expected(layers.slice(i, j), groups, linear, depth + 1)})${groups[g].blend}/${Math.round(groups[g].opacity * 1000)}`);
    } else if (L.run !== undefined) {
      while (j < layers.length && layers[j].run === L.run) j++;
      const both = `<${plain(L, linear)}|${plain(layers[j - 1], linear)}>`;
      out.push(L.blend ? `(${both})${L.blend}/1000` : both);
    } else out.push(`${plain(L, linear)}${L.blend ? `~${L.blend}` : ''}`);
    i = j;
  }
  return out.join(' ');
}

export const NO_MEDIA = { video: () => null, image: () => null };
/** 2D-Leinwand, die festhält, woraus ihr Bild besteht (`seen`); `made` = alle seither angelegten Zwischenleinwände */
export function paper() {
  const made: any[] = [];
  vi.stubGlobal('OffscreenCanvas', class {
    ctx: any;
    constructor(public width: number, public height: number) {
      made.push(this);
    }
    getContext(kind: string) {
      return kind === '2d' ? (this.ctx ??= sheet(this)) : null;
    }
  });
  const sheet = (canvas: object) => {
    const state = { canvas, seen: '', alpha: 1, mode: 'source-over', filter: 'none', saved: [] as [number, string][] };
    const put = (what: string) => void (state.seen = `${state.seen} ${what}`.trim());
    const does: Record<string, (...a: any[]) => unknown> = {
      save: () => void state.saved.push([state.alpha, state.mode]),
      restore: () => void ([state.alpha, state.mode] = state.saved.pop()!),
      clearRect: () => void (state.seen = ''),
      fillRect: () => state.mode === 'destination-out' && put(`-${state.alpha}`),
      fillText: (t: string) => put(t),
      drawImage: (c: any) => put(`(${c.ctx.seen})${state.mode}/${state.alpha}`),
      measureText: () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    };
    return new Proxy(state as any, {
      get: (t, k: string) => (k in t ? t[k] : (does[k] ?? (() => undefined))),
      set: (t, k: string, v) => ((t[k === 'globalAlpha' ? 'alpha' : k === 'globalCompositeOperation' ? 'mode' : k === 'seen' ? k : '_'] = v), true),
    });
  };
  const ctx = sheet({ width: 64, height: 36 }) as CanvasRenderingContext2D & { seen: string };
  renderFrame(ctx, 64, 36, evaluateFrame(createProject(), 0), NO_MEDIA); // was von einem früheren Test liegt, wird frei
  return { ctx, made };
}
