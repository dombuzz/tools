/**
 * Unterschied zweier JSON-Bäume als kurze Liste von Pfaden, und zurück. Unveränderte Teilbäume erkennt der Vergleich an derselben
 * Referenz (Immer teilt sie), darum kostet er nur so viel, wie sich geändert hat. `undefined` gilt wie in JSON als nicht vorhanden.
 */

type Path = (string | number)[];
/** [Pfad, neuer Wert] setzt, [Pfad] löscht */
export type Patch = ([path: Path, value: unknown] | [path: Path])[];

type Obj = Record<string | number, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null;
/** Lassen sich die beiden Teil für Teil vergleichen? Listen nur bei gleicher Länge, sonst werden sie ganz ersetzt */
const alike = (a: unknown, b: unknown): boolean => (Array.isArray(a) ? Array.isArray(b) && a.length === b.length : isObj(a) && isObj(b) && !Array.isArray(b));

export function diff(a: object, b: object): Patch {
  const out: Patch = [];
  const walk = (x: Obj, y: Obj, path: Path) => {
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
      const [from, to, at] = [x[k], y[k], [...path, k]];
      if (from === to) continue;
      if (to === undefined) out.push([at]);
      else if (alike(from, to)) walk(from as Obj, to as Obj, at);
      else out.push([at, to]);
    }
  };
  walk(a as Obj, b as Obj, []);
  return out;
}

/** Liste anwenden (verändert `base`); wirft, wenn sie nicht zu diesem Baum passt */
export function applyPatch<T extends object>(base: T, patch: Patch): T {
  for (const [path, ...value] of patch) {
    let at: unknown = base;
    for (const k of path.slice(0, -1)) at = isObj(at) && Object.hasOwn(at, k) ? at[k] : undefined;
    if (!isObj(at)) throw new Error(`Pfad ${path.join('.')} fehlt`);
    const key = path[path.length - 1];
    if (value.length) at[key] = value[0];
    else delete at[key];
  }
  return base;
}
