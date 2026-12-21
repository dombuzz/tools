/**
 * WebGL2-Compositor. Zeichnet die Ebenen eines FrameState in ein eigenes Canvas (Offscreen oder DOM),
 * das der Aufrufer danach ins 2D-Ziel kopiert. Vorteile gegenüber Canvas 2D: Mischmodi, Farbkorrektur,
 * 3D-LUT und Filter in einem Durchgang.
 *
 * Ablauf je Ebene:  Quelle → Textur (nur bei neuem Bild) → Shader (Effekte + Mischung) → Framebuffer.
 *   normal:    Hardware-Blending (vormultipliziert: ONE, ONE_MINUS_SRC_ALPHA)
 *   sonst:     Hintergrund (Bounding-Box) per copyTexSubImage2D in `back` kopieren, Shader rechnet die Mischung.
 * Alpha: Texturen werden vormultipliziert hochgeladen; der Shader entpackt für Farbrechnung und packt wieder.
 */
import { BackendHealth } from '../backend';
import { blendIndex } from '../../model/color';
import { decodeLut } from '../../model/cube';
import type { LutAsset } from '../../model/types';
import { FRAG, VERT } from './shaders';

export type Raster2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface GlLayer {
  /** Mittelpunkt in Projekt-Pixeln, Ebenengrösse (vor Skalierung), Skalierung, Drehung in Grad */
  cx: number;
  cy: number;
  w: number;
  h: number;
  scale: number;
  rotation: number;
  opacity: number;
  blend: number;
  fx: { exposure: number; contrast: number; saturation: number; temperature: number; tint: number; lutIntensity: number; blur: number; vignette: number; sharpen: number };
  lut: LutAsset | null;
  source: GlSource;
  /** isolierte Gruppe (Schlüssel in `groups` von render) */
  group?: string;
  /** Text/Grafik: auf Pixelraster einrasten (Drehung 0) → scharf */
  snap: boolean;
}

export type GlSource =
  | { type: 'image'; id: string; src: CanvasImageSource; w: number; h: number; version?: string | number }
  | { type: 'video'; id: string; w: number; h: number; image?: CanvasImageSource; draw: (ctx: Raster2D, w: number, h: number) => void; version?: string | number }
  | { type: 'raster'; id: string; w: number; h: number; paint: (ctx: Raster2D) => void }
  /** Einstellungsebene: Quelle ist das bisherige Bild (Hintergrund) im aktuellen Ziel */
  | { type: 'backdrop' };

interface TexEntry {
  tex: WebGLTexture;
  w: number;
  h: number;
  /** letzter Frame, in dem die Textur benutzt wurde */
  used: number;
  version: string | number | object | undefined;
  mips: boolean;
  kind: 'image' | 'video' | 'raster';
}

const NEUTRAL_GL_FX = { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, lutIntensity: 1, blur: 0, vignette: 0, sharpen: 0 };

export const MAX_RASTER_TEXTURES = 32;
export const MAX_TEXTURE_BYTES = 384 * 1024 * 1024;
export const STALE_FRAMES = 240;

const mkCanvas = (w: number, h: number): HTMLCanvasElement | OffscreenCanvas => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

export class GlCompositor {
  readonly health = new BackendHealth();
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private gl: WebGL2RenderingContext | null = null;
  private prog: WebGLProgram | null = null;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private vbo: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private back: WebGLTexture | null = null;
  /** Hauptziel und Gruppenpuffer: Framebuffer mit RGBA8-Textur (Zeile 0 = unten) */
  private main: { fbo: WebGLFramebuffer; tex: WebGLTexture } | null = null;
  private groupBuf: { fbo: WebGLFramebuffer; tex: WebGLTexture } | null = null;
  private maxTex = 4096;
  private tex = new Map<string, TexEntry>();
  private luts = new Map<LutAsset, WebGLTexture>();
  private scratch: HTMLCanvasElement | OffscreenCanvas | null = null;
  private frameNo = 0;
  private bytes = 0;

  constructor(public W: number, public H: number) {
    this.canvas = mkCanvas(W, H);
    const c = this.canvas as any;
    c.addEventListener?.('webglcontextlost', (e: Event) => {
      e.preventDefault();
      this.health.onContextLost();
      this.releaseResources(false);
    });
    c.addEventListener?.('webglcontextrestored', () => {
      try {
        this.init();
        this.health.onContextRestored();
      } catch {
        this.health.markUnavailable();
      }
    });
    try {
      this.init();
      this.health.markAvailable();
    } catch {
      this.health.markUnavailable();
    }
  }

  /* ------------------------------------------------------------ Aufbau */

  private init() {
    const gl = (this.canvas as any).getContext('webgl2', {
      alpha: false, antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 nicht verfügbar');
    this.gl = gl;
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.bindAttribLocation(p, 1, 'aUv');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Programm: ' + gl.getProgramInfoLog(p));
    this.prog = p;
    this.u = {};
    for (const n of ['uRes', 'uSrcPx', 'uOpacity', 'uBlend', 'uExposure', 'uContrast', 'uSaturation', 'uTemperature', 'uTint', 'uLutMix', 'uLutSize', 'uBlurPx', 'uSharpen', 'uVignette', 'uFull', 'uForce', 'uSrc', 'uBack', 'uLut'])
      this.u[n] = gl.getUniformLocation(p, n);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, 16 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    this.makeBack();
  }

  private makeTarget(): { fbo: WebGLFramebuffer; tex: WebGLTexture } {
    const gl = this.gl!;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.W, this.H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Framebuffer unvollständig');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex };
  }

  private freeTarget(t: { fbo: WebGLFramebuffer; tex: WebGLTexture } | null) {
    if (!t || !this.gl || this.gl.isContextLost()) return;
    this.gl.deleteFramebuffer(t.fbo);
    this.gl.deleteTexture(t.tex);
  }

  /** Hintergrund-Kopie (RGBA) und Framebuffer neu anlegen (Start, Grössenänderung, nach Kontextwiederherstellung). */
  private makeBack() {
    const gl = this.gl!;
    if (this.back) gl.deleteTexture(this.back);
    this.back = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.back);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.W, this.H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.freeTarget(this.main);
    this.freeTarget(this.groupBuf);
    this.main = this.makeTarget();
    this.groupBuf = null; // erst bei Bedarf (Gruppen sind selten)
  }

  resize(W: number, H: number) {
    if (W === this.W && H === this.H) return;
    this.W = W;
    this.H = H;
    this.canvas.width = W;
    this.canvas.height = H;
    if (this.gl && !this.gl.isContextLost()) this.makeBack();
  }

  get usable() {
    return this.health.usable && !!this.gl && !this.gl.isContextLost();
  }

  /* ------------------------------------------------------------ Texturen */

  private scratchCtx(w: number, h: number): Raster2D {
    if (!this.scratch) this.scratch = mkCanvas(w, h);
    if (this.scratch.width !== w || this.scratch.height !== h) {
      this.scratch.width = w;
      this.scratch.height = h;
    }
    const ctx = (this.scratch as any).getContext('2d', { willReadFrequently: false }) as Raster2D;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return ctx;
  }

  private drop(key: string) {
    const e = this.tex.get(key);
    if (!e) return;
    this.gl?.deleteTexture(e.tex);
    this.bytes -= e.w * e.h * 4;
    this.tex.delete(key);
  }

  /** Liefert die Textur der Quelle; lädt nur hoch, wenn neu oder Bild geändert (`version`). */
  private textureFor(s: Exclude<GlSource, { type: 'backdrop' }>, kind: TexEntry['kind']): TexEntry {
    const gl = this.gl!;
    const key = `${kind}:${s.id}`;
    let e = this.tex.get(key);
    const ver: any = s.type === 'image' ? s.src : s.type === 'video' ? s.version : undefined;
    const hasVer = s.type === 'image' ? true : s.type === 'video' ? s.version !== undefined : true;
    if (e && (e.w !== s.w || e.h !== s.h)) {
      this.drop(key);
      e = undefined;
    }
    if (e && (s.type === 'raster' || (hasVer && e.version === ver))) {
      e.used = this.frameNo;
      return e;
    }
    if (s.w > this.maxTex || s.h > this.maxTex) throw new Error(`Quelle ${s.w}×${s.h} grösser als MAX_TEXTURE_SIZE`);
    const fresh = !e;
    if (!e) {
      const tex = gl.createTexture()!;
      e = { tex, w: s.w, h: s.h, used: this.frameNo, version: undefined, mips: false, kind };
      this.tex.set(key, e);
      this.bytes += s.w * s.h * 4;
    }
    gl.bindTexture(gl.TEXTURE_2D, e.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    let src: TexImageSource;
    if (s.type === 'image') src = s.src as TexImageSource;
    else if (s.type === 'video' && s.image) src = s.image as TexImageSource;
    else {
      const ctx = this.scratchCtx(s.w, s.h);
      if (s.type === 'video') s.draw(ctx, s.w, s.h);
      else s.paint(ctx);
      src = this.scratch as TexImageSource;
    }
    if (fresh) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    }
    e.version = ver;
    e.mips = false;
    e.used = this.frameNo;
    return e;
  }

  private lutTexture(a: LutAsset): WebGLTexture {
    const gl = this.gl!;
    let t = this.luts.get(a);
    if (t) return t;
    const lut = decodeLut(a);
    const bytes = new Uint8Array(lut.data.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(lut.data[i] * 255);
    t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, lut.size, lut.size, lut.size, 0, gl.RGB, gl.UNSIGNED_BYTE, bytes);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    // höchstens 4 LUTs im Speicher halten
    if (this.luts.size >= 4) {
      const [k, v] = this.luts.entries().next().value!;
      gl.deleteTexture(v);
      this.luts.delete(k);
    }
    this.luts.set(a, t);
    return t;
  }

  /** Alte/zu viele Texturen freigeben (am Frame-Ende). */
  private sweep() {
    let raster = 0;
    for (const [k, e] of this.tex) {
      if (this.frameNo - e.used > STALE_FRAMES) this.drop(k);
      else if (e.kind === 'raster') raster++;
    }
    const byAge = () => [...this.tex.entries()].filter(([, e]) => e.used < this.frameNo).sort((a, b) => a[1].used - b[1].used);
    if (raster > MAX_RASTER_TEXTURES) {
      for (const [k, e] of byAge()) {
        if (raster <= MAX_RASTER_TEXTURES) break;
        if (e.kind === 'raster') {
          this.drop(k);
          raster--;
        }
      }
    }
    if (this.bytes > MAX_TEXTURE_BYTES) {
      for (const [k] of byAge()) {
        if (this.bytes <= MAX_TEXTURE_BYTES) break;
        this.drop(k);
      }
    }
  }

  /* ------------------------------------------------------------ Zeichnen */

  /**
   * Zeichnet alle Ebenen. Ebenen mit `group` (aufeinanderfolgend, gleiche Gruppe) laufen zuerst in einen eigenen
   * transparenten Puffer und werden danach als Ganzes mit Gruppen-Mischmodus und -Deckkraft aufgelegt.
   * Wirft bei GL-Fehlern; der Aufrufer fällt dann auf Canvas 2D zurück.
   */
  render(layers: GlLayer[], groups: Record<string, { blend: number; opacity: number }> = {}) {
    const gl = this.gl;
    if (!gl || gl.isContextLost() || !this.prog || !this.main) throw new Error('WebGL-Kontext nicht verfügbar');
    this.frameNo++;
    const { W, H } = this;
    gl.viewport(0, 0, W, H);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.uniform2f(this.u.uRes, W, H);
    gl.uniform1i(this.u.uSrc, 0);
    gl.uniform1i(this.u.uBack, 1);
    gl.uniform1i(this.u.uLut, 2);
    const chk = (stage: string) => {
      if (!(globalThis as any).__nleGlDebug) return;
      const e = gl.getError();
      if (e !== gl.NO_ERROR) throw new Error(`WebGL-Fehler 0x${e.toString(16)} nach ${stage}`);
    };
    chk('Setup');

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.main.fbo);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    let i = 0;
    while (i < layers.length) {
      const g = layers[i].group;
      const def = g ? groups[g] : undefined;
      if (!g || !def) {
        this.drawLayer(layers[i], chk);
        i++;
        continue;
      }
      let j = i;
      while (j < layers.length && layers[j].group === g) j++;
      if (!this.groupBuf) this.groupBuf = this.makeTarget();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.groupBuf.fbo);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (let k = i; k < j; k++) this.drawLayer(layers[k], chk);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.main.fbo);
      this.drawGroup(this.groupBuf.tex, def, chk);
      i = j;
    }

    // Ergebnis in den Canvas-Framebuffer übernehmen (kein Alpha, ohne MSAA → blitFramebuffer ist zulässig)
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.main.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    chk('Blit');
    this.sweep();
    const err = gl.getError();
    if (err !== gl.NO_ERROR && err !== gl.CONTEXT_LOST_WEBGL) throw new Error('WebGL-Fehler 0x' + err.toString(16));
  }

  private setFx(L: { fx: GlLayer['fx']; opacity: number; blend: number }, lut: LutAsset | null, sx: number, sy: number) {
    const gl = this.gl!;
    const f = L.fx;
    const lutOn = !!lut && f.lutIntensity > 0;
    if (lutOn) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_3D, this.lutTexture(lut!));
      gl.uniform1f(this.u.uLutSize, lut!.size);
    }
    gl.uniform1f(this.u.uLutMix, lutOn ? f.lutIntensity : 0);
    gl.uniform2f(this.u.uSrcPx, Math.max(1, sx), Math.max(1, sy));
    gl.uniform1f(this.u.uOpacity, Math.max(0, Math.min(1, L.opacity)));
    gl.uniform1i(this.u.uBlend, L.blend);
    gl.uniform1f(this.u.uExposure, f.exposure);
    gl.uniform1f(this.u.uContrast, f.contrast);
    gl.uniform1f(this.u.uSaturation, f.saturation);
    gl.uniform1f(this.u.uTemperature, f.temperature);
    gl.uniform1f(this.u.uTint, f.tint);
    gl.uniform1f(this.u.uBlurPx, f.blur * 0.05 * this.H);
    gl.uniform1f(this.u.uSharpen, f.sharpen);
    gl.uniform1f(this.u.uVignette, f.vignette);
  }

  /** Hintergrund (aktuelles Ziel) im Bereich [x0,x1)×[y0,y1) (Pixel, y nach unten) in `back` kopieren. */
  private copyBackdrop(x0: number, x1: number, y0: number, y1: number) {
    const gl = this.gl!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.back);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, x0, this.H - y1, x0, this.H - y1, x1 - x0, y1 - y0);
  }

  private uploadQuad(pts: [number, number][], uv: [number, number][]) {
    const gl = this.gl!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array([
      pts[0][0], pts[0][1], uv[0][0], uv[0][1], pts[1][0], pts[1][1], uv[1][0], uv[1][1],
      pts[2][0], pts[2][1], uv[2][0], uv[2][1], pts[3][0], pts[3][1], uv[3][0], uv[3][1],
    ]));
  }

  private fullQuad() {
    const { W, H } = this;
    this.uploadQuad([[0, 0], [W, 0], [0, H], [W, H]], [[0, 0], [1, 0], [0, 1], [1, 1]]);
  }

  /** Gruppenpuffer als Ganzes auflegen (vormultipliziert, Gruppen-Mischmodus und -Deckkraft). */
  private drawGroup(tex: WebGLTexture, def: { blend: number; opacity: number }, chk: (s: string) => void) {
    const gl = this.gl!;
    const { W, H } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    this.setFx({ fx: NEUTRAL_GL_FX, opacity: def.opacity, blend: def.blend }, null, W, H);
    gl.uniform1i(this.u.uFull, 1);
    gl.uniform1i(this.u.uForce, 0);
    this.fullQuad();
    if (def.blend === 0) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else {
      gl.disable(gl.BLEND);
      this.copyBackdrop(0, W, 0, H);
    }
    chk('Gruppe');
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);
  }

  private drawLayer(L: GlLayer, chk: (s: string) => void) {
    const gl = this.gl!;
    const { W, H } = this;

    if (L.source.type === 'backdrop') {
      // Einstellungsebene: Bild darunter lesen, Effekte anwenden, mit Deckkraft/Mischmodus zurückschreiben
      this.copyBackdrop(0, W, 0, H);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.back);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      this.setFx(L, L.lut, W, H);
      gl.uniform1i(this.u.uFull, 1);
      gl.uniform1i(this.u.uForce, 1);
      this.fullQuad();
      gl.disable(gl.BLEND);
      chk('Einstellungsebene');
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }

    const kind = L.source.type === 'raster' ? 'raster' : L.source.type;
    const e = this.textureFor(L.source, kind);
    chk('Textur');
    const sx = L.w * L.scale;
    const sy = L.h * L.scale;
    let cx = L.cx;
    let cy = L.cy;
    if (L.snap && Math.abs(L.rotation % 360) < 1e-6) {
      cx = Math.round(cx - sx / 2) + sx / 2;
      cy = Math.round(cy - sy / 2) + sy / 2;
    }
    const a = (L.rotation * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    // Quad 1 px grösser als die Ebene; der Shader blendet die Kante per Abdeckung aus (Kantenglättung ohne MSAA,
    // denn aus einem MSAA-Framebuffer darf nicht in Texturen kopiert werden)
    const hw = sx / 2 + 1;
    const hh = sy / 2 + 1;
    const ux = 0.5 + hw / sx;
    const uy = 0.5 + hh / sy;
    const corner = (dx: number, dy: number): [number, number] => [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
    const pts = [corner(-hw, -hh), corner(hw, -hh), corner(-hw, hh), corner(hw, hh)];
    this.uploadQuad(pts, [[1 - ux, 1 - uy], [ux, 1 - uy], [1 - ux, uy], [ux, uy]]);
    chk('Vertexdaten');

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, e.tex);
    const shrink = Math.min(sx / e.w, sy / e.h);
    if (shrink < 0.6 && L.source.type !== 'raster') {
      if (!e.mips) {
        gl.generateMipmap(gl.TEXTURE_2D);
        e.mips = true;
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);

    this.setFx(L, L.lut, sx, sy);
    gl.uniform1i(this.u.uFull, 0);
    gl.uniform1i(this.u.uForce, 0);
    if (L.blend === 0) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else {
      gl.disable(gl.BLEND);
      const xs = pts.map((q) => q[0]);
      const ys = pts.map((q) => q[1]);
      const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 1);
      const x1 = Math.min(W, Math.ceil(Math.max(...xs)) + 1);
      const y0 = Math.max(0, Math.floor(Math.min(...ys)) - 1);
      const y1 = Math.min(H, Math.ceil(Math.max(...ys)) + 1);
      if (x1 <= x0 || y1 <= y0) return; // komplett ausserhalb
      this.copyBackdrop(x0, x1, y0, y1);
    }
    chk('Uniforms/Backdrop');
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    chk('draw');
    gl.disable(gl.BLEND);
  }

  /* ------------------------------------------------------------ Aufräumen */

  private releaseResources(deleteGl: boolean) {
    const gl = this.gl;
    if (gl && deleteGl && !gl.isContextLost()) {
      for (const e of this.tex.values()) gl.deleteTexture(e.tex);
      for (const t of this.luts.values()) gl.deleteTexture(t);
      if (this.back) gl.deleteTexture(this.back);
      this.freeTarget(this.main);
      this.freeTarget(this.groupBuf);
      if (this.vbo) gl.deleteBuffer(this.vbo);
      if (this.vao) gl.deleteVertexArray(this.vao);
      if (this.prog) gl.deleteProgram(this.prog);
    }
    this.tex.clear();
    this.luts.clear();
    this.bytes = 0;
    this.back = null;
    this.main = null;
    this.groupBuf = null;
  }

  textureCount() {
    return this.tex.size;
  }

  dispose() {
    this.releaseResources(true);
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = null;
    this.prog = null;
    this.scratch = null;
    this.health.markUnavailable();
  }
}

/* ---------------------------------------------------------------- Registry (je Grösse + Verwendungszweck) */

const registry = new Map<string, GlCompositor>();
const MAX_CONTEXTS = 3;

export function getGlCompositor(W: number, H: number, scope = 'preview'): GlCompositor {
  const key = scope;
  let c = registry.get(key);
  if (c && !c.health.usable && c.health.available === false) {
    // dauerhaft kaputt: nicht ständig neu versuchen
    return c;
  }
  if (!c) {
    if (registry.size >= MAX_CONTEXTS) {
      const [k, v] = registry.entries().next().value!;
      v.dispose();
      registry.delete(k);
    }
    c = new GlCompositor(W, H);
    registry.set(key, c);
  } else c.resize(W, H);
  return c;
}

export function releaseGlCompositor(scope: string) {
  registry.get(scope)?.dispose();
  registry.delete(scope);
}

let probe: boolean | null = null;
/** Einmalige, gecachte Prüfung, ob WebGL2 verfügbar ist (für Hinweise im Inspector). */
export function detectWebGL2(): boolean {
  if (probe !== null) return probe;
  try {
    const c = mkCanvas(1, 1) as any;
    const gl = c.getContext('webgl2') as WebGL2RenderingContext | null;
    probe = !!gl;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    probe = false;
  }
  return probe;
}

/** Diagnose/Tests: Kontextverlust simulieren (und optional wiederherstellen). */
export function debugLoseContext(scope = 'preview', restoreAfterMs?: number): boolean {
  const c = registry.get(scope) as any;
  const ext = c?.gl?.getExtension('WEBGL_lose_context');
  if (!ext) return false;
  ext.loseContext();
  if (restoreAfterMs !== undefined) setTimeout(() => ext.restoreContext(), restoreAfterMs);
  return true;
}
export const debugGlStats = (scope = 'preview') => {
  const c = registry.get(scope);
  return c ? { usable: c.usable, textures: c.textureCount(), failures: c.health.failures, lost: c.health.lost, disabled: c.health.disabled } : null;
};
