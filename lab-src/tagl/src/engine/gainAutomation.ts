/**
 * Pegelautomation einer Spur als Ablauf für einen AudioParam. Wiedergabe (audioPlayer.ts, stückweise im Voraus) und Export samt
 * Lautheitsmessung (audioRender.ts, am Stück) benutzen dieselben Funktionen und klingen deshalb gleich: Der Pegel eines
 * Frames liegt auf dessen Mitte, dazwischen lineare Rampen – wie bei den Clip-Pegeln. Ein Sprung («Halten») wird so zu einer
 * Rampe von einem Frame und knackst nicht.
 */
import { clampTrackGain } from '../model/audioMix';
import { evalKeyframes } from '../model/keyframes';
import type { Track } from '../model/types';

/** Das Nötige von AudioParam */
export interface GainParam {
  setValueAtTime(value: number, time: number): unknown;
  linearRampToValueAtTime(value: number, time: number): unknown;
}
export type GainReader = (frame: number) => number;

/** Pegel je Frame lesen, gleich wie `trackGainAt`; merkt sich den Abschnitt, damit das Durchlaufen langer Automationen schnell bleibt */
export function gainReader(t: Pick<Track, 'gain' | 'gainKeyframes'>): GainReader {
  const list = t.gainKeyframes ?? [];
  let i = 0;
  let part = list.slice(0, 2);
  return (f) => {
    const was = i;
    while (i > 0 && f < list[i].t) i--;
    while (i < list.length - 1 && f >= list[i + 1].t) i++;
    if (i !== was) part = list.slice(i, i + 2);
    return clampTrackGain(evalKeyframes(part, f, t.gain));
  };
}

/** Wert am Anfang eines Frames: halb auf der Rampe vom vorigen */
export const gainAtStart = (read: GainReader, frame: number) => (read(frame - 1) + read(frame)) / 2;

/**
 * Punkte für die Frames [from, to) setzen; `timeOf` = Zeit eines Frames auf der Uhr des AudioContext. Ob ein Frame einen Punkt braucht,
 * hängt nur von seinen Nachbarn ab: in Stücken geplant entsteht derselbe Ablauf wie am Stück.
 */
export function scheduleGain(param: GainParam, read: GainReader, from: number, to: number, timeOf: (frame: number) => number): void {
  for (let f = from; f < to; f++) {
    const g = read(f);
    if (g === read(f - 1) && g === read(f + 1)) continue; // gleichbleibende Strecke
    param.linearRampToValueAtTime(g, timeOf(f + 0.5));
  }
}
