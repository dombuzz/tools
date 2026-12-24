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
 * Er enthält NICHT: Audio, Clip-IDs, den Frame-Index, die Lokalzeit (`localFrame`, nur Anzeige).
 */
import type { FrameState, VisualLayer } from './evaluate';

type Ex = Omit<VisualLayer, 'clipId' | 'localFrame' | 'srcSeconds'> & { srcSeconds?: number };

function layerKey(L: VisualLayer): Ex {
  const { clipId: _c, localFrame: _l, srcSeconds, ...rest } = L;
  void _c;
  void _l;
  // Quellzeit bestimmt nur bei Video das Bild; Lower-Third-Fortschritt steckt in pin/pout
  return L.kind === 'video' ? { ...rest, srcSeconds } : rest;
}

export function frameKey(state: FrameState, width: number, height: number, mediaVersion = 0): string {
  return JSON.stringify([width, height, mediaVersion, state.visual.map(layerKey), state.groups ?? null, !!state.linear]);
}

/** Frames, die sich nicht von selbst ändern dürfen (z. B. weil Medien noch laden), werden nicht gecacht. */
export function frameIsCacheable(state: FrameState, mediaReady: boolean): boolean {
  return mediaReady && !state.visual.some((L) => L.hold === true);
}
