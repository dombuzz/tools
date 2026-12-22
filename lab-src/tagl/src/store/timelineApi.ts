/** Imperative Schnittstelle der Timeline (Zoom, Sichtbereich) für Kürzel und Befehle. Wird von <Timeline/> gesetzt. */
export const timelineApi = {
  /** um den Faktor zoomen; ohne `clientX` bleibt der Playhead (falls sichtbar) stehen */
  zoomBy: (_factor: number, _clientX?: number) => {},
  /** ganze Sequenz zeigen; nochmals = vorheriger Ausschnitt */
  zoomFit: () => {},
  /** Bereich [a, b) in Frames bildfüllend zeigen */
  zoomTo: (_a: number, _b: number) => {},
  /** um Bildschirmseiten blättern */
  page: (_dir: -1 | 1) => {},
};
