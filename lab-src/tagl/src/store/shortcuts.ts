import { useEffect } from 'react';
import { useUI } from './uiStore';
import { commands } from './commands';
import { keyString } from './commandCore';
import { handleSourceKey, SOURCE_SHORTCUTS } from './sourceActions';

export const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: 'Strg+K', action: 'Befehlspalette: jeden Befehl suchen und ausführen' },
  { keys: '?', action: 'Diese Hilfe öffnen' },
  { keys: 'Leertaste', action: 'Wiedergabe / Pause' },
  { keys: '← / →', action: 'Ein Frame zurück / vor (Umschalt: 10 Frames)' },
  { keys: 'J / K / L', action: 'Rückwärts / Pause / Vorwärts – L bzw. J mehrfach: 1x → 2x → 4x' },
  { keys: '↑ / ↓', action: 'Zum vorigen / nächsten Schnittpunkt' },
  { keys: 'Pos1 / Ende', action: 'Zum Anfang / Ende' },
  { keys: 'S', action: 'Clips am Playhead teilen' },
  { keys: 'V / C', action: 'Auswahl- / Rasierklingen-Werkzeug' },
  { keys: 'R / Y / U', action: 'Roll- / Slip- / Slide-Werkzeug (an der Kante bzw. im Clip ziehen)' },
  { keys: 'Strg+← / →', action: 'Roll am Ende des gewählten Clips: −1 / +1 Frame' },
  { keys: 'Strg+Umschalt+← / →  ·  Alt+Umschalt+← / →', action: 'Slip −1 / +1 Frame · Slide −1 / +1 Frame des gewählten Clips' },
  { keys: 'Strg+, / Strg+.', action: 'Drei-Punkt-Schnitt: Playhead = Timeline-Out · gewählten Clip durch Quelle ersetzen' },
  { keys: 'Entf / Rück', action: 'Auswahl löschen (Umschalt: Ripple-Löschen, Lücke schliesst sich)' },
  { keys: 'T', action: 'Standard-Übergang (Cross-Dissolve) an Schnitt der Auswahl / am Playhead' },
  { keys: 'F', action: 'Timeline folgt dem Playhead an/aus' },
  { keys: 'Strg+D', action: 'Auswahl duplizieren' },
  { keys: 'Strg+A', action: 'Alle Clips auswählen' },
  { keys: 'Strg+Z / Strg+Umschalt+Z', action: 'Rückgängig / Wiederholen' },
  { keys: '+ / −  ·  \\', action: 'Timeline zoomen · alles anzeigen' },
  { keys: 'Strg+Mausrad', action: 'Zoom um den Mauszeiger' },
  { keys: 'N', action: 'Magnetisches Einrasten an/aus (Alt beim Ziehen: temporär aus)' },
  { keys: 'Umschalt+L', action: 'Schleife an/aus' },
  { keys: 'Strg+S · Strg+E', action: 'Projekt speichern · Export' },
  ...SOURCE_SHORTCUTS,
];

function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export function useShortcuts() {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const typing = isTyping(e.target);
      const lower = e.key.toLowerCase();

      // Eingabefelder: nur Strg-Kombinationen für Speichern/Export zulassen
      if (typing && !(mod && (lower === 's' || lower === 'e'))) return;

      // Quellmonitor mit Fokus: I/O/J/K/L/Pfeile/Space/,/. gehören ihm
      if (handleSourceKey(e)) {
        e.preventDefault();
        return;
      }

      // Gedrückt gehaltene J/K/L/Leertaste dürfen die Geschwindigkeit nicht hochzählen
      if (e.repeat && (lower === 'j' || lower === 'k' || lower === 'l' || e.key === ' ') && !mod) {
        e.preventDefault();
        return;
      }

      const cmd = commands.byKey(keyString(e));
      if (!cmd) return;
      e.preventDefault();
      const r = commands.exec(cmd.id);
      if (!r.ok && r.code === 'error') useUI.getState().toast(r.error, 'error');
    };
    // Leertaste löst bei fokussierten Buttons sonst beim Loslassen einen Klick aus
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ' && !isTyping(e.target)) e.preventDefault();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);
}
