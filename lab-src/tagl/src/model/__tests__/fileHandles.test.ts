import { describe, expect, it } from 'vitest';
import { restoreFromHandles, type FileHandleLike, type HandleStore } from '../../engine/fileHandles';
import type { Asset } from '../types';

const asset = (id: string, name: string, size: number): Asset => ({ id, name, size, kind: 'video', lastModified: 0, duration: 1 });

function memStore(map: Record<string, FileHandleLike>): HandleStore {
  return {
    get: async (id) => map[id],
    put: async (id, h) => void (map[id] = h),
    delete: async (id) => void delete map[id],
  };
}
function handle(name: string, size: number, perm: 'granted' | 'prompt' | 'denied', opts: { requestResult?: 'granted' | 'denied'; fail?: boolean } = {}): FileHandleLike & { requests: number } {
  const h = {
    kind: 'file' as const,
    name,
    requests: 0,
    async queryPermission() {
      return perm;
    },
    async requestPermission() {
      h.requests++;
      perm = opts.requestResult ?? 'denied';
      return perm;
    },
    async getFile() {
      if (opts.fail) throw new DOMException('Not found', 'NotFoundError');
      return new File([new Uint8Array(size)], name);
    },
  };
  return h;
}

describe('restoreFromHandles', () => {
  it('liest Dateien mit erteilter Berechtigung', async () => {
    const store = memStore({ a: handle('a.mp4', 10, 'granted') });
    const r = await restoreFromHandles([asset('a', 'a.mp4', 10)], store);
    expect(r.files.map((f) => f.name)).toEqual(['a.mp4']);
    expect(r.needPermission).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });
  it('ohne Handle → unresolved (Fallback Relink-Dialog)', async () => {
    const r = await restoreFromHandles([asset('x', 'x.mp4', 1)], memStore({}));
    expect(r.unresolved).toEqual(['x']);
    expect(r.files).toEqual([]);
  });
  it('Berechtigung "prompt": ohne Nutzeraktion nur vormerken, ohne requestPermission', async () => {
    const h = handle('a.mp4', 10, 'prompt', { requestResult: 'granted' });
    const r = await restoreFromHandles([asset('a', 'a.mp4', 10)], memStore({ a: h }));
    expect(r.needPermission).toEqual(['a']);
    expect(h.requests).toBe(0);
  });
  it('Berechtigung "prompt": mit Nutzeraktion wird angefragt und gelesen', async () => {
    const h = handle('a.mp4', 10, 'prompt', { requestResult: 'granted' });
    const r = await restoreFromHandles([asset('a', 'a.mp4', 10)], memStore({ a: h }), { requestPermission: true });
    expect(h.requests).toBe(1);
    expect(r.files).toHaveLength(1);
  });
  it('abgelehnte Anfrage und "denied" → unresolved', async () => {
    const h1 = handle('a.mp4', 10, 'prompt', { requestResult: 'denied' });
    const h2 = handle('b.mp4', 10, 'denied');
    const r = await restoreFromHandles([asset('a', 'a.mp4', 10), asset('b', 'b.mp4', 10)], memStore({ a: h1, b: h2 }), { requestPermission: true });
    expect(r.unresolved.sort()).toEqual(['a', 'b']);
  });
  it('verschobene/gelöschte Datei und abweichende Grösse → unresolved, andere Assets laufen weiter', async () => {
    const store = memStore({
      gone: handle('g.mp4', 5, 'granted', { fail: true }),
      changed: handle('c.mp4', 99, 'granted'),
      ok: handle('o.mp4', 7, 'granted'),
    });
    const r = await restoreFromHandles([asset('gone', 'g.mp4', 5), asset('changed', 'c.mp4', 10), asset('ok', 'o.mp4', 7)], store);
    expect(r.unresolved.sort()).toEqual(['changed', 'gone']);
    expect(r.files.map((f) => f.name)).toEqual(['o.mp4']);
  });
  it('wirft nie, auch wenn der Speicher kaputt ist', async () => {
    const broken: HandleStore = { get: async () => { throw new Error('idb'); }, put: async () => {}, delete: async () => {} };
    const r = await restoreFromHandles([asset('a', 'a.mp4', 1)], broken);
    expect(r.unresolved).toEqual(['a']);
  });
});
