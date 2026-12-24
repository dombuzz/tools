/**
 * WebGL2 zum Mitschreiben, ohne Bild: Jede Konstante ist ihr eigener Name, jeder Aufruf landet in `calls`, jeder Zeichenbefehl mit
 * Programm, Ziel und Quellen in `draws`. Framebuffer sind vollständig, ausser ihr Format steht in `incomplete`.
 */
export interface Draw {
  /** Name des Uniforms, an dem man das Programm erkennt */
  program: 'layer' | 'transition' | 'linearize' | 'encode';
  /** Textur des Ziels; null = Canvas */
  to: object | null;
  /** Textur je Sampler des Programms */
  from: Record<string, object | null>;
  /** zuletzt gesetzte Uniforms des Programms */
  uniforms: Record<string, any>;
  blend: boolean;
}
export interface FakeGl {
  calls: [name: string, ...args: any[]][];
  draws: Draw[];
  /** Texturen der geleerten Ziele, in Reihenfolge */
  cleared: (object | null)[];
  /** innere Formate aller mit `texImage2D` angelegten Texturen, in Reihenfolge */
  formats: () => string[];
  names: () => string[];
  /** Kontext verloren (Rückgabe von `isContextLost`) */
  lost: boolean;
  /** jeder Durchgang endet mit einem GL-Fehler */
  broken: boolean;
}
const SAMPLERS = ['uSrc', 'uBack', 'uFrom', 'uTo'];
export function fakeGl({ extensions = [], incomplete = [] }: { extensions?: string[]; incomplete?: string[] } = {}): { gl: WebGL2RenderingContext; log: FakeGl } {
  const calls: FakeGl['calls'] = [];
  const format = new Map<object, string>();
  const units: Record<string, object | null> = {};
  let unit = 'TEXTURE0';
  let fbo: any = null;
  let program: any = null;
  let blend = false;
  let n = 0;
  const log: FakeGl = { calls, draws: [], cleared: [], formats: () => calls.filter((c) => c[0] === 'texImage2D').map((c) => c[3]), names: () => calls.map((c) => c[0]), lost: false, broken: false };
  const special: Record<string, (...a: any[]) => unknown> = {
    isContextLost: () => log.lost,
    getParameter: () => 8192,
    getError: () => (log.broken ? 'INVALID_OPERATION' : 'NO_ERROR'),
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getUniformLocation: (p, name) => ({ p, name }),
    getExtension: (name) => (extensions.includes(name) ? { loseContext() {} } : null),
    shaderSource: (s, src) => void (s.src = src),
    attachShader: (p, s) => void (p.src = (p.src ?? '') + s.src),
    useProgram: (p) => void (program = p),
    activeTexture: (u) => void (unit = u),
    bindTexture: (t, tex) => void (t === 'TEXTURE_2D' && (units[unit] = tex)),
    texImage2D: (_t, _l, internal) => void (units[unit] && format.set(units[unit]!, internal)),
    bindFramebuffer: (t, f) => void (t !== 'READ_FRAMEBUFFER' && (fbo = f)),
    framebufferTexture2D: (_t, _a, _tt, tex) => void (fbo && (fbo.tex = tex)),
    checkFramebufferStatus: () => (fbo?.tex && incomplete.includes(format.get(fbo.tex)!) ? 'FRAMEBUFFER_UNSUPPORTED' : 'FRAMEBUFFER_COMPLETE'),
    enable: (what) => void (what === 'BLEND' && (blend = true)),
    disable: (what) => void (what === 'BLEND' && (blend = false)),
    clear: () => void log.cleared.push(fbo?.tex ?? null),
    drawArrays: () => {
      const { src, set } = program;
      const from = Object.fromEntries(SAMPLERS.filter((s) => set?.[s] !== undefined).map((s) => [s, units[`TEXTURE${set[s]}`] ?? null]));
      const to = fbo?.tex ?? null;
      if (to && Object.values(from).includes(to)) throw new Error('Rückkopplung: Ziel ist zugleich Quelle');
      log.draws.push({ program: src.includes('uFrom') ? 'transition' : src.includes('uBlend') ? 'layer' : src.includes('texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0).rgb') ? 'encode' : 'linearize', to, from, uniforms: { ...set }, blend });
    },
  };
  const gl = new Proxy({}, {
    get: (_, k: string) => {
      if (/^[A-Z0-9_]+$/.test(k)) return k;
      return (...a: any[]) => {
        calls.push([k, ...a]);
        if (k.startsWith('uniform') && a[0]) (a[0].p.set ??= {})[a[0].name] = a.length > 2 ? a.slice(1) : a[1];
        if (special[k]) return special[k](...a);
        return k.startsWith('create') ? { id: ++n, kind: k.slice(6) } : undefined;
      };
    },
  }) as WebGL2RenderingContext;
  return { gl, log };
}

/** 2D-Kontext, der alles annimmt; `log` bekommt jeden Aufruf und jede gesetzte Eigenschaft */
export const fake2d = (log?: unknown[][]) => new Proxy({ canvas: { width: 64, height: 36 } }, {
  get: (t: any, k: string) => (k in t ? t[k] : (...a: unknown[]) => void log?.push([k, ...a])),
  set: (_t, k: string, v) => (log?.push([k, v]), true),
}) as CanvasRenderingContext2D;

/** OffscreenCanvas, dessen WebGL2-Kontext der nachgebaute ist (null = kein WebGL2); `fire` löst ein Ereignis auf allen aus */
export function fakeCanvas(gl: WebGL2RenderingContext | null) {
  const listeners: [type: string, f: (e: unknown) => void][] = [];
  return class {
    static fire = (type: string) => listeners.filter((l) => l[0] === type).forEach((l) => l[1]({ preventDefault() {} }));
    constructor(public width: number, public height: number) {}
    addEventListener(type: string, f: (e: unknown) => void) {
      listeners.push([type, f]);
    }
    getContext(kind: string) {
      return kind === 'webgl2' ? gl : fake2d();
    }
  };
}
