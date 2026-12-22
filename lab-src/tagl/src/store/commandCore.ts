/**
 * Command-Kern (rein, ohne Store/DOM → testbar): Parameter-Schemas, Validierung, Registry, Tastenzuordnung.
 * Die konkreten Befehle (mit Zugriff auf Stores und Engine) stehen in `commands.ts`.
 */

export type ParamType = 'number' | 'integer' | 'string' | 'boolean';

export interface ParamSpec {
  type: ParamType;
  optional?: boolean;
  min?: number;
  max?: number;
  /** erlaubte Werte (Strings) */
  oneOf?: readonly string[];
  doc?: string;
}
export type ParamSchema = Record<string, ParamSpec>;

export interface CommandDef<P = Record<string, unknown>> {
  id: string;
  label: string;
  group: string;
  params?: ParamSchema;
  /** Vorgabe-Tastenkürzel (Anzeige und Zuordnung), z. B. 'Strg+D', 'Alt+→' */
  key?: string;
  /** weitere Kürzel, die denselben Befehl auslösen */
  alias?: string[];
  run: (params: P) => unknown;
  /** false = momentan nicht ausführbar (z. B. keine Auswahl) */
  enabled?: () => boolean;
}

export class CommandError extends Error {
  constructor(public code: 'unknown' | 'invalid' | 'disabled', message: string) {
    super(message);
  }
}

/** Prüft/normalisiert Eingabeparameter gegen das Schema; wirft CommandError('invalid'). Unbekannte Felder werden abgelehnt. */
export function validateParams(schema: ParamSchema | undefined, input: unknown): Record<string, unknown> {
  const spec = schema ?? {};
  const raw = input === undefined || input === null ? {} : input;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new CommandError('invalid', 'Parameter müssen ein Objekt sein');
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(src)) if (!(k in spec)) throw new CommandError('invalid', `Unbekannter Parameter «${k}»`);
  for (const [k, s] of Object.entries(spec)) {
    const v = src[k];
    if (v === undefined || v === null) {
      if (!s.optional) throw new CommandError('invalid', `Parameter «${k}» fehlt`);
      continue;
    }
    switch (s.type) {
      case 'number':
      case 'integer': {
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new CommandError('invalid', `«${k}» muss eine Zahl sein`);
        if (s.type === 'integer' && !Number.isInteger(v)) throw new CommandError('invalid', `«${k}» muss ganzzahlig sein`);
        if (s.min !== undefined && v < s.min) throw new CommandError('invalid', `«${k}» ist kleiner als ${s.min}`);
        if (s.max !== undefined && v > s.max) throw new CommandError('invalid', `«${k}» ist grösser als ${s.max}`);
        out[k] = v;
        break;
      }
      case 'string':
        if (typeof v !== 'string') throw new CommandError('invalid', `«${k}» muss ein Text sein`);
        if (s.oneOf && !s.oneOf.includes(v)) throw new CommandError('invalid', `«${k}» muss eines von ${s.oneOf.join(', ')} sein`);
        out[k] = v;
        break;
      case 'boolean':
        if (typeof v !== 'boolean') throw new CommandError('invalid', `«${k}» muss wahr/falsch sein`);
        out[k] = v;
        break;
    }
  }
  return out;
}

export class CommandRegistry {
  private map = new Map<string, CommandDef<any>>();

  register<P>(def: CommandDef<P>) {
    if (this.map.has(def.id)) throw new Error(`Befehl «${def.id}» ist bereits registriert`);
    this.map.set(def.id, def);
    return def;
  }

  has(id: string) {
    return this.map.has(id);
  }
  get(id: string) {
    return this.map.get(id);
  }

  /** Beschreibung aller Befehle (JSON-tauglich, für Hilfe, Kürzelliste und Automatisierung). */
  list() {
    return [...this.map.values()].map((c) => ({ id: c.id, label: c.label, group: c.group, key: c.key ?? null, alias: c.alias ?? [], params: c.params ?? {}, enabled: c.enabled ? c.enabled() : true }));
  }

  /** Führt einen Befehl aus. Wirft CommandError bei unbekannter ID, ungültigen Parametern oder wenn gesperrt. */
  run(id: string, input?: unknown): unknown {
    const c = this.map.get(id);
    if (!c) throw new CommandError('unknown', `Unbekannter Befehl «${id}»`);
    const params = validateParams(c.params, input);
    if (c.enabled && !c.enabled()) throw new CommandError('disabled', `Befehl «${id}» ist gerade nicht verfügbar`);
    return c.run(params);
  }

  /** Wie `run`, gibt aber ein JSON-Ergebnis statt einer Ausnahme zurück (für die Steuerschnittstelle). */
  exec(id: string, input?: unknown): { ok: true; result: unknown } | { ok: false; code: CommandError['code'] | 'error'; error: string } {
    try {
      return { ok: true, result: this.run(id, input) ?? null };
    } catch (e) {
      if (e instanceof CommandError) return { ok: false, code: e.code, error: e.message };
      return { ok: false, code: 'error', error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Befehl für einen Tastendruck suchen (Kürzelstring wie von `keyString`). */
  byKey(key: string): CommandDef<any> | undefined {
    for (const c of this.map.values()) if ((c.key && normalizeKey(c.key) === key) || c.alias?.some((a) => normalizeKey(a) === key)) return c;
    return undefined;
  }
}

/** Kanonische Form eines Kürzels: Modifikatoren in fester Reihenfolge, Taste klein. 'Strg' = Ctrl/Cmd. */
export function normalizeKey(spec: string): string {
  // '+' als Taste selbst: '+' oder 'Alt++'
  const plus = spec === '+' || spec.endsWith('++');
  const parts = (plus ? spec.slice(0, spec === '+' ? 0 : -2) : spec).split('+').map((s) => s.trim()).filter(Boolean);
  const mods = new Set<string>();
  let key = plus ? '+' : '';
  for (const p of parts) {
    const l = p.toLowerCase();
    if (l === 'strg' || l === 'ctrl' || l === 'cmd' || l === 'meta') mods.add('strg');
    else if (l === 'alt') mods.add('alt');
    else if (l === 'umschalt' || l === 'shift') mods.add('umschalt');
    else key = p.length === 1 ? p.toLowerCase() : p;
  }
  const order = ['strg', 'alt', 'umschalt'].filter((m) => mods.has(m));
  return [...order, key].join('+');
}

/** Kürzelstring eines Tastendrucks (gleiche Form wie `normalizeKey`). */
export function keyString(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): string {
  const mods: string[] = [];
  if (e.ctrlKey || e.metaKey) mods.push('strg');
  if (e.altKey) mods.push('alt');
  // Umschalt nur bei Nicht-Zeichen-Tasten oder Buchstaben als eigener Modifikator; '+', '_' usw. tragen es selbst
  const isChar = e.key.length === 1 && !/[\p{L}0-9 ]/u.test(e.key);
  if (e.shiftKey && !isChar) mods.push('umschalt');
  const k = e.key === ' ' ? 'Leertaste' : e.key.length === 1 ? e.key.toLowerCase() : e.key;
  return [...mods, k].join('+');
}
