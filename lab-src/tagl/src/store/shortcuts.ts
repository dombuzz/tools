import { useEffect } from 'react';
import { useUI } from './uiStore';
import { commands } from './commands';
import { keyCandidates } from './keys';

/** Mausgesten für die Hilfe (die Tastenkürzel stehen im Befehlsregister) */
export const MOUSE_HELP: { keys: string; action: string }[] = [
  { keys: 'Clip ziehen', action: 'Verschieben, überschreibt am Ziel' },
  { keys: 'Strg + ziehen', action: 'Einfügen: Folgendes rückt auf allen Spuren mit Sync-Sperre nach hinten (Strg schon beim Anfassen: Lücke am Ursprung schliesst sich)' },
  { keys: 'Strg+Alt + ziehen', action: 'Umordnen: herausnehmen und einfügen, nur auf den betroffenen Spuren' },
  { keys: 'Alt + ziehen', action: 'Kopie ablegen' },
  { keys: 'Alt + Medium auf Clip', action: 'Inhalt ersetzen, Position, Länge und Effekte bleiben' },
  { keys: 'Umschalt + ziehen', action: 'Zeitposition halten, nur die Spur wechseln' },
  { keys: 'Leerfläche ziehen', action: 'Rahmenauswahl (Umschalt: zur Auswahl hinzufügen)' },
  { keys: 'Umschalt + Klick', action: 'Clip zur Auswahl hinzufügen/entfernen' },
  { keys: 'Alt + Klick', action: 'Nur Bild oder nur Ton eines verknüpften Clips wählen' },
  { keys: 'Kante ziehen', action: 'Trimmen (Lücke bleibt) · mit Strg: Ripple, direkt auf dem Schnitt: Rollen' },
  { keys: 'Klick auf Kante', action: 'Schnittpunkt wählen, danach Strg+Pfeile, E, Strg+D' },
  { keys: 'Klick auf Lücke', action: 'Lücke wählen, Entf schliesst sie' },
  { keys: 'Doppelklick auf Clip', action: 'Ausschnitt im Quellmonitor öffnen' },
  { keys: 'Rechtsklick', action: 'Menü zu Clip, Lücke, Spur, Zeitleiste oder Monitor' },
  { keys: 'Ziffern + Enter', action: 'Zu diesem Timecode springen (1205 = 12 s 5 Frames)' },
  { keys: '+ / − (Ziffernblock) + Zahl + Enter', action: 'Playhead um so viele Frames versetzen; sind Clips oder ein Schnittpunkt gewählt, diese' },
  { keys: 'Mausrad', action: 'Waagrecht scrollen · Strg: senkrecht · Alt: zoomen' },
  { keys: 'Pegellinie ziehen', action: 'Lautstärke des Clips · Strg+Klick oder Zeichenstift: Keyframe' },
  { keys: 'Deckkraftlinie ziehen', action: 'dasselbe bei Bild-Clips; sichtbar mit dem Zeichenstift oder auf hohen Spuren (Umschalt+=)' },
];

/** Texteingabe? Regler, Häkchen und Farbfelder blockieren die Kürzel nicht. */
function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.tagName === 'INPUT') return !['range', 'checkbox', 'radio', 'button', 'color', 'file'].includes((el as HTMLInputElement).type);
  return el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}
const modalOpen = () => {
  const u = useUI.getState();
  return !!u.dialog || u.showExport || u.showHelp || u.showPalette;
};
const HOLD_ONCE = new Set(['transport.toggle', 'transport.shuttleL', 'transport.shuttleJ', 'transport.shuttleK', 'transport.slowL', 'transport.slowJ', 'panel.maximize']);

export function useShortcuts() {
  useEffect(() => {
    let kHeld = false;
    let byPointer = false;
    const down = (e: KeyboardEvent) => {
      const lower = e.key.toLowerCase();
      // Alt allein öffnet in Windows-Browsern die Menüleiste und nähme der Timeline den Fokus weg
      if (e.key === 'Alt' && !isTyping(e.target)) return e.preventDefault();
      if (isTyping(e.target)) {
        // In Textfeldern gehört die Tastatur dem Feld; nur Speichern, Öffnen und Exportieren bleiben global
        if (!((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && ['s', 'o', 'm'].includes(lower))) return;
      }
      if (modalOpen()) return;
      byPointer = false;
      // Mit Tab angesteuerte Regler behalten ihre Pfeiltasten
      if ((e.target as HTMLInputElement).type === 'range' && /^(Arrow|Home|End|Page)/.test(e.key) && !e.ctrlKey && !e.altKey) return;

      if (lower === 'k' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) kHeld = true;
      // K halten und L/J tippen: Einzelbild, halten: Zeitlupe
      if (kHeld && (lower === 'l' || lower === 'j') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        commands.exec(lower === 'l' ? 'transport.frameForward' : 'transport.frameBack');
        return;
      }
      // Ziffern beginnen wie in Premiere eine Timecode-Eingabe, + und − vom Ziffernblock eine relative
      const digit = e.ctrlKey || e.metaKey || e.altKey ? '' : /^\d$/.test(e.key) ? e.key : e.code === 'NumpadAdd' ? '+' : e.code === 'NumpadSubtract' ? '-' : '';
      if (digit) {
        e.preventDefault();
        return useUI.setState({ tcEntry: digit });
      }
      for (const k of keyCandidates(e)) {
        const cmd = commands.byKey(k);
        if (!cmd) continue;
        e.preventDefault();
        if (e.repeat && HOLD_ONCE.has(cmd.id)) return; // gehaltene Taste zählt die Geschwindigkeit nicht hoch
        const r = commands.exec(cmd.id);
        if (!r.ok && r.code === 'error') useUI.getState().toast(r.error, 'error');
        return;
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k') kHeld = false;
      if (e.key === 'Alt' && !isTyping(e.target)) e.preventDefault();
      // Leertaste löst bei fokussierten Knöpfen sonst beim Loslassen einen Klick aus
      if (e.key === ' ' && !isTyping(e.target)) e.preventDefault();
    };
    // Regler und Auswahllisten geben den Fokus nach der Bedienung ab, damit Leertaste und Kürzel sofort wieder greifen
    const release = (e: Event) => {
      if (!byPointer) return;
      const el = e.target as HTMLElement;
      if (el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && ['range', 'checkbox', 'radio', 'color'].includes(el.type))) setTimeout(() => el.blur(), 0);
    };
    const blurWin = () => (kHeld = false);
    const pointer = () => (byPointer = true);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blurWin);
    document.addEventListener('change', release);
    window.addEventListener('pointerdown', pointer, true);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blurWin);
      document.removeEventListener('change', release);
      window.removeEventListener('pointerdown', pointer, true);
    };
  }, []);
}
