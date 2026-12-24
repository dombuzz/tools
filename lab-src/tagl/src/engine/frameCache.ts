/**
 * LRU-Cache mit Byte-Budget (generisch, rein). Wird für fertig gerenderte Vorschau-Frames benutzt:
 * Schlüssel = `frameKey`, Wert = Bild + Overlay-Rahmen.
 */
export interface CacheEntry<V> {
  value: V;
  bytes: number;
}

export class LruCache<V> {
  private map = new Map<string, CacheEntry<V>>();
  private total = 0;
  hits = 0;
  misses = 0;

  constructor(
    public maxBytes: number,
    public maxEntries: number,
    private onEvict?: (value: V) => void,
  ) {}

  get size() {
    return this.map.size;
  }
  get bytes() {
    return this.total;
  }

  /** Treffer rücken an die jüngste Stelle. */
  get(key: string): V | undefined {
    const e = this.map.get(key);
    if (!e) {
      this.misses++;
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, e);
    this.hits++;
    return e.value;
  }

  has(key: string) {
    return this.map.has(key);
  }

  set(key: string, value: V, bytes: number) {
    const old = this.map.get(key);
    if (old) {
      this.total -= old.bytes;
      this.map.delete(key);
      if (old.value !== value) this.onEvict?.(old.value);
    }
    if (bytes > this.maxBytes) {
      this.onEvict?.(value); // passt nie hinein
      return false;
    }
    this.map.set(key, { value, bytes });
    this.total += bytes;
    this.trim();
    return true;
  }

  private trim() {
    while (this.map.size > this.maxEntries || this.total > this.maxBytes) {
      const k = this.map.keys().next().value as string | undefined;
      if (k === undefined) break;
      const e = this.map.get(k)!;
      this.map.delete(k);
      this.total -= e.bytes;
      this.onEvict?.(e.value);
    }
  }

  setLimits(maxBytes: number, maxEntries: number) {
    this.maxBytes = maxBytes;
    this.maxEntries = maxEntries;
    this.trim();
  }

  /** Eintrag entfernen */
  drop(key: string) {
    const e = this.map.get(key);
    if (!e) return;
    this.map.delete(key);
    this.total -= e.bytes;
    this.onEvict?.(e.value);
  }

  clear() {
    for (const e of this.map.values()) this.onEvict?.(e.value);
    this.map.clear();
    this.total = 0;
  }
}
