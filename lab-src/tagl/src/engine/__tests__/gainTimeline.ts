/** Nachgebaute Zeitachse eines Gain-Parameters und die beiden Wege, sie zu füllen: am Stück (Export) und in Häppchen (Wiedergabe) */
import { expect } from 'vitest';
import { gainAtStart, gainReader, scheduleGain, type GainParam } from '../gainAutomation';
import type { Track } from '../../model/types';

export const FPS = 25;
type Auto = Pick<Track, 'gain' | 'gainKeyframes'>;

/** Nachbau der AudioParam-Zeitachse (nur Setzen und lineare Rampen), wie sie die Web-Audio-Spezifikation rechnet */
export class FakeParam implements GainParam {
  events: { kind: 'set' | 'ramp'; v: number; t: number }[] = [];
  setValueAtTime(v: number, t: number) {
    this.events.push({ kind: 'set', v, t });
  }
  linearRampToValueAtTime(v: number, t: number) {
    expect(t).toBeGreaterThanOrEqual(this.events.at(-1)!.t); // sonst sortiert der Browser um
    this.events.push({ kind: 'ramp', v, t });
  }
  at(t: number): number {
    let i = this.events.findLastIndex((e) => e.t <= t);
    i = Math.max(0, i);
    const a = this.events[i];
    const b = this.events[i + 1];
    return b?.kind === 'ramp' && t > a.t ? a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t) : a.v;
  }
}

/** Export und Lautheitsmessung (audioRender.ts): am Stück ab `from`, Zeit 0 = Frame `from` */
export function offline(t: Auto, from: number, total: number) {
  const p = new FakeParam();
  const read = gainReader(t);
  p.setValueAtTime(gainAtStart(read, from), 0);
  scheduleGain(p, read, from, from + total, (f) => (f - from) / FPS);
  return p;
}
/** Wiedergabe (audioPlayer.ts): ab `from`, Uhr beginnt bei `t0`, Vorlauf 1,2 s, geplant bei jedem Bildschirm-Frame */
export function live(t: Auto, from: number, t0: number, rate = 1, total = 400) {
  const p = new FakeParam();
  p.setValueAtTime(gainAtStart(gainReader(t), from), t0);
  const timeOf = (f: number) => t0 + (f - from) / (FPS * rate);
  let planned = from;
  for (let frame = from; frame < total; frame += 1 + (frame % 3)) {
    const until = frame + Math.ceil(1.2 * FPS * rate);
    if (until < planned) continue;
    scheduleGain(p, gainReader(t), planned, until + 1, timeOf);
    planned = until + 1;
  }
  return p;
}
