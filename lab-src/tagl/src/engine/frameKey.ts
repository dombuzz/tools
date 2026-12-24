/**
 * Inhaltsschlüssel eines Frames (rein). Zwei Frames mit gleichem Schlüssel ergeben dasselbe Bild – unabhängig von
 * Frame-Nummer und Clip-IDs. Grundlage für Vorschau-Cache und das Überspringen unveränderter Export-Frames.
 *
 * Der Schlüssel ist der kanonische Text selbst (kein Hash): so sind Kollisionen ausgeschlossen. Ein Frame ist
 * etwa 0,3–2 KB gross, der Cache hält höchstens einige hundert Einträge.
 *
 * Er enthält alles, was die Pixel bestimmt: Ebenen (Art, Medium, Quellzeit, Transform, Mischmodus, Effekte, Text,
 * Gruppe, Art und Fortschritt eines GPU-Übergangs), Einstellungen der Gruppen und welche in welcher liegt, den Farbraum, die
 * Ausgabegrösse und – falls angegeben – eine Medienversion (z. B. nach Relink).
 * Eine verschachtelte Sequenz steht mit dem ganzen Inhalt ihres Bildes darin, ebenso, was in ihr steckt: Ändert sich dort etwas
 * Sichtbares, gilt ein zwischengespeichertes Bild der äusseren nicht mehr; Änderungen an anderen Stellen lassen es gelten.
 * Er enthält NICHT: Audio, Clip-IDs, den Frame-Index, die Lokalzeit (`localFrame`, nur Anzeige).
 */
import type { FrameState, VisualLayer } from './evaluate';

type Ex = Omit<VisualLayer, 'clipId' | 'localFrame' | 'srcSeconds' | 'nested'> & { srcSeconds?: number; nested?: unknown[] };

function layerKey(L: VisualLayer): Ex {
  const { clipId: _c, localFrame: _l, srcSeconds, nested, ...rest } = L;
  void _c;
  void _l;
  if (nested) return { ...rest, nested: [nested.width, nested.height, ...pictureOf(nested.state)] };
  // Quellzeit bestimmt nur bei Video das Bild; Lower-Third-Fortschritt steckt in pin/pout
  return L.kind === 'video' ? { ...rest, srcSeconds } : rest;
}
const pictureOf = (state: FrameState): unknown[] => [state.visual.map(layerKey), state.groups ?? null, !!state.linear];

export function frameKey(state: FrameState, width: number, height: number, mediaVersion = 0): string {
  return JSON.stringify([width, height, mediaVersion, ...pictureOf(state)]);
}

/** Frames, die sich nicht von selbst ändern dürfen (z. B. weil Medien noch laden), werden nicht gecacht. */
export function frameIsCacheable(state: FrameState, mediaReady: boolean): boolean {
  return mediaReady && !state.visual.some((L) => L.hold === true || (L.nested && !frameIsCacheable(L.nested.state, true)));
}
