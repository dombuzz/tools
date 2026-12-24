/**
 * WebGL2 zum Mitschreiben, ohne Bild: Jede Konstante ist ihr eigener Name, jeder Aufruf landet in `calls`. Framebuffer sind vollständig,
 * ausser ihr Format steht in `incomplete`.
 */
export interface FakeGl {
  calls: [name: string, ...args: any[]][];
  /** innere Formate aller mit `texImage2D` angelegten Texturen, in Reihenfolge */
  formats: () => string[];
  names: () => string[];
  /** Kontext verloren (Rückgabe von `isContextLost`) */
  lost: boolean;
  /** jeder Durchgang endet mit einem GL-Fehler */
  broken: boolean;
}
export function fakeGl({ extensions = [], incomplete = [] }: { extensions?: string[]; incomplete?: string[] } = {}): { gl: WebGL2RenderingContext; log: FakeGl } {
  const calls: FakeGl['calls'] = [];
  const format = new Map<object, string>();
  let bound: object | null = null;
  let attached: object | null = null;
  let n = 0;
  const log: FakeGl = { calls, formats: () => calls.filter((c) => c[0] === 'texImage2D').map((c) => c[3]), names: () => calls.map((c) => c[0]), lost: false, broken: false };
  const special: Record<string, (...a: any[]) => unknown> = {
    isContextLost: () => log.lost,
    getParameter: () => 8192,
    getError: () => (log.broken ? 'INVALID_OPERATION' : 'NO_ERROR'),
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getUniformLocation: (_p, name) => ({ name }),
    getExtension: (name) => (extensions.includes(name) ? { loseContext() {} } : null),
    bindTexture: (_t, tex) => void (bound = tex),
    texImage2D: (_t, _l, internal) => void (bound && format.set(bound, internal)),
    framebufferTexture2D: (_t, _a, _tt, tex) => void (attached = tex),
    checkFramebufferStatus: () => (attached && incomplete.includes(format.get(attached)!) ? 'FRAMEBUFFER_UNSUPPORTED' : 'FRAMEBUFFER_COMPLETE'),
  };
  const gl = new Proxy({}, {
    get: (_, k: string) => {
      if (/^[A-Z0-9_]+$/.test(k)) return k;
      return (...a: any[]) => {
        calls.push([k, ...a]);
        if (special[k]) return special[k](...a);
        return k.startsWith('create') ? { id: ++n, kind: k.slice(6) } : undefined;
      };
    },
  }) as WebGL2RenderingContext;
  return { gl, log };
}

/** 2D-Kontext, der alles annimmt und nichts tut */
export const fake2d = () => new Proxy({ canvas: {} }, { get: (t: any, k: string) => (k in t ? t[k] : () => undefined), set: () => true }) as CanvasRenderingContext2D;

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
