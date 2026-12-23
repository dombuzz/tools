/**
 * Ein Satz von Reglerwerten (Kompressor, Bus-Effekte): Bereich und Standard je Wert.
 * Gespeichert wird er nur, wenn etwas vom Standard abweicht; so bleiben Projektdateien ohne ihn unverändert.
 */
export type Range = readonly [number, number];

/** EQ von Spuren und Bussen: ± so viele dB je Band */
export const EQ_RANGE_DB = 12;

export function paramSet<T extends object>(range: Record<keyof T, Range>, def: Readonly<T>) {
  const keys = Object.keys(range) as (keyof T)[];
  /** Vollständige, geklemmte Werte; Fehlendes und Ungültiges wird Standard. */
  const normalize = (raw: Partial<T> | null | undefined): T => {
    const out: T = { ...def };
    for (const k of keys) {
      const v: unknown = raw?.[k];
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.min(range[k][1], Math.max(range[k][0], v)) as T[keyof T];
    }
    return out;
  };
  /** Wie `normalize`; undefined, wenn alles auf Standard steht (dann wird nichts gespeichert). */
  const compact = (raw: unknown): T | undefined => {
    if (!raw || typeof raw !== 'object') return undefined;
    const n = normalize(raw as Partial<T>);
    return keys.some((k) => n[k] !== def[k]) ? n : undefined;
  };
  /** Einzelne Werte ändern; ungültige bleiben, wie sie waren */
  const patch = (old: Partial<T> | undefined, change: Partial<T>): T | undefined =>
    compact({ ...normalize(old), ...Object.fromEntries(Object.entries(change).filter(([, v]) => Number.isFinite(v))) });
  return { normalize, compact, patch };
}
