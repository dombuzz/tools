/**
 * Tasten → Kürzel, unabhängig vom Tastaturlayout (rein, testbar). Buchstaben gelten nach dem AUFGEDRUCKTEN Zeichen
 * (Z bleibt Z, auch auf QWERTZ). Satzzeichen gelten nach dem Zeichen und zusätzlich nach ihrer Lage auf der US-Tastatur,
 * für die Premiere die Kürzel vorgibt: so liegen Heben ( ; ) auf «ö» und Extrahieren ( ' ) auf «ä».
 */
import { keyString } from './commandCore';

export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const PUNCT: Record<string, string> = {
  Semicolon: ';', Quote: "'", Backslash: '\\', Equal: '=', Minus: '-', Backquote: '`', Comma: ',', Period: '.', Slash: '/', Space: 'Leertaste',
};

/** Mögliche Kürzel eines Tastendrucks, wichtigstes zuerst. */
export function keyCandidates(e: KeyLike): string[] {
  const code = e.code ?? '';
  // US-Tastatur: Umschalt+«=» liefert «+», gemeint ist aber das Kürzel mit Umschalt (alle Spuren aufklappen)
  const out = code === 'Equal' && e.shiftKey && e.key === '+' && !e.altKey && !e.ctrlKey ? ['umschalt+='] : [keyString(e)];
  const mods = [...(e.ctrlKey || e.metaKey ? ['strg'] : []), ...(e.altKey ? ['alt'] : []), ...(e.shiftKey ? ['umschalt'] : [])];
  const add = (k: string) => {
    const s = [...mods, k].join('+');
    if (!out.includes(s)) out.push(s);
  };
  // AltGr (= Strg+Alt) und die Wahltaste am Mac liefern Sonderzeichen statt des Buchstabens
  if (e.altKey && /^Key[A-Z]$/.test(code) && !/^[a-z]$/i.test(e.key)) add(code[3].toLowerCase());
  if (/^Digit\d$/.test(code)) add(code[5]); // Umschalt+Ziffer: «"», «*» … je nach Layout
  if (code in PUNCT) add(PUNCT[code]);
  return out;
}

const NAMES: Record<string, string> = {
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Delete: 'Entf', Backspace: 'Rück', Home: 'Pos1', End: 'Ende', PageUp: 'Bild ↑', PageDown: 'Bild ↓', Escape: 'Esc',
};
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

/** Anzeigeform eines Kürzels («Strg+Umschalt+K», am Mac «⌘⇧K») */
export function keyLabel(spec: string | null | undefined): string {
  if (!spec) return '';
  // ein «+» als Taste selbst steht am Ende: 'Strg++' oder '+'
  const parts = spec === '+' ? ['+'] : spec.endsWith('++') ? [...spec.slice(0, -2).split('+'), '+'] : spec.split('+');
  const key = parts.pop()!;
  const k = NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  if (isMac) return parts.map((m) => ({ strg: '⌘', alt: '⌥', umschalt: '⇧' })[m.toLowerCase()] ?? m).join('') + k;
  return [...parts, k].join('+');
}
