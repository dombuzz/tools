/**
 * WebGL2-Compositor. Zeichnet die Ebenen eines FrameState in ein eigenes Canvas (Offscreen oder DOM),
 * das der Aufrufer danach ins 2D-Ziel kopiert. Vorteile gegenüber Canvas 2D: Mischmodi, Farbkorrektur,
 * 3D-LUT und Filter in einem Durchgang.
 *
 * Ablauf je Ebene:  Quelle → Textur (nur bei neuem Bild) → Shader (Effekte + Mischung) → Framebuffer.
 *   normal:    Hardware-Blending (vormultipliziert: ONE, ONE_MINUS_SRC_ALPHA)
 *   sonst:     Hintergrund (Bounding-Box) per copyTexSubImage2D in `back` kopieren, Shader rechnet die Mischung.
 * Alpha: Texturen werden vormultipliziert hochgeladen; der Shader entpackt für Farbrechnung und packt wieder.
 *
 * Isolierte Gruppen: Beginnt eine, wird in einen eigenen Puffer gezeichnet; endet sie, liegt dieser mit Mischmodus und Deckkraft der
 * Gruppe auf dem Ziel darum herum. Das kann wieder der Puffer einer Gruppe sein, die Ziele bilden also einen Stapel.
 *
 * GPU-Übergänge (`run`, `transition`): Beide Seiten werden je für sich in einen Puffer gezeichnet, der Übergangs-Shader macht daraus
 * ein Bild, und dieses liegt danach wie eine Ebene auf dem Rest.
 *
 * Verschachtelte Sequenz (Quelle `nested`): Ihre Ebenen werden in ihrer eigenen Grösse und in ihrem eigenen Farbraum in einen Puffer
 * gezeichnet, mit allem, was oben steht. Der Puffer ist danach die Textur der Ebene. Was zu Grösse und Farbraum gehört, steckt in `Stage`.
 *
 * Alle diese Puffer kommen aus einem Vorrat (`take`, `give`): Er ist so gross, wie Puffer gleichzeitig gebraucht wurden, und gibt
 * nach einer Weile wieder her, was niemand mehr braucht.
 *
 * Linear-Light (`linear`): Jedes hochgeladene Bild wird einmal in Lichtmengen umgerechnet, alles Weitere (Abtasten, Weichzeichnen,
 * Mischen, Gruppen) rechnet damit, und erst der letzte Schritt aufs Canvas kodiert wieder nach sRGB. Die Puffer sind dann
 * RGBA16F; ohne `EXT_color_buffer_float` sind es 8 Bit mit sRGB-Kodierung (SRGB8_ALPHA8), in denen die GPU ebenfalls linear
 * mischt. Gewöhnliche 8 Bit (RGBA8) hätten für die Schatten nur eine Handvoll Stufen.
 */
import { BackendHealth } from '../backend';
import { walkGroups } from '../nesting';
import { decodeLut } from '../../model/cube';
import { transitionLook, type TransitionLook } from '../../model/transitions';
import type { LutAsset } from '../../model/types';
import { FRAG, FRAG_ENCODE, FRAG_ENCODE_ALPHA, FRAG_LINEARIZE, FRAG_TRANSITION, linear, VERT, VERT_FULL } from './shaders';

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
  /** innerste isolierte Gruppe (Schlüssel in `groups` von render) */
  group?: string;
  /** Text/Grafik: auf Pixelraster einrasten (Drehung 0) → scharf */
  snap: boolean;
  /** GPU-Übergang: Ebenen mit derselben Nummer folgen aufeinander und ergeben ein Bild; `transition` steht auf der kommenden Ebene */
  run?: number;
  transition?: TransitionLook;
}

export type GlSource =
  | { type: 'image'; id: string; src: CanvasImageSource; w: number; h: number; version?: string | number }
  | { type: 'video'; id: string; w: number; h: number; image?: CanvasImageSource; draw: (ctx: Raster2D, w: number, h: number) => void; version?: string | number; /** auch das erste Bild wie Canvas 2D umrechnen (`upload`) */ exact?: boolean }
  | { type: 'raster'; id: string; w: number; h: number; paint: (ctx: Raster2D) => void }
  /** verschachtelte Sequenz: `w` × `h` Bildpunkte, gemischt im Farbraum `linear`, durchsichtig, wo nichts liegt */
  | { type: 'nested'; w: number; h: number; linear: boolean; layers: GlLayer[]; groups: Record<string, GlGroup> }
  /** Einstellungsebene: Quelle ist das bisherige Bild (Hintergrund) im aktuellen Ziel */
  | { type: 'backdrop' }
  /** nichts zu zeichnen (kommende Seite eines Übergangs ohne Bild) */
  | { type: 'none' };

/** isolierte Gruppe; `parentGroupId` = die Gruppe darum */
export interface GlGroup {
  blend: number;
  opacity: number;
  parentGroupId?: string;
}

interface Target {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  /** letzter Frame, in dem der Puffer gebraucht wurde */
  used: number;
  /** gerade vergeben */
  busy: boolean;
}
/** Zeichenfläche einer Grösse und eines Farbraums: eine für das Hauptbild, je nach Bedarf weitere für verschachtelte Sequenzen */
interface Stage {
  W: number;
  H: number;
  linear: boolean;
  /** Format der Puffer: innere Darstellung und Datentyp */
  format: { internal: number; type: number };
  /** Kopie des Hintergrunds für Mischmodi und Einstellungsebenen */
  back: WebGLTexture;
  /** Vorrat an Zwischenpuffern: offene Gruppen, Seiten der GPU-Übergänge, fertige innere Sequenzen */
  pool: Target[];
  /** letzter Frame, in dem sie gebraucht wurde */
  used: number;
}
interface Program {
  p: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}
const LAYER_UNIFORMS = ['uRes', 'uSrcPx', 'uOpacity', 'uBlend', 'uExposure', 'uContrast', 'uSaturation', 'uTemperature', 'uTint', 'uLutMix', 'uLutSize', 'uBlurPx', 'uSharpen', 'uVignette', 'uFull', 'uForce', 'uSrc', 'uBack', 'uLut'];
/** Programme; übersetzt wird eines erst, wenn es gebraucht wird */
const PROGRAMS = {
  layer: { vert: VERT, frag: FRAG, uniforms: LAYER_UNIFORMS },
  layerLinear: { vert: VERT, frag: linear(FRAG), uniforms: [...LAYER_UNIFORMS, 'uGrade', 'uExact'] },
  linearize: { vert: VERT_FULL, frag: FRAG_LINEARIZE, uniforms: ['uSrc', 'uSize'] },
  transition: { vert: VERT_FULL, frag: FRAG_TRANSITION, uniforms: ['uFrom', 'uTo', 'uRes', 'uMix', 'uWipe', 'uZoom', 'uStreak', 'uBlurPx'] },
  encode: { vert: VERT_FULL, frag: FRAG_ENCODE, uniforms: ['uSrc'] },
  encodeAlpha: { vert: VERT_FULL, frag: FRAG_ENCODE_ALPHA, uniforms: ['uSrc'] },
};
type ProgramName = keyof typeof PROGRAMS;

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
  private programs = new Map<ProgramName, Program>();
  /** Uniforms des Ebenen-Programms */
  private u: Program['u'] = {};
  private vbo: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  /** Hauptziel (Zeile 0 = unten) */
  private main: Target | null = null;
  private stages = new Map<string, Stage>();
  /** Fläche, auf der gerade gezeichnet wird */
  private s!: Stage;
  /** Ziel, in das gerade gezeichnet wird */
  private target: Target | null = null;
  /** Linear-Light: zuletzt hochgeladenes Bild und der Framebuffer, der daraus die Quelltextur rechnet */
  private raw: WebGLTexture | null = null;
  private rawFbo: WebGLFramebuffer | null = null;
  private maxTex = 4096;
  private tex = new Map<string, TexEntry>();
  private luts = new Map<LutAsset, WebGLTexture>();
  private scratch: HTMLCanvasElement | OffscreenCanvas | null = null;
  private frameNo = 0;
  private bytes = 0;

  constructor(public W: number, public H: number, private linear = false) {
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
        for (const f of onGlRestored) f();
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
    this.program(this.linear ? 'layerLinear' : 'layer');
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, 16 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    this.makeMain();
  }

  /** Programm holen, beim ersten Mal übersetzen */
  private program(name: ProgramName): Program {
    const have = this.programs.get(name);
    if (have) return have;
    const gl = this.gl!;
    const { vert, frag, uniforms } = PROGRAMS[name];
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vert));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, frag));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.bindAttribLocation(p, 1, 'aUv');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Programm: ' + gl.getProgramInfoLog(p));
    const made = { p, u: Object.fromEntries(uniforms.map((n) => [n, gl.getUniformLocation(p, n)])) };
    this.programs.set(name, made);
    return made;
  }

  /** Format der Puffer eines Farbraums */
  private formatOf(linear: boolean): Stage['format'] {
    const gl = this.gl!;
    if (!linear) return { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE };
    return rendersFloat(gl) ? { internal: gl.RGBA16F, type: gl.HALF_FLOAT } : { internal: gl.SRGB8_ALPHA8, type: gl.UNSIGNED_BYTE };
  }

  /** Leere Textur in Grösse und Format einer Fläche; sie bleibt an der aktiven Einheit gebunden */
  private emptyTexture({ W, H, format }: Pick<Stage, 'W' | 'H' | 'format'>): WebGLTexture {
    const gl = this.gl!;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, format.internal, W, H, 0, gl.RGBA, format.type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** Fläche für eine Grösse und einen Farbraum, beim ersten Mal angelegt */
  private stageFor(W: number, H: number, linear: boolean): Stage {
    const key = `${W}x${H}${linear ? ' linear' : ''}`;
    let s = this.stages.get(key);
    if (!s) {
      if (W > this.maxTex || H > this.maxTex) throw new Error(`Bild ${W}×${H} grösser als MAX_TEXTURE_SIZE`);
      const format = this.formatOf(linear);
      this.gl!.activeTexture(this.gl!.TEXTURE0);
      s = { W, H, linear, format, back: this.emptyTexture({ W, H, format }), pool: [], used: 0 };
      this.stages.set(key, s);
    }
    s.used = this.frameNo;
    return s;
  }
  private freeStage(s: Stage) {
    this.freePool(s);
    if (this.gl && !this.gl.isContextLost()) this.gl.deleteTexture(s.back);
  }

  private makeTarget(): Target {
    const gl = this.gl!;
    gl.activeTexture(gl.TEXTURE0); // bliebe das neue Ziel als Hintergrund (Einheit 1) gebunden, scheiterte das nächste Zeichnen hinein
    const tex = this.emptyTexture(this.s);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Framebuffer unvollständig');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex, used: this.frameNo, busy: true };
  }
  /** Zwischenpuffer holen. Der Inhalt ist beliebig; wer ihn nicht ganz überschreibt, nimmt zuerst `blank`. */
  private take(): Target {
    const { pool } = this.s;
    let t = pool.find((x) => !x.busy);
    if (!t) pool.push((t = this.makeTarget()));
    t.busy = true;
    t.used = this.frameNo;
    return t;
  }
  private give(t: Target) {
    t.busy = false;
  }

  private freeTarget(t: Target | null) {
    if (!t || !this.gl || this.gl.isContextLost()) return;
    this.gl.deleteFramebuffer(t.fbo);
    this.gl.deleteTexture(t.tex);
  }

  /** Hauptziel samt Hintergrund-Kopie neu anlegen (Start, neue Grösse, neuer Farbraum, nach Kontextwiederherstellung). */
  private makeMain() {
    this.freeTarget(this.main);
    this.freeStages();
    this.s = this.stageFor(this.W, this.H, this.linear);
    this.main = this.makeTarget();
  }
  private freeStages(which: (s: Stage) => boolean = () => true) {
    for (const [key, s] of this.stages) if (which(s)) {
      this.freeStage(s);
      this.stages.delete(key);
    }
  }

  /** Grösse und Farbraum der nächsten Bilder */
  configure(W: number, H: number, linear: boolean) {
    const sized = W !== this.W || H !== this.H;
    if (!sized && linear === this.linear) return;
    if (sized) {
      this.W = W;
      this.H = H;
      this.canvas.width = W;
      this.canvas.height = H;
    }
    if (linear !== this.linear) {
      this.linear = linear;
      for (const k of [...this.tex.keys()]) this.drop(k); // Quelltexturen gelten nur für einen Farbraum
      this.freeRaw();
    }
    if (this.gl && !this.gl.isContextLost()) this.makeMain();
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
  private textureFor(s: Exclude<GlSource, { type: 'backdrop' | 'none' | 'nested' }>, kind: TexEntry['kind']): TexEntry {
    const gl = this.gl!;
    const { linear } = this.s;
    const key = `${kind}:${s.id}${linear ? '|linear' : ''}`;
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
    if (linear) {
      gl.bindTexture(gl.TEXTURE_2D, (this.raw ??= gl.createTexture()));
    } else gl.bindTexture(gl.TEXTURE_2D, e.tex);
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
    if (linear) this.linearize(e, fresh, src);
    else if (fresh) {
      this.upload(e, src, s.type === 'video' && !!s.exact);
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

  /**
   * Bild in die gebundene, neue Textur laden. `exact`: zuerst anlegen, dann füllen. Chrome rechnet die Farben eines Videobilds bei
   * texImage2D mit gröberen Farbrändern um als bei texSubImage2D und in Canvas 2D, das erste Bild sähe also minim anders aus als die
   * folgenden (und als im Export).
   */
  private upload(e: TexEntry, src: TexImageSource, exact: boolean) {
    const gl = this.gl!;
    if (exact) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, e.w, e.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    } else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
  }

  /**
   * Linear-Light: `src` nach `raw` hochladen und in die Quelltextur umrechnen. Diese liefert beim Abtasten vormultiplizierte
   * Lichtmengen, darum stimmen auch Skalierung, Mipmaps, Weichzeichnen und halbtransparente Ränder. Gespeichert wird sRGB-kodiert
   * (SRGB8_ALPHA8, die GPU rechnet beim Schreiben und Lesen um): 8 Bit wie die Quelle, ohne Verlust und ohne mehr Speicher.
   */
  private linearize(e: TexEntry, fresh: boolean, src: TexImageSource) {
    const gl = this.gl!;
    this.upload(e, src, e.kind === 'video');
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (fresh) {
      gl.bindTexture(gl.TEXTURE_2D, e.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, e.w, e.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    const { p, u } = this.program('linearize');
    gl.bindFramebuffer(gl.FRAMEBUFFER, (this.rawFbo ??= gl.createFramebuffer()));
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, e.tex, 0);
    gl.viewport(0, 0, e.w, e.h);
    gl.useProgram(p);
    gl.uniform1i(u.uSrc, 0);
    gl.uniform2i(u.uSize, e.w, e.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.raw);
    gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // zurück zum Bild
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    gl.viewport(0, 0, this.s.W, this.s.H);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target!.fbo);
    gl.useProgram(this.program('layerLinear').p);
  }

  private freeRaw() {
    if (this.gl && !this.gl.isContextLost()) {
      this.gl.deleteTexture(this.raw);
      this.gl.deleteFramebuffer(this.rawFbo);
    }
    this.raw = null;
    this.rawFbo = null;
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
    const stale = (x: { used: number }) => this.frameNo - x.used > STALE_FRAMES;
    this.freeStages(stale); // die Fläche des Hauptbilds ist in jedem Frame in Gebrauch
    for (const s of this.stages.values()) this.freePool(s, stale);
  }

  private freePool(s: Stage, which: (t: Target) => boolean = () => true) {
    s.pool = s.pool.filter((t) => {
      if (!which(t)) return true;
      this.freeTarget(t);
      return false;
    });
  }

  /* ------------------------------------------------------------ Zeichnen */

  /**
   * Zeichnet alle Ebenen. Ebenen mit `group` (aufeinanderfolgend, gleiche Gruppe) laufen zuerst in einen eigenen
   * transparenten Puffer und werden danach als Ganzes mit Gruppen-Mischmodus und -Deckkraft aufgelegt, innere Gruppen vor äusseren.
   * Wirft bei GL-Fehlern; der Aufrufer fällt dann auf Canvas 2D zurück.
   */
  render(layers: GlLayer[], groups: Record<string, GlGroup> = {}) {
    const gl = this.gl;
    if (!gl || gl.isContextLost() || !this.main) throw new Error('WebGL-Kontext nicht verfügbar');
    this.frameNo++;
    const { W, H } = this;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.vao);
    this.enter(this.stageFor(W, H, this.linear));
    const chk = (stage: string) => {
      if (!(globalThis as any).__nleGlDebug) return;
      const e = gl.getError();
      if (e !== gl.NO_ERROR) throw new Error(`WebGL-Fehler 0x${e.toString(16)} nach ${stage}`);
    };
    chk('Setup');

    for (const s of this.stages.values()) for (const t of s.pool) t.busy = false; // ein abgebrochenes Bild kann welche behalten haben
    this.into(this.main);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.compose(layers, groups, this.main, chk);

    // Ergebnis in den Canvas-Framebuffer übernehmen (kein Alpha, ohne MSAA → blitFramebuffer ist zulässig)
    gl.disable(gl.BLEND);
    if (this.linear) {
      const { p, u } = this.program('encode');
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(p);
      gl.uniform1i(u.uSrc, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.main.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.main.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    chk('Blit');
    this.sweep();
    const err = gl.getError();
    if (err !== gl.NO_ERROR && err !== gl.CONTEXT_LOST_WEBGL) throw new Error('WebGL-Fehler 0x' + err.toString(16));
  }

  /**
   * Einmal leer durchlaufen, was ein GPU-Übergang braucht (Shader übersetzen, Puffer anlegen). Sonst wartet die Wiedergabe
   * mitten im ersten Übergang darauf.
   */
  warm() {
    if (!this.usable || this.programs.has('transition')) return;
    const none: GlLayer = { cx: 0, cy: 0, w: 1, h: 1, scale: 1, rotation: 0, opacity: 1, blend: 0, fx: NEUTRAL_GL_FX, lut: null, snap: false, source: { type: 'none' }, run: 0 };
    this.render([none, { ...none, transition: transitionLook('wipeLeft', 0.5) }]);
  }

  /** Alle Ebenen samt Gruppen auf `base` zeichnen, das schon das Ziel und bereit ist */
  private compose(layers: GlLayer[], groups: Record<string, GlGroup>, base: Target, chk: (s: string) => void) {
    const stack = [base];
    walkGroups(layers.map((L) => L.group), groups, {
      open: () => {
        stack.push(this.take());
        this.blank(stack.at(-1)!);
      },
      draw: (i, j) => this.drawSpan(layers, i, j, chk),
      close: (group) => {
        const done = stack.pop()!;
        this.into(stack.at(-1)!);
        this.drawGroup(done.tex, group, chk);
        this.give(done);
      },
    });
  }

  /** Auf dieser Fläche weiterzeichnen; das Ziel darauf wählt der Aufrufer */
  private enter(s: Stage) {
    const gl = this.gl!;
    this.s = s;
    const layer = this.program(s.linear ? 'layerLinear' : 'layer');
    this.u = layer.u;
    gl.viewport(0, 0, s.W, s.H);
    gl.useProgram(layer.p);
    gl.uniform2f(this.u.uRes, s.W, s.H);
    gl.uniform1i(this.u.uSrc, 0);
    gl.uniform1i(this.u.uBack, 1);
    gl.uniform1i(this.u.uLut, 2);
  }

  /** Verschachtelte Sequenz für sich zeichnen. Rückgabe: vergebener Puffer mit ihrem Bild im Farbraum der Fläche, auf der sie liegen soll */
  private drawNested(src: Extract<GlSource, { type: 'nested' }>, chk: (s: string) => void): Target {
    const [outer, target] = [this.s, this.target!];
    this.enter(this.stageFor(src.w, src.h, src.linear));
    let out = this.take();
    this.blank(out);
    this.compose(src.layers, src.groups, out, chk);
    if (src.linear !== outer.linear) {
      const gl = this.gl!;
      const inner = out;
      this.enter(this.stageFor(src.w, src.h, outer.linear));
      out = this.take();
      this.into(out);
      const { p, u } = this.program(outer.linear ? 'linearize' : 'encodeAlpha');
      gl.useProgram(p);
      gl.uniform1i(u.uSrc, 0);
      if (outer.linear) gl.uniform2i(u.uSize, src.w, src.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, inner.tex);
      gl.disable(gl.BLEND);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      this.give(inner);
    }
    chk('verschachtelte Sequenz');
    this.enter(outer);
    this.into(target);
    return out;
  }

  /** Ab hier in dieses Ziel zeichnen */
  private into(t: Target) {
    this.target = t;
    this.gl!.bindFramebuffer(this.gl!.FRAMEBUFFER, t.fbo);
  }
  /** … und es vorher durchsichtig machen */
  private blank(t: Target) {
    this.into(t);
    this.gl!.clearColor(0, 0, 0, 0);
    this.gl!.clear(this.gl!.COLOR_BUFFER_BIT);
  }

  /** Ebenen i…j-1 ins aktuelle Ziel */
  private drawSpan(layers: GlLayer[], i: number, j: number, chk: (s: string) => void) {
    while (i < j) {
      const { run } = layers[i];
      let k = i + 1;
      if (run === undefined) this.drawLayer(layers[i], chk);
      else {
        while (k < j && layers[k].run === run) k++;
        this.drawRun(layers.slice(i, k), chk);
      }
      i = k;
    }
  }

  /**
   * Eine Spur während eines GPU-Übergangs. Innerhalb der beiden Seiten gibt es nichts zu mischen; der (gemeinsame) Mischmodus
   * gilt erst, wenn das fertige Bild auf den Rest trifft. Überlappen sich zwei Übergänge, ist das Ergebnis des ersten die
   * abgehende Seite des zweiten.
   */
  private drawRun(run: GlLayer[], chk: (s: string) => void) {
    const target = this.target!;
    const { blend } = run[0];
    let from = this.take();
    this.blank(from);
    for (const [i, L] of run.entries()) {
      if (!L.transition) {
        this.into(from);
        this.drawLayer({ ...L, blend: 0 }, chk);
        continue;
      }
      const to = this.take();
      this.blank(to);
      this.drawLayer({ ...L, blend: 0 }, chk);
      /** beide Seiten zu einem Bild machen, das die abgehende ersetzt */
      const mix = (look: TransitionLook) => {
        const out = this.take();
        this.mixSides(from, to, look, out, false);
        this.give(from);
        from = out;
      };
      let look = L.transition;
      if (look.blur > 0) {
        // Beide Seiten werden gleich weichgezeichnet. Zuerst mischen und dann ein Bild weichzeichnen gibt dasselbe für die halbe Arbeit
        mix({ ...look, blur: 0 });
        look = { ...look, mix: 0 };
      }
      const direct = blend === 0 && i === run.length - 1; // üblicher Fall: gleich aufs Ziel, ohne Umweg
      if (direct) this.mixSides(from, to, look, target, true);
      else mix(look);
      chk('Übergang');
      this.give(to);
      if (direct) return this.give(from);
    }
    this.into(target);
    this.drawGroup(from.tex, { blend, opacity: 1 }, chk);
    this.give(from);
  }

  /** Beide Seiten zu einem Bild in `out`; `over` = über dessen Inhalt legen statt ihn zu ersetzen */
  private mixSides(from: Target, to: Target, look: TransitionLook, out: Target, over: boolean) {
    const gl = this.gl!;
    const { p, u } = this.program('transition');
    this.into(out);
    [from, to].forEach(({ tex }, i) => {
      const mips = (i ? look.mix > 0 : look.mix < 1) && (look.blur > 0 || look.streak[i] > 0);
      gl.activeTexture(i ? gl.TEXTURE1 : gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (mips) gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    });
    gl.useProgram(p);
    gl.uniform1i(u.uFrom, 0);
    gl.uniform1i(u.uTo, 1);
    gl.uniform2f(u.uRes, this.s.W, this.s.H);
    gl.uniform1f(u.uMix, look.mix);
    gl.uniform1f(u.uWipe, look.wipe);
    gl.uniform2f(u.uZoom, look.zoom[0], look.zoom[1]);
    gl.uniform2f(u.uStreak, look.streak[0], look.streak[1]);
    gl.uniform1f(u.uBlurPx, look.blur * this.s.H);
    if (over) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    // Die Seiten dürfen beim nächsten Mal nicht zugleich Ziel und Textur sein
    gl.bindTexture(gl.TEXTURE_2D, this.s.back);
    gl.useProgram(this.program(this.s.linear ? 'layerLinear' : 'layer').p);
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
    gl.uniform1f(this.u.uBlurPx, f.blur * 0.05 * this.s.H);
    gl.uniform1f(this.u.uSharpen, f.sharpen);
    gl.uniform1f(this.u.uVignette, f.vignette);
    if (this.s.linear) gl.uniform1i(this.u.uGrade, lutOn || f.exposure || f.contrast || f.saturation || f.temperature || f.tint ? 1 : 0);
  }

  /** Hintergrund (aktuelles Ziel) im Bereich [x0,x1)×[y0,y1) (Pixel, y nach unten) in `back` kopieren. */
  private copyBackdrop(x0: number, x1: number, y0: number, y1: number) {
    const gl = this.gl!;
    const { H, back } = this.s;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, back);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, x0, H - y1, x0, H - y1, x1 - x0, y1 - y0);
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
    const { W, H } = this.s;
    this.uploadQuad([[0, 0], [W, 0], [0, H], [W, H]], [[0, 0], [1, 0], [0, 1], [1, 1]]);
  }

  /** Gruppenpuffer als Ganzes auflegen (vormultipliziert, Gruppen-Mischmodus und -Deckkraft). */
  private drawGroup(tex: WebGLTexture, def: GlGroup, chk: (s: string) => void) {
    const gl = this.gl!;
    const { W, H } = this.s;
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
    const { W, H, back } = this.s;

    if (L.source.type === 'none') return;
    if (L.source.type === 'nested') {
      const inner = this.drawNested(L.source, chk);
      this.drawQuad(L, { tex: inner.tex, w: L.source.w, h: L.source.h, mips: false }, true, chk);
      return this.give(inner);
    }
    if (L.source.type === 'backdrop') {
      // Einstellungsebene: Bild darunter lesen, Effekte anwenden, mit Deckkraft/Mischmodus zurückschreiben
      this.copyBackdrop(0, W, 0, H);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, back);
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

    const e = this.textureFor(L.source, L.source.type);
    chk('Textur');
    this.drawQuad(L, e, false, chk);
  }

  /** Textur als Rechteck der Ebene zeichnen; `fromBuffer` = sie stammt aus einem Puffer, dort liegt die unterste Zeile zuerst */
  private drawQuad(L: GlLayer, e: Pick<TexEntry, 'tex' | 'w' | 'h' | 'mips'>, fromBuffer: boolean, chk: (s: string) => void) {
    const gl = this.gl!;
    const { W, H, linear } = this.s;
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
    const [top, bottom] = fromBuffer ? [uy, 1 - uy] : [1 - uy, uy];
    this.uploadQuad(pts, [[1 - ux, top], [ux, top], [1 - ux, bottom], [ux, bottom]]);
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
    if (linear) {
      const whole = (v: number) => Math.abs(v - Math.round(v)) < 1e-6;
      gl.uniform1i(this.u.uExact, Math.abs(sx - e.w) + Math.abs(sy - e.h) < 1e-6 && a % (2 * Math.PI) === 0 && whole(cx - sx / 2) && whole(cy - sy / 2) ? 1 : 0);
    }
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
      this.freeTarget(this.main);
      this.freeStages();
      this.freeRaw();
      if (this.vbo) gl.deleteBuffer(this.vbo);
      if (this.vao) gl.deleteVertexArray(this.vao);
      for (const { p } of this.programs.values()) gl.deleteProgram(p);
    }
    this.tex.clear();
    this.luts.clear();
    this.bytes = 0;
    this.main = null;
    this.stages.clear();
    this.raw = null;
    this.rawFbo = null;
    this.programs.clear();
  }

  textureCount() {
    return this.tex.size;
  }
  /** Zwischenpuffer im Vorrat aller Flächen (ohne das Hauptziel) */
  poolSize() {
    return [...this.stages.values()].reduce((n, s) => n + s.pool.length, 0);
  }
  stageCount() {
    return this.stages.size;
  }
  bufferFormat(): 'RGBA8' | 'RGBA16F' | 'SRGB8_ALPHA8' | null {
    return this.gl && (['RGBA8', 'RGBA16F', 'SRGB8_ALPHA8'] as const).find((k) => this.gl![k] === this.s?.format.internal) || null;
  }

  dispose() {
    this.releaseResources(true);
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = null;
    this.scratch = null;
    this.health.markUnavailable();
  }
}

/* ---------------------------------------------------------------- Registry (je Grösse + Verwendungszweck) */

/** Wird gerufen, wenn der Browser einen verlorenen Kontext zurückgegeben hat: Das gezeigte Bild kann noch das von Canvas 2D sein */
export const onGlRestored = new Set<() => void>();

const registry = new Map<string, GlCompositor>();
const MAX_CONTEXTS = 3;

export function getGlCompositor(W: number, H: number, scope = 'preview', linear = false): GlCompositor {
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
    c = new GlCompositor(W, H, linear);
    registry.set(key, c);
  } else c.configure(W, H, linear);
  return c;
}

export function releaseGlCompositor(scope: string) {
  registry.get(scope)?.dispose();
  registry.delete(scope);
}

/** Lässt sich in 16-Bit-Gleitkomma zeichnen und mischen? Die Erweiterung allein genügt nicht jedem Treiber, darum die Probe. */
export function rendersFloat(gl: WebGL2RenderingContext): boolean {
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) return false;
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 1, 1, 0, gl.RGBA, gl.HALF_FLOAT, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteTexture(tex);
  return ok;
}

let probe: { webgl2: boolean; float: boolean } | null = null;
/** Einmalige, gecachte Prüfung, was dieses Gerät kann (für Hinweise im Inspector): WebGL2, und darin Gleitkomma-Ziele. */
export function detectGl(): { webgl2: boolean; float: boolean } {
  if (probe) return probe;
  try {
    const gl = (mkCanvas(1, 1) as any).getContext('webgl2') as WebGL2RenderingContext | null;
    probe = { webgl2: !!gl, float: !!gl && rendersFloat(gl) };
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    probe = { webgl2: false, float: false };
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
  return c ? { usable: c.usable, buffers: c.bufferFormat(), pool: c.poolSize(), textures: c.textureCount(), failures: c.health.failures, lost: c.health.lost, disabled: c.health.disabled } : null;
};
