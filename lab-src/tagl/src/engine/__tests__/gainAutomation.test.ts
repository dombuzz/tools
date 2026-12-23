import { describe, expect, it } from 'vitest';
import { gainAtStart, gainReader, scheduleGain, type GainParam } from '../gainAutomation';
import { trackGainAt } from '../../model/audioMix';
import type { Keyframe, Track } from '../../model/types';

/** Nachbau der AudioParam-Zeitachse (nur Setzen und lineare Rampen), wie sie die Web-Audio-Spezifikation rechnet */
class FakeParam implements GainParam {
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

const FPS = 25;
const TOTAL = 400;
const k = (t: number, v: number, extra: Partial<Keyframe> = {}): Keyframe => ({ t, v, ease: 'linear', ...extra });
const track = (gainKeyframes?: Keyframe[], gain = 1) => ({ gain, gainKeyframes }) as Pick<Track, 'gain' | 'gainKeyframes'>;

const CURVES: Record<string, Keyframe[]> = {
  linear: [k(40, 1), k(65, 0.25), k(190, 0.25), k(215, 1)],
  'gehalten (Sprung)': [k(0, 1), k(100, 0.2, { ease: 'hold', interpolation: 'hold' }), k(180, 1.4)],
  Bézier: [k(20, 0.1, { interpolation: 'bezier', bezier: [0.42, 0, 0.58, 1] }), k(140, 1.8, { interpolation: 'bezier', bezier: [0.34, 1.4, 0.64, 1] }), k(300, 0.5)],
  'älteres easeInOut': [k(10, 0, { ease: 'easeInOut' }), k(350, 2)],
  'ein einziger Punkt': [k(120, 0.6)],
  'dicht an dicht': Array.from({ length: 60 }, (_, i) => k(50 + i, i % 2 ? 0.3 : 0.9)),
};

/** Export und Lautheitsmessung (audioRender.ts): am Stück ab `from`, Zeit 0 = Frame `from` */
function offline(t: ReturnType<typeof track>, from: number, total: number) {
  const p = new FakeParam();
  const read = gainReader(t);
  p.setValueAtTime(gainAtStart(read, from), 0);
  scheduleGain(p, read, from, from + total, (f) => (f - from) / FPS);
  return p;
}
/** Wiedergabe (audioPlayer.ts): ab `from`, Uhr beginnt bei `t0`, Vorlauf 1,2 s, geplant bei jedem Bildschirm-Frame */
function live(t: ReturnType<typeof track>, from: number, t0: number, rate = 1) {
  const p = new FakeParam();
  p.setValueAtTime(gainAtStart(gainReader(t), from), t0);
  const timeOf = (f: number) => t0 + (f - from) / (FPS * rate);
  let planned = from;
  for (let frame = from; frame < TOTAL; frame += 1 + (frame % 3)) {
    const until = frame + Math.ceil(1.2 * FPS * rate);
    if (until < planned) continue;
    scheduleGain(p, gainReader(t), planned, until + 1, timeOf);
    planned = until + 1;
  }
  return p;
}

describe('Pegel je Frame', () => {
  it.each(Object.entries(CURVES))('%s: schnelles Lesen gleich wie trackGainAt, auch rückwärts und in Sprüngen', (_, list) => {
    const t = track(list, 0.7);
    const read = gainReader(t);
    const frames = [...Array(TOTAL).keys(), ...[...Array(TOTAL).keys()].reverse(), 300, 5, 399, 0, 120, 121, 119];
    for (const f of frames) expect(read(f)).toBe(trackGainAt(t, f));
  });
  it('ohne Keyframes gilt der feste Spur-Pegel', () => {
    expect([0, 99, 1e6].map(gainReader(track(undefined, 0.4)))).toEqual([0.4, 0.4, 0.4]);
  });
});

describe('Wiedergabe und Export', () => {
  it.each(Object.entries(CURVES))('%s: gleicher Pegel zu jedem Zeitpunkt, von jedem Startpunkt aus', (_, list) => {
    const t = track(list);
    const whole = offline(t, 0, TOTAL);
    for (const from of [0, 1, 39, 52, 100, 101, 139, 200]) {
      const l = live(t, from, 7.25);
      const part = offline(t, from, TOTAL - from); // Export nur In–Out
      for (let s = 0; s <= (TOTAL - from - 1) / FPS; s += 0.0037) {
        const want = whole.at(from / FPS + s);
        expect(l.at(7.25 + s)).toBeCloseTo(want, 9);
        expect(part.at(s)).toBeCloseTo(want, 9);
      }
    }
  });

  it('doppeltes Tempo: derselbe Verlauf in halber Zeit', () => {
    const t = track(CURVES.linear);
    const whole = offline(t, 0, TOTAL);
    const fast = live(t, 0, 0, 2);
    for (let s = 0; s < 7.9; s += 0.013) expect(fast.at(s)).toBeCloseTo(whole.at(2 * s), 9);
  });

  it('auf der Mitte jedes Frames liegt genau der Wert der Kurve', () => {
    for (const list of Object.values(CURVES)) {
      const p = offline(track(list), 0, TOTAL);
      for (let f = 0; f < TOTAL; f++) expect(p.at((f + 0.5) / FPS)).toBeCloseTo(trackGainAt(track(list), f), 9);
    }
  });

  it('gleichbleibende Strecken brauchen keine Punkte, ein Sprung wird zu einer Rampe von einem Frame', () => {
    const hold = offline(track(CURVES['gehalten (Sprung)']), 0, TOTAL);
    const steep = hold.events.filter((e, i, a) => i && a[i - 1].v === 0.2 && e.v === 1.4);
    expect(steep).toHaveLength(1);
    expect(offline(track(CURVES['ein einziger Punkt']), 0, TOTAL).events).toHaveLength(1);
    // zwei Rampen von je 25 Frames und ihre Ränder, nichts dazwischen
    expect(offline(track(CURVES.linear), 0, TOTAL).events.length).toBeLessThan(60);
  });
});
