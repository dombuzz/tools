import { describe, expect, it } from 'vitest';
import { MasterClock, frameAt, STALL_SECONDS, MAX_LATENCY } from '../clock';

const run = (c: MasterClock, steps: number, dt: number, audioRate: number, a0 = 100, w0 = 0) => {
  let out = 0;
  for (let i = 1; i <= steps; i++) out = c.tick({ audio: audioRate === null ? null : a0 + i * dt * audioRate, wall: w0 + i * dt });
  return out;
};

describe('MasterClock', () => {
  it('folgt der Audiouhr, nicht der Systemuhr (Audio läuft 0,1 % schneller)', () => {
    const c = new MasterClock();
    c.rebase({ audio: 100, wall: 0 });
    const t = run(c, 600, 1 / 60, 1.001); // 10 s Systemzeit
    expect(t).toBeCloseTo(10.01, 3);
    expect(c.source).toBe('audio');
  });
  it('ohne Audio läuft die Systemuhr', () => {
    const c = new MasterClock();
    c.rebase({ audio: null, wall: 5 });
    expect(c.tick({ audio: null, wall: 6.5 })).toBeCloseTo(1.5);
    expect(c.source).toBe('wall');
  });
  it('steht die Audiouhr (suspendiert), springt die Uhr nach der Karenzzeit auf Systemzeit und bleibt dort', () => {
    const c = new MasterClock();
    c.rebase({ audio: 100, wall: 0 });
    let t = 0;
    for (let i = 1; i <= 120; i++) t = c.tick({ audio: 100, wall: i / 60 }); // 2 s Stillstand
    expect(c.source).toBe('wall');
    expect(t).toBeGreaterThan(2 - STALL_SECONDS - 0.05); // verlorene Zeit höchstens die Karenz
    expect(t).toBeLessThanOrEqual(2.0001);
    // auch wenn Audio später wieder läuft: bis zum nächsten rebase Systemuhr
    const t2 = c.tick({ audio: 105, wall: 2 + 1 / 60 });
    expect(t2 - t).toBeCloseTo(1 / 60, 5);
  });
  it('einzelner Audio-Sprung wird durch Systemzuwachs ersetzt', () => {
    const c = new MasterClock();
    c.rebase({ audio: 100, wall: 0 });
    c.tick({ audio: 100.016, wall: 0.016 });
    const t = c.tick({ audio: 160, wall: 0.032 });
    expect(t).toBeCloseTo(0.032, 5);
  });
  it('Latenz wird abgezogen und begrenzt; nie negativ', () => {
    const c = new MasterClock();
    c.rebase({ audio: 0, wall: 0 }, 0.05);
    expect(c.tick({ audio: 0.03, wall: 0.03 })).toBe(0);
    expect(c.tick({ audio: 0.2, wall: 0.2 })).toBeCloseTo(0.15);
    c.rebase({ audio: 0, wall: 0 }, 9);
    expect(c.latency).toBe(MAX_LATENCY);
  });
  it('frameAt: vorwärts, rückwärts, Tempo', () => {
    expect(frameAt(0, 2, 25, 1)).toBe(50);
    expect(frameAt(100, 1, 25, -2)).toBe(50);
    expect(frameAt(10, 0.999, 25, 1)).toBe(34);
  });
});
