/** Gruppen in Gruppen: Reihenfolge der Durchgänge und Puffer in WebGL, Canvas-Stapel in 2D */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NEUTRAL_FX } from '../../model/color';
import { createProject, makeTrack } from '../../model/defaults';
import { createAdjustmentClip, createTextClip, insertClip } from '../../model/ops';
import { groupPath } from '../../model/groups';
import { transitionLook } from '../../model/transitions';
import type { Project, TrackGroup } from '../../model/types';
import { lastBackend, renderFrame } from '../compositor';
import { evaluateFrame } from '../evaluate';
import { GlCompositor, STALE_FRAMES, type GlGroup, type GlLayer } from '../gl/glCompositor';
import { walkGroups } from '../nesting';
import { fake2d, fakeCanvas, fakeGl, type FakeGl } from './fakeGl';

afterEach(() => vi.unstubAllGlobals());

const PICTURE = {} as CanvasImageSource;
/** `n` ist zugleich die Deckkraft in Tausendsteln: daran erkennt man die Ebene in den Zeichenbefehlen */
const layer = (n: number, extra: Partial<GlLayer> = {}): GlLayer => ({
  cx: 32, cy: 18, w: 64, h: 36, scale: 1, rotation: 0, opacity: n / 1000, blend: 0, fx: { ...NEUTRAL_FX }, lut: null, snap: false,
  source: { type: 'image', id: 'a', src: PICTURE, w: 64, h: 36 }, ...extra,
});
function setup(linear = false, extensions = ['EXT_color_buffer_float']) {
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

/** Aus dem Mitschnitt ablesen, woraus das Bild am Ende besteht: Ebenen `7`, Einstellungsebenen `*7`, Gruppen `(…)mischmodus/deckkraft`, Übergänge `<ab|kommend>` */
function composed(log: FakeGl): string {
  const content = new Map<object | null, string>();
  const [draws, cleared] = [[...log.draws], [...log.cleared]];
  let fbo: any = null;
  let unit = '';
  const bound: Record<string, any> = {};
  let shown: string | undefined;
  for (const [name, a, b] of log.calls) {
    if (name === 'bindFramebuffer') {
      if (a !== 'DRAW_FRAMEBUFFER') fbo = b;
    } else if (name === 'activeTexture') unit = a;
    else if (name === 'bindTexture' && a === 'TEXTURE_2D') bound[unit] = b;
    else if (name === 'copyTexSubImage2D') content.set(bound[unit], content.get(fbo.tex)!);
    else if (name === 'blitFramebuffer') shown = content.get(fbo.tex)!;
    else if (name === 'clear') content.set(cleared.shift()!, '');
    else if (name === 'drawArrays') {
      const d = draws.shift()!;
      const u = d.uniforms;
      if (d.program === 'linearize') continue;
      if (d.program === 'encode') {
        shown = content.get(d.from.uSrc);
        continue;
      }
      const under = content.get(d.to)!;
      if (d.program === 'transition') {
        const both = `<${content.get(d.from.uFrom)}|${content.get(d.from.uTo)}>`;
        content.set(d.to, d.blend ? `${under} ${both}`.trim() : both);
        continue;
      }
      // Mischmodus und Einstellungsebene lesen den Hintergrund: Es muss der jetzige Stand des Ziels sein
      if (u.uBlend) expect(content.get(d.from.uBack)).toBe(under);
      if (u.uForce) expect(content.get(d.from.uSrc)).toBe(under);
      const n = Math.round(u.uOpacity * 1000);
      const what = u.uForce ? `*${n}` : u.uFull ? `(${content.get(d.from.uSrc)})${u.uBlend}/${n}` : `${n}${u.uBlend ? `~${u.uBlend}` : ''}`;
      content.set(d.to, `${under} ${what}`.trim());
    }
  }
  return shown!;
}
/** dasselbe, geradewegs aus den Gruppen hergeleitet */
function expected(layers: GlLayer[], groups: Record<string, GlGroup>, depth = 0): string {
  const out: string[] = [];
  for (let i = 0; i < layers.length; ) {
    const L = layers[i];
    const g = groupPath(groups, L.group)[depth];
    let j = i + 1;
    if (g) {
      while (j < layers.length && groupPath(groups, layers[j].group)[depth] === g) j++;
      out.push(`(${expected(layers.slice(i, j), groups, depth + 1)})${groups[g].blend}/${Math.round(groups[g].opacity * 1000)}`);
    } else if (L.run !== undefined) {
      while (j < layers.length && layers[j].run === L.run) j++;
      const both = `<${Math.round(L.opacity * 1000)}|${Math.round(layers[j - 1].opacity * 1000)}>`;
      out.push(L.blend ? `(${both})${L.blend}/1000` : both);
    } else out.push(L.source.type === 'backdrop' ? `*${Math.round(L.opacity * 1000)}` : `${Math.round(L.opacity * 1000)}${L.blend ? `~${L.blend}` : ''}`);
    i = j;
  }
  return out.join(' ');
}

describe('Reihenfolge', () => {
  it('öffnet aussen zuerst, schliesst innen zuerst, lässt Gemeinsames offen', () => {
    const groups: Record<string, { n: string; parentGroupId?: string }> = { X: { n: 'X' }, Y: { n: 'Y', parentGroupId: 'X' }, Z: { n: 'Z', parentGroupId: 'X' }, W: { n: 'W', parentGroupId: 'Z' } };
    const log: string[] = [];
    walkGroups([undefined, 'Y', 'Y', 'X', 'W', 'fehlt', undefined, 'W'], groups, { open: (g) => log.push(`+${g.n}`), draw: (i, j) => log.push(`${i}-${j}`), close: (g) => log.push(`-${g.n}`) });
    expect(log.join(' ')).toBe('0-1 +X +Y 1-3 -Y 3-4 +Z +W 4-5 -W -Z -X 5-6 6-7 +X +Z +W 7-8 -W -Z -X');
  });
  it('ohne Ebenen und ohne Gruppen geschieht nichts Unnötiges', () => {
    const log: string[] = [];
    const visit = { open: () => log.push('+'), draw: (i: number, j: number) => log.push(`${i}-${j}`), close: () => log.push('-') };
    walkGroups([], {}, visit);
    walkGroups([undefined, undefined], undefined, visit);
    expect(log).toEqual(['0-2']);
  });
});

describe('WebGL', () => {
  const GROUPS: Record<string, GlGroup> = { X: { blend: 1, opacity: 0.8 }, Y: { blend: 2, opacity: 0.6, parentGroupId: 'X' }, Z: { blend: 0, opacity: 0.4, parentGroupId: 'Y' } };
  it('innere Gruppen liegen mit ihrem eigenen Mischmodus in der äusseren, erst diese auf dem Bild', () => {
    const { c, draw } = setup();
    expect(draw([layer(1), layer(2, { group: 'X' }), layer(3, { group: 'Y' }), layer(4, { group: 'Z', blend: 3 }), layer(5, { group: 'Y' }), layer(6, { group: 'X' }), layer(7)], GROUPS))
      .toBe('1 (2 (3 (4~3)0/400 5)2/600 6)1/800 7');
    expect(c.poolSize()).toBe(3);
  });
  it('eine Einstellungsebene sieht nur, was in ihrer Gruppe unter ihr liegt, samt fertigen Untergruppen', () => {
    const { draw } = setup();
    const adjust = (n: number, group?: string) => layer(n, { group, source: { type: 'backdrop' } });
    expect(draw([layer(1), layer(2, { group: 'Y' }), adjust(3, 'Y'), adjust(4, 'X'), adjust(5)], GROUPS)).toBe('1 ((2 *3)2/600 *4)1/800 *5');
  });
  it('GPU-Übergang in einer Untergruppe, danach geht es in deren Puffer weiter', () => {
    const { draw } = setup();
    const transition = transitionLook('wipeLeft', 0.4);
    expect(draw([layer(1, { group: 'X' }), layer(2, { group: 'Z', run: 0 }), layer(3, { group: 'Z', run: 0, transition }), layer(4, { group: 'Z' })], GROUPS)).toBe('(1 ((<2|3> 4)0/400)2/600)1/800');
    expect(draw([layer(2, { group: 'Y', run: 0, blend: 4 }), layer(3, { group: 'Y', run: 0, blend: 4, transition })], GROUPS)).toBe('(((<2|3>)4/1000)2/600)1/800');
  });
  it('Geschwister teilen sich den Puffer, jedes beginnt leer', () => {
    const { c, draw } = setup();
    const groups = { X: { blend: 0, opacity: 1 }, Y: { blend: 1, opacity: 1, parentGroupId: 'X' }, Z: { blend: 2, opacity: 1, parentGroupId: 'X' }, W: { blend: 3, opacity: 1 } };
    expect(draw([layer(1, { group: 'Y' }), layer(2, { group: 'Z' }), layer(3, { group: 'W' })], groups)).toBe('((1)1/1000 (2)2/1000)0/1000 (3)3/1000');
    expect(c.poolSize()).toBe(2);
  });
  it('beliebige Verschachtelungen, auch mit Linear-Light und 8 Bit, ohne Rückkopplung', () => {
    let seed = 5;
    const int = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % 65536 % n;
    for (const [linear, ext] of [[false, []], [true, ['EXT_color_buffer_float']], [true, []]] as [boolean, string[]][]) {
      const { c, draw } = setup(linear, ext);
      expect(c.bufferFormat()).toBe(linear ? (ext.length ? 'RGBA16F' : 'SRGB8_ALPHA8') : 'RGBA8');
      for (let round = 0; round < 120; round++) {
        const groups: Record<string, GlGroup> = {};
        const names = 'ABCDEF'.slice(0, 1 + int(6));
        [...names].forEach((n, i) => (groups[n] = { blend: int(3), opacity: (1 + int(9)) / 10, ...(i && int(3) ? { parentGroupId: names[int(i)] } : {}) }));
        // Ebenen in der Reihenfolge eines Baumdurchlaufs: So liegt jede Gruppe zusammen
        const layers: GlLayer[] = [];
        let n = 0;
        const add = (group?: string) => {
          for (let k = int(3); k >= 0; k--) {
            const blend = int(3) ? 0 : 1 + int(4);
            if (int(6) === 0) {
              const run = layers.length;
              layers.push(layer(++n, { group, blend, run }), layer(++n, { group, blend, run, transition: transitionLook('wipeRight', 0.5) }));
            } else layers.push(layer(++n, { group, blend, ...(int(5) === 0 ? { source: { type: 'backdrop' }, blend: 0 } : {}) }));
          }
          for (const child of names) if (groups[child].parentGroupId === group) {
            add(child);
            if (int(2)) layers.push(layer(++n, { group }));
          }
        };
        add();
        expect(draw(layers, groups), `Runde ${round}`).toBe(expected(layers, groups));
      }
      // Tiefe des Baums + 3 für einen Übergang mit Mischmodus: mehr wird nie zugleich gebraucht
      expect(c.poolSize()).toBeLessThanOrEqual(6 + 3);
    }
  });
  it('Puffer entstehen bei Bedarf, werden wiederverwendet und nach einer Weile frei', () => {
    const { c, log, draw } = setup();
    const made = () => log.names().filter((n) => n === 'createFramebuffer').length;
    const deep = [layer(1, { group: 'Z' })];
    draw([layer(1)]);
    expect([made(), c.poolSize()]).toEqual([0, 0]);
    draw(deep, GROUPS);
    expect([made(), c.poolSize()]).toEqual([3, 3]);
    draw(deep, GROUPS);
    expect(made()).toBe(0);
    // nur noch die äusserste Gruppe: Zwei Puffer werden frei, einer bleibt in Gebrauch
    for (let i = 0; i <= STALE_FRAMES; i++) draw([layer(1, { group: 'X' })], GROUPS);
    expect(c.poolSize()).toBe(1);
    c.configure(32, 18, false);
    expect(c.poolSize()).toBe(0); // andere Grösse: alles neu
    expect(draw(deep, GROUPS)).toBe('(((1)0/400)2/600)1/800');
  });
  it('nach einem Abbruch mitten im Bild sind alle Puffer wieder zu haben', () => {
    const { c, draw } = setup();
    const bad = { type: 'image', id: 'gross', src: PICTURE, w: 9999, h: 9999 } as const; // grösser als MAX_TEXTURE_SIZE
    for (let i = 0; i < 3; i++) expect(() => draw([layer(1, { group: 'Z' }), layer(2, { group: 'Z', source: bad })], GROUPS)).toThrow('MAX_TEXTURE_SIZE');
    expect(draw([layer(1, { group: 'Z' })], GROUPS)).toBe('(((1)0/400)2/600)1/800');
    expect(c.poolSize()).toBe(3);
  });
});

/** Projekt mit einem Titel je Spur (oben → unten) */
function project(groups: TrackGroup[], where: string): Project {
  const p = createProject({ width: 64, height: 36 });
  p.tracks = [...where].map((g, i) => ({ ...makeTrack('graphic', `S${i}`), ...(g === '.' ? {} : { groupId: g }) }));
  p.groups = Object.fromEntries(groups.map((g) => [g.id, g]));
  p.tracks.forEach((t, i) => {
    const c = createTextClip(t.id, p.fps);
    c.text = { ...c.text, text: `T${i}` };
    insertClip(p, c, 0);
  });
  return p;
}
const group = (id: string, parentGroupId?: string, extra: Partial<TrackGroup> = {}): TrackGroup => ({ id, name: id, isolated: true, ...extra, ...(parentGroupId ? { parentGroupId } : {}) });

describe('Canvas 2D', () => {
  /** Leinwand, die festhält, woraus ihr Bild besteht */
  function paper() {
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
    renderFrame(ctx, 64, 36, evaluateFrame(createProject(), 0), media); // was von einem früheren Test liegt, wird frei
    return { ctx, made };
  }
  const media = { video: () => null, image: () => null };
  it('innere Gruppen vor äusseren, mit eigenem Mischmodus und eigener Deckkraft', () => {
    const p = project([group('X', undefined, { blend: 'multiply', opacity: 0.8 }), group('Y', 'X', { blend: 'screen', opacity: 0.5 })], '.XYX.');
    const { ctx, made } = paper();
    renderFrame(ctx, 64, 36, evaluateFrame(p, 0), media); // kein WebGL2: Canvas 2D springt ein
    expect(lastBackend).toBe('2d');
    expect(ctx.seen).toBe('T4 (T3 (T2)screen/0.5 T1)multiply/0.8 T0');
    expect(made.filter((c) => c.ctx)).toHaveLength(2);
    // beim nächsten Bild dieselben beiden Leinwände, wieder leer
    ctx.seen = '';
    renderFrame(ctx, 64, 36, evaluateFrame(p, 1), media);
    expect(ctx.seen).toBe('T4 (T3 (T2)screen/0.5 T1)multiply/0.8 T0');
    expect(made.filter((c) => c.ctx)).toHaveLength(2);
    // ohne Gruppen werden sie frei, danach entstehen neue
    renderFrame(ctx, 64, 36, evaluateFrame({ ...p, groups: {}, tracks: p.tracks.map((t) => ({ ...t, groupId: undefined })) }, 0), media);
    ctx.seen = '';
    renderFrame(ctx, 64, 36, evaluateFrame(p, 0), media);
    expect(ctx.seen).toBe('T4 (T3 (T2)screen/0.5 T1)multiply/0.8 T0');
    expect(made.filter((c) => c.ctx)).toHaveLength(4);
  });
  it('eine Einstellungsebene in einer Gruppe ersetzt anteilig, was unter ihr liegt; auf dem Hauptbild wird wie bisher darübergezeichnet', () => {
    const p = project([group('X')], '.XX.');
    const over = (i: number, opacity: number) => {
      const adj = createAdjustmentClip(p.tracks[i].id, p.fps);
      delete p.clips[Object.values(p.clips).find((c) => c.trackId === p.tracks[i].id)!.id];
      Object.assign(adj, { fx: { exposure: 1 }, transform: { ...adj.transform, opacity } });
      insertClip(p, adj, 0);
    };
    over(1, 0.6);
    over(0, 0.4);
    const { ctx, made } = paper();
    (ctx.canvas as any).ctx = ctx;
    renderFrame(ctx, 64, 36, evaluateFrame(p, 0), media);
    const inner = 'T2 -0.6 ((T2)source-over/0.6)lighter/1'; // 40 % des alten Bildes und 60 % des geänderten
    expect(ctx.seen).toBe(`T3 (${inner})source-over/1 (T3 (${inner})source-over/1)source-over/0.4`);
    expect(made.filter((c) => c.ctx)).toHaveLength(2);
  });
  it('vier Ebenen tief, Geschwister auf derselben Leinwand nacheinander', () => {
    const p = project([group('A'), group('B', 'A'), group('C', 'B'), group('D', 'C'), group('E', 'A')], 'DCEEBA');
    p.tracks = [p.tracks[2], p.tracks[3], p.tracks[0], p.tracks[1], p.tracks[4], p.tracks[5]];
    const { ctx, made } = paper();
    renderFrame(ctx, 64, 36, evaluateFrame(p, 0), media);
    const plain = 'source-over/1';
    expect(ctx.seen).toBe(`(T5 (T4 (T1 (T0)${plain})${plain})${plain} (T3 T2)${plain})${plain}`);
    expect(made).toHaveLength(4);
  });
  it('kleinere Vorschau und Export wechseln sich ab: jede Grösse bekommt passende Leinwände', () => {
    const p = project([group('X', undefined, { opacity: 0.5 })], 'X');
    const { made } = paper();
    for (const w of [64, 32, 64]) {
      const ctx = fake2d();
      (ctx as any).canvas = undefined;
      renderFrame(new Proxy({ canvas: { width: w, height: w / 2 } } as any, { get: (t, k) => (k in t ? t[k] : () => ({ width: 1 })), set: () => true }), 64, 36, evaluateFrame(p, 0), media, w / 64);
    }
    expect(made.filter((c) => c.ctx).map((c) => c.width)).toEqual([64, 32, 64]);
  });
});
