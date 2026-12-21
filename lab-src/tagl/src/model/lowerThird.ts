/**
 * Einblender-Modell ohne Zeichnen: Defaults/Migration, Animations-Fortschritt, Vorlagen (Stil extrahieren/anwenden,
 * Verwaltung eigener Vorlagen). Rein und testbar – das Zeichnen steckt in graphics/lowerThirds.ts.
 */
import type { CustomLowerThirdTemplate, LowerThirdAlign, LowerThirdAnim, LowerThirdContent, LowerThirdStyle, LowerThirdTemplateId } from './types';
import { applyEase } from './keyframes';

export const LT_DEFAULT_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const LT_ANIMS: { value: LowerThirdAnim; label: string }[] = [
  { value: 'none', label: 'Keine' },
  { value: 'fade', label: 'Überblenden' },
  { value: 'slideLeft', label: 'Von links schieben' },
  { value: 'slideUp', label: 'Von unten schieben' },
  { value: 'wipe', label: 'Wischen' },
  { value: 'pop', label: 'Aufpoppen' },
];
export const LT_ALIGNS: { value: LowerThirdAlign; label: string }[] = [
  { value: 'left', label: 'Links' },
  { value: 'center', label: 'Mitte' },
  { value: 'right', label: 'Rechts' },
];
const ANIMS = new Set<string>(LT_ANIMS.map((a) => a.value));
const ALIGNS = new Set<string>(LT_ALIGNS.map((a) => a.value));
const TEMPLATES: LowerThirdTemplateId[] = ['bar', 'minimal', 'box', 'callout'];

/** Wertebereiche (UI und Clamping) */
export const LT_LIMITS = {
  titleSize: [16, 200],
  fontWeight: [100, 900],
  lineHeight: [0.9, 2],
  padding: [0, 120],
  radius: [0, 80],
  anim: [0, 120],
  opacity: [0, 1],
} as const;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string) => (typeof v === 'string' ? v : d);
const color = (v: unknown, d: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : d);

/** Vorlagen-spezifische Standardwerte für Felder, die ältere Dateien nicht kennen. */
function templateDefaults(t: LowerThirdTemplateId, size: number, textColor: string, accent: string) {
  return {
    tagColor: t === 'box' ? '#ffffff' : accent,
    subColor: textColor,
    fontWeight: 700,
    lineHeight: 1.2,
    padding: Math.round(size * 0.45),
    radius: t === 'callout' ? Math.round(size * 0.35) : 0,
    align: 'left' as LowerThirdAlign,
    anim: ({ bar: 'wipe', minimal: 'slideUp', box: 'fade', callout: 'pop' } as const)[t] as LowerThirdAnim,
  };
}

/** Ergänzt fehlende Felder (alte Dateien) und klemmt alle Werte. Gibt ein neues Objekt zurück. */
export function normalizeLowerThird(raw: Partial<LowerThirdContent> | undefined | null): LowerThirdContent {
  const r = (raw ?? {}) as Partial<LowerThirdContent>;
  const template = TEMPLATES.includes(r.template as LowerThirdTemplateId) ? (r.template as LowerThirdTemplateId) : 'bar';
  const titleSize = clamp(num(r.titleSize, 54), ...LT_LIMITS.titleSize);
  const accent = color(r.accent, '#ff4d4f');
  const textColor = color(r.textColor, '#ffffff');
  const d = templateDefaults(template, titleSize, textColor, accent);
  return {
    template,
    title: str(r.title, ''),
    subtitle: str(r.subtitle, ''),
    tag: str(r.tag, ''),
    accent,
    textColor,
    subColor: color(r.subColor, d.subColor),
    tagColor: color(r.tagColor, d.tagColor),
    bgColor: color(r.bgColor, '#0f1116'),
    bgOpacity: clamp(num(r.bgOpacity, 0.88), 0, 1),
    fontFamily: str(r.fontFamily, LT_DEFAULT_FONT) || LT_DEFAULT_FONT,
    titleSize,
    fontWeight: Math.round(clamp(num(r.fontWeight, d.fontWeight), ...LT_LIMITS.fontWeight) / 100) * 100,
    lineHeight: clamp(num(r.lineHeight, d.lineHeight), ...LT_LIMITS.lineHeight),
    padding: clamp(num(r.padding, d.padding), ...LT_LIMITS.padding),
    radius: clamp(num(r.radius, d.radius), ...LT_LIMITS.radius),
    align: ALIGNS.has(r.align as string) ? (r.align as LowerThirdAlign) : d.align,
    anim: ANIMS.has(r.anim as string) ? (r.anim as LowerThirdAnim) : d.anim,
    animIn: Math.round(clamp(num(r.animIn, 12), ...LT_LIMITS.anim)),
    animOut: Math.round(clamp(num(r.animOut, 12), ...LT_LIMITS.anim)),
  };
}

/* --------------------------------------------------------------- Animation */

/** Linearer Fortschritt der Ein-/Ausblendung für einen Clip-Frame (`local` = Frame relativ zum Clip-Anfang). */
export function lowerThirdProgress(local: number, duration: number, animIn: number, animOut: number): { pin: number; pout: number } {
  const c = (v: number) => Math.min(1, Math.max(0, v));
  return {
    pin: animIn > 0 ? c(local / animIn) : 1,
    pout: animOut > 0 ? c((local - (duration - animOut)) / animOut) : 0,
  };
}

const easeOutBack = (t: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

export interface AnimState {
  /** Sichtbarkeit gesamt 0..1 (nach Easing) */
  p: number;
  alpha: number;
  /** Verschiebung in Vielfachen der Breite / Höhe der Grafik */
  dx: number;
  dy: number;
  /** Anteil der Breite, der sichtbar ist (Wischen), sonst 1 */
  reveal: number;
  scale: number;
}

/** Position/Deckkraft/Grösse der Grafik aus dem linearen Ein-/Ausblend-Fortschritt. Easing: keyframes.applyEase. */
export function lowerThirdAnimState(anim: LowerThirdAnim, pin: number, pout: number): AnimState {
  if (anim === 'none') return { p: 1, alpha: 1, dx: 0, dy: 0, reveal: 1, scale: 1 };
  const pi = applyEase('easeInOut', pin);
  const po = applyEase('easeInOut', pout);
  const p = Math.max(0, Math.min(pi, 1 - po));
  const s: AnimState = { p, alpha: 1, dx: 0, dy: 0, reveal: 1, scale: 1 };
  switch (anim) {
    case 'fade':
      s.alpha = p;
      break;
    case 'slideLeft':
      s.alpha = p;
      s.dx = (p - 1) * 0.45;
      break;
    case 'slideUp':
      s.alpha = p;
      s.dy = (1 - p) * 0.6;
      break;
    case 'wipe':
      s.reveal = p;
      break;
    case 'pop': {
      const k = Math.min(1, pin) >= 1 ? 1 : easeOutBack(Math.min(1, pin));
      s.alpha = p;
      s.scale = 0.8 + 0.2 * (pout > 0 ? 1 - po : k);
      break;
    }
  }
  return s;
}

/* ----------------------------------------------------------------- Vorlagen */

/** Stil + Animation ohne Texte. */
export function extractStyle(c: LowerThirdContent): LowerThirdStyle {
  const { title: _t, subtitle: _s, tag: _g, ...style } = normalizeLowerThird(c);
  return style;
}

/** Wendet eine Vorlage an und behält die Texte des Clips. */
export function applyStyle(c: LowerThirdContent, style: LowerThirdStyle): LowerThirdContent {
  return normalizeLowerThird({ ...style, title: c.title, subtitle: c.subtitle, tag: c.tag });
}

const newTemplateId = () => `ltt_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-3)}`;

export function createTemplate(list: CustomLowerThirdTemplate[], name: string, from: LowerThirdContent): CustomLowerThirdTemplate[] {
  const n = uniqueName(list, name.trim() || 'Eigene Vorlage');
  return [...list, { id: newTemplateId(), name: n, style: extractStyle(from) }];
}
export function renameTemplate(list: CustomLowerThirdTemplate[], id: string, name: string): CustomLowerThirdTemplate[] {
  const clean = name.trim();
  if (!clean) return list;
  return list.map((t) => (t.id === id ? { ...t, name: uniqueName(list.filter((x) => x.id !== id), clean) } : t));
}
export function duplicateTemplate(list: CustomLowerThirdTemplate[], id: string): CustomLowerThirdTemplate[] {
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return list;
  const copy = { id: newTemplateId(), name: uniqueName(list, `${list[i].name} Kopie`), style: { ...list[i].style } };
  return [...list.slice(0, i + 1), copy, ...list.slice(i + 1)];
}
export function deleteTemplate(list: CustomLowerThirdTemplate[], id: string): CustomLowerThirdTemplate[] {
  return list.filter((t) => t.id !== id);
}
function uniqueName(list: CustomLowerThirdTemplate[], name: string): string {
  const taken = new Set(list.map((t) => t.name));
  if (!taken.has(name)) return name;
  let i = 2;
  while (taken.has(`${name} ${i}`)) i++;
  return `${name} ${i}`;
}

/* ------------------------------------------------------------ Speicherformat */

export const TEMPLATE_STORAGE_KEY = 'nle.lowerThirdTemplates.v1';
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function serializeTemplates(list: CustomLowerThirdTemplate[]): string {
  return JSON.stringify({ format: 'nle-lt-templates', version: 1, templates: list });
}

/** Liest Vorlagen robust ein: unbrauchbare Einträge werden verworfen, Stile normalisiert. */
export function parseTemplates(text: string | null | undefined): CustomLowerThirdTemplate[] {
  if (!text) return [];
  try {
    const raw = JSON.parse(text);
    const arr = Array.isArray(raw) ? raw : raw?.templates;
    if (!Array.isArray(arr)) return [];
    const out: CustomLowerThirdTemplate[] = [];
    const ids = new Set<string>();
    for (const t of arr) {
      if (!t || typeof t.name !== 'string' || typeof t.style !== 'object' || !t.style) continue;
      const id = typeof t.id === 'string' && !ids.has(t.id) ? t.id : newTemplateId();
      ids.add(id);
      out.push({ id, name: t.name.slice(0, 80) || 'Vorlage', style: extractStyle(normalizeLowerThird(t.style)) });
    }
    return out;
  } catch {
    return [];
  }
}

export function loadTemplates(storage: StorageLike | undefined): CustomLowerThirdTemplate[] {
  try {
    return parseTemplates(storage?.getItem(TEMPLATE_STORAGE_KEY));
  } catch {
    return [];
  }
}
export function saveTemplates(storage: StorageLike | undefined, list: CustomLowerThirdTemplate[]): boolean {
  try {
    storage?.setItem(TEMPLATE_STORAGE_KEY, serializeTemplates(list));
    return !!storage;
  } catch {
    return false; // Speicher voll/gesperrt
  }
}
