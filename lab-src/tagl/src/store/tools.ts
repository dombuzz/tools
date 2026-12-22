/** Werkzeuge der Timeline in Reihenfolge und mit Tasten wie in Premiere Pro. */
import type { IconName } from '../ui/Icon';
import type { Tool } from './uiStore';

export interface ToolDef {
  id: Tool;
  label: string;
  key: string;
  icon: IconName;
  hint: string;
}

export const TOOLS: ToolDef[] = [
  { id: 'select', label: 'Auswahl', key: 'v', icon: 'cursor', hint: 'Clips wählen, ziehen und an den Kanten trimmen. Leerfläche ziehen = Rahmenauswahl' },
  { id: 'trackFwd', label: 'Spurauswahl vorwärts', key: 'a', icon: 'trackFwd', hint: 'Wählt alles ab dem Klick nach rechts (Umschalt: nur diese Spur)' },
  { id: 'trackBack', label: 'Spurauswahl rückwärts', key: 'Umschalt+a', icon: 'trackBack', hint: 'Wählt alles vom Klick nach links (Umschalt: nur diese Spur)' },
  { id: 'ripple', label: 'Löschen und Lücke schliessen (Ripple)', key: 'b', icon: 'ripple', hint: 'Kante ziehen, alles Folgende rückt mit' },
  { id: 'roll', label: 'Rollen', key: 'n', icon: 'roll', hint: 'Schnitt zwischen zwei Clips verschieben, Gesamtlänge bleibt' },
  { id: 'stretch', label: 'Rate dehnen', key: 'r', icon: 'stretch', hint: 'Kante ziehen ändert das Tempo statt des Ausschnitts' },
  { id: 'razor', label: 'Rasierklinge', key: 'c', icon: 'razor', hint: 'Klick schneidet den Clip (Umschalt: alle Spuren, Alt: ohne verknüpften Ton)' },
  { id: 'slip', label: 'Unterschieben (Slip)', key: 'y', icon: 'slip', hint: 'Anderen Ausschnitt zeigen, Position und Länge bleiben' },
  { id: 'slide', label: 'Verschieben zwischen Nachbarn (Slide)', key: 'u', icon: 'slide', hint: 'Clip verschieben, die Nachbarn geben nach' },
  { id: 'pen', label: 'Zeichenstift', key: 'p', icon: 'pen', hint: 'Klick auf die Pegellinie setzt einen Keyframe' },
  { id: 'hand', label: 'Hand', key: 'h', icon: 'hand', hint: 'Timeline mit der Maus schieben' },
  { id: 'zoom', label: 'Zoom', key: 'z', icon: 'zoomIn', hint: 'Klick vergrössert, Alt+Klick verkleinert, Rahmen ziehen zoomt auf den Bereich' },
  { id: 'text', label: 'Text', key: 't', icon: 'type', hint: 'Klick ins Programmbild setzt einen Text am Playhead' },
];
