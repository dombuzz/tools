/** Canvas 2D springt für WebGL ein: Ist das Bild nur ein Ersatz, darf es weder im Cache noch stehen bleiben */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../../model/defaults';
import { createTextClip, insertClip } from '../../model/ops';
import * as compositor from '../compositor';
import { evaluateFrame } from '../evaluate';
import { onGlRestored } from '../gl/glCompositor';
import { fake2d, fakeCanvas, fakeGl } from './fakeGl';

vi.stubGlobal('document', { createElement: () => ({ getContext: fake2d }) });
let scope = 0;
/** Ein Bild mit Mischmodus oder Linear-Light zeichnen; `draw` gibt Weg und Ersatz zurück */
function setup(gl: WebGL2RenderingContext | null, change: (p: ReturnType<typeof createProject>) => void) {
  const Canvas = fakeCanvas(gl);
  vi.stubGlobal('OffscreenCanvas', Canvas);
  const p = createProject();
  p.assets.a = { id: 'a', kind: 'image', name: 'a.png', duration: 0, width: 64, height: 64 } as any;
  const c = insertClip(p, { ...createTextClip(p.tracks[0].id, p.fps), kind: 'image', assetId: 'a' } as any, 0);
  change(p);
  const media = { glScope: `t${scope++}`, video: () => null, image: () => ({ src: {} as CanvasImageSource, w: 64, h: 64 }) };
  const draw = () => {
    compositor.renderFrame(fake2d(), p.width, p.height, evaluateFrame(p, 0), media as any);
    return [compositor.lastBackend, compositor.lastFallback];
  };
  return { Canvas, draw, clip: c };
}
afterEach(() => vi.unstubAllGlobals());

describe('Ersatzbild von Canvas 2D', () => {
  it('nur, wenn das Bild WebGL gebraucht hätte', () => {
    const { gl } = fakeGl();
    expect(setup(gl, () => {}).draw()).toEqual(['2d', false]);
    expect(setup(gl, (p) => void (p.colorSpace = 'linear')).draw()).toEqual(['gl', false]);
    expect(setup(null, () => {}).draw()).toEqual(['2d', false]);
    expect(setup(null, (p) => void (p.colorSpace = 'linear')).draw()).toEqual(['2d', 'permanent']);
    expect(setup(null, (p) => void (Object.values(p.clips)[0].blend = 'screen')).draw()).toEqual(['2d', 'permanent']);
  });
  it('bei Kontextverlust vorübergehend; danach meldet sich der Compositor zurück', () => {
    const { gl, log } = fakeGl({ extensions: ['EXT_color_buffer_float'] });
    const { Canvas, draw } = setup(gl, (p) => void (p.colorSpace = 'linear'));
    expect(draw()).toEqual(['gl', false]);
    log.lost = true;
    Canvas.fire('webglcontextlost');
    expect(draw()).toEqual(['2d', 'temporary']);
    const back = vi.fn();
    onGlRestored.add(back);
    log.lost = false;
    Canvas.fire('webglcontextrestored');
    onGlRestored.delete(back);
    expect(back).toHaveBeenCalledOnce();
    expect(draw()).toEqual(['gl', false]);
  });
  it('wiederholte Fehler beim Zeichnen schalten WebGL ab', () => {
    const { gl, log } = fakeGl();
    const { draw } = setup(gl, (p) => void (p.colorSpace = 'linear'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    log.broken = true;
    expect([draw(), draw()]).toEqual([['2d', 'temporary'], ['2d', 'temporary']]);
    log.broken = false;
    expect(draw()).toEqual(['gl', false]); // ein Erfolg dazwischen zählt neu
    log.broken = true;
    expect([draw(), draw(), draw(), draw()].map((r) => r[1])).toEqual(['temporary', 'temporary', 'permanent', 'permanent']);
    log.broken = false;
    expect(draw()).toEqual(['2d', 'permanent']);
    expect(warn).toHaveBeenCalledTimes(5);
    warn.mockRestore();
  });
});
