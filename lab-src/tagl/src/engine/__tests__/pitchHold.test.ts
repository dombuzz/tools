/**
 * «Tonhöhe halten» von der Auswertung bis zum Lautsprecher: Wiedergabe und Export geben dieselben Samples aus, vorwärts, rückwärts, geschnitten,
 * verschachtelt und bei jeder Abtastrate. Gerechnet wird in der Nachbildung aus renderAudio.ts.
 */
import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioReader } from '../audioSources';
import { Buffer, Context } from './renderAudio';

const files = vi.hoisted(() => new Map<string, { url: string; data: Float32Array[]; rate: number; whole?: boolean; reads: number; file: { size: number; arrayBuffer: () => Promise<unknown> } }>());
vi.mock('../mediaRegistry', async (original) => ({ ...(await original<object>()), getRuntime: (id: string) => files.get(id) }));
vi.mock('../audioSources', async (original) => {
  const readers = new Map<string, AudioReader>();
  /** wie der echte: je Datei immer derselbe Leser; `whole` = lässt sich nur am Stück dekodieren */
  const reader = (id: string): AudioReader | null => {
    const f = files.get(id);
    if (!f || f.whole) return null;
    if (!readers.has(f.url)) readers.set(f.url, {
      sampleRate: f.rate, channels: f.data.length, start: 0,
      async *stream(t, end = Infinity) {
        f.reads++;
        for (let i = Math.round(t * f.rate); i < Math.min(f.data[0].length, end * f.rate); i += 7000) yield f.data.map((d) => d.slice(i, i + 7000));
      },
    });
    return readers.get(f.url)!;
  };
  return { ...(await original<object>()), audioReader: async (id: string) => reader(id), audioReaderState: reader };
});

import { planAudioMix, renderAudioMix } from '../../export/audioRender';
import { heldSource, holdId, mixId } from '../../model/clipKinds';
import { createProject } from '../../model/defaults';
import { buildNested } from '../../model/nesting';
import { clipEnd, insertClip, projectDuration, setHoldPitch, splitClip } from '../../model/ops';
import { addSequence } from '../../model/tabs';
import type { MediaClip, Project, SequenceClip } from '../../model/types';
import { audioGraph } from '../audio';
import { audioPlayer } from '../audioPlayer';
import { readRange, reverseStream } from '../audioSources';
import { chainLatencyFrames } from '../dsp';
import { makeEvaluator } from '../evaluate';
import { useRuntimeVersion } from '../mediaRegistry';
import { sourceReader, sourceVersion } from '../nestedMix';
import { pitchHold } from '../pitchHold';

const RATE = 48_000, EXACT = 1e-6;
const never = new AbortController().signal;
let url = 0;
function put(id: string, data: Float32Array[], rate = RATE, whole = false) {
  files.set(id, { url: `blob:${++url}`, data, rate, whole, reads: 0, file: { size: 1000, arrayBuffer: async () => id } });
  useRuntimeVersion.getState().bump();
}
/** Klangfolge: je Sekunde ein anderer Ton (200 + 40·k Hz), rechts leiser */
const steps = (seconds: number, rate = RATE) => {
  const left = Float32Array.from({ length: seconds * rate }, (_, i) => { const k = Math.floor(i / rate), t = i / rate - k; return 0.3 * Math.min(1, t * 40, (1 - t) * 40) * Math.sin(2 * Math.PI * (200 + 40 * k) * t); });
  return [left, left.map((v) => v * 0.6)];
};
const LONG = steps(24);

beforeEach(() => {
  vi.stubGlobal('OfflineAudioContext', Context);
  Context.decode = (id) => {
    const f = files.get(id as never)!, b = new Buffer(2, f.data[0].length, f.rate);
    f.data.forEach((d, c) => b.copyToChannel(d, c));
    return b;
  };
  put('a', LONG);
});
afterEach(() => vi.unstubAllGlobals());

const track = (p: Project) => p.tracks.find((t) => t.kind === 'audio')!.id;
/** Projekt mit einem Clip bei anderem Tempo */
function scene(over: Partial<MediaClip> = {}): Project {
  const p = createProject({ fps: 25 });
  p.assets.a = { id: 'a', name: 'a.wav', kind: 'audio', size: 1, lastModified: 0, duration: 24 };
  p.clips.x = {
    id: 'x', kind: 'audio', assetId: 'a', trackId: track(p), name: 'a', start: 0, duration: 200, srcIn: 25, speed: 1.5, holdPitch: true, reverse: false, fadeIn: 0, fadeOut: 0, gain: 1,
    transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, keyframes: {}, ...over,
  };
  return p;
}
const mixOf = async (p: Project, from = 0, frames = projectDuration(p) - from) => (await renderAudioMix(p, planAudioMix(p, frames, undefined, from), never)).channels!;
function apart(a: ArrayLike<number>[], b: ArrayLike<number>[], shift = 0, to = Infinity) {
  let max = 0;
  for (const c of [0, 1]) for (let i = 0; i < Math.min(b[c].length, a[c].length - shift, to); i++) max = Math.max(max, Math.abs(a[c][i + shift] - b[c][i]));
  return max;
}
/** Schwingungen je Sekunde zwischen `a` und `b` (s) */
function pitch(d: ArrayLike<number>, a: number, b: number): number {
  const at: number[] = [];
  for (let i = Math.round(a * RATE); i < b * RATE; i++) if (d[i] < 0 && d[i + 1] >= 0) at.push(i + d[i] / (d[i] - d[i + 1]));
  return ((at.length - 1) * RATE) / (at[at.length - 1] - at[0]);
}
/** Ton der Sekunde `k` der Quelle in der Ausgabe, wenn die Quelle ab Sekunde `from` mit `speed` läuft */
const heard = (d: ArrayLike<number>, k: number, from: number, speed: number) => pitch(d, (k + 0.3 - from) / speed, (k + 0.7 - from) / speed);

describe('Auswertung', () => {
  const at = (p: Project, f: number) => makeEvaluator(p, 'sound')(f).audio[0];
  it('ohne Schalter und bei Tempo 1 bleibt alles, wie es war', () => {
    const plain = scene({ holdPitch: undefined });
    expect(at(plain, 10)).toMatchObject({ assetId: 'a', rate: 1.5, srcSeconds: (25 + 15) / 25 });
    const same = scene({ speed: 1 });
    expect(at(same, 10)).toEqual(at(produce(same, (d) => void delete (d.clips.x as MediaClip).holdPitch), 10));
  });
  it('mit Schalter ist die Quelle schon im richtigen Tempo; ihre Zeit fällt auf ganze Samples', () => {
    for (const reverse of [false, true]) for (const speed of [0.1, 1.1, 1.5015, 10]) {
      const a = at(scene({ speed, reverse, srcIn: 100, duration: 20 }), 7);
      const src = reverse ? 100 + (20 - 7) * speed : 100 + 7 * speed;
      expect(a).toMatchObject({ assetId: holdId('a', speed), rate: 1, reverse });
      expect(a.srcSeconds).toBeCloseTo(src / 25 / speed, 4);
      expect(a.srcSeconds * RATE).toBeCloseTo(Math.round(a.srcSeconds * RATE), 6);
    }
    expect(heldSource(holdId(mixId('s:1'), 1.25))).toEqual({ source: 'seq:s:1', speed: 1.25 });
    expect(heldSource('a')).toBeNull();
  });
});

describe('Export', () => {
  it('jede Sekunde der Quelle klingt in ihrer eigenen Höhe, zur richtigen Zeit; ohne Schalter um das Tempo verschoben', async () => {
    for (const speed of [0.5, 0.8, 1.5, 3]) {
      const x = (await mixOf(scene({ speed, duration: Math.round(200 / speed) })))[0], y = (await mixOf(scene({ speed, duration: Math.round(200 / speed), holdPitch: undefined })))[0];
      for (const k of [1, 4, 7]) {
        expect(heard(x, k, 1, speed) / (200 + 40 * k), `Sekunde ${k} bei ${speed}`).toBeCloseTo(1, 1.7);
        expect(heard(y, k, 1, speed) / (200 + 40 * k)).toBeCloseTo(speed, 1);
      }
    }
  });
  it('rückwärts genauso, nur vom Ende her', async () => {
    const speed = 1.25, p = scene({ speed, reverse: true, duration: 200, srcIn: 25 }), x = (await mixOf(p))[0];
    const end = (25 + 200 * speed) / 25;
    for (const k of [3, 7, 10]) expect(pitch(x, (end - k - 0.7) / speed, (end - k - 0.3) / speed) / (200 + 40 * k)).toBeCloseTo(1, 1.7);
  });
  it('schneiden, trimmen und verschieben ändern am Klang nichts', async () => {
    const p = scene(), whole = await mixOf(p);
    expect(apart(await mixOf(produce(p, (d) => void splitClip(d, 'x', 83))), whole)).toBeLessThan(EXACT);
    expect(apart(whole, await mixOf(scene({ start: 0, srcIn: 25 + 60 * 1.5, duration: 100 })), (60 * RATE) / 25)).toBeLessThan(EXACT);
    expect(apart(await mixOf(p, 70), await mixOf(scene({ srcIn: 25 + 70 * 1.5, duration: 130 })))).toBeLessThan(EXACT);
  });
  it('Medien mit anderer Abtastrate und solche, die sich nur am Stück dekodieren lassen', async () => {
    const whole = await mixOf(scene());
    for (const rate of [44_100, 16_000]) {
      put('a', steps(24, rate), rate);
      const x = (await mixOf(scene()))[0];
      for (const k of [2, 9]) expect(heard(x, k, 1, 1.5) / (200 + 40 * k), `${rate}`).toBeCloseTo(1, 1.7);
    }
    put('a', LONG, RATE, true);
    expect(apart(await mixOf(scene()), whole)).toBeLessThan(EXACT);
    files.delete('a');
    const r = await renderAudioMix(scene(), planAudioMix(scene(), 50), never);
    expect(r).toEqual({ channels: null, warnings: ['Ton von «a.wav» fehlt (Medium offline).'] });
  });
  it('verschachtelt: innen gehalten, aussen gehalten, beides', async () => {
    for (const [inner, outer] of [[1.5, 1], [1, 1.5], [1.25, 1.6]]) {
      const p = scene({ speed: inner, srcIn: 0, duration: Math.round(300 / inner) });
      p.sequences = undefined;
      const h = addSequence(p, 'Aussen'), b = p.sequences!.find((s) => s.id !== h)!.id;
      const [c] = buildNested(p, b, 0, null, track(p)) as SequenceClip[];
      insertClip(p, { ...c, speed: outer, holdPitch: true, duration: Math.floor(300 / inner / outer) }, 0);
      const x = (await mixOf(p))[0];
      for (const k of [1, 5, 10]) expect(heard(x, k, 0, inner * outer) / (200 + 40 * k), `${inner} × ${outer}`).toBeCloseTo(1, 1.7);
    }
  });
  it('bricht auf Wunsch mittendrin ab', async () => {
    const stop = new AbortController(), p = scene({ duration: 380 }), run = renderAudioMix(p, planAudioMix(p, 380), stop.signal);
    stop.abort();
    await expect(run).rejects.toThrow();
  });
});

describe('Leser', () => {
  const reader = async (p: Project, id = 'x') => (await sourceReader(p, holdId('a', p.clips[id].speed!)))!;
  it('jede Stelle ist gleich, egal wo man einsteigt, auch über Abschnitte hinweg und rückwärts', async () => {
    const r = await reader(scene()), whole = await readRange(r, 0, 12);
    for (const [a, b] of [[0.3, 1], [3.9, 4.2], [7.123, 9]]) (await readRange(r, a, b)).forEach((d, c) => expect(d).toEqual(whole[c].slice(Math.round(a * RATE), Math.round(a * RATE) + d.length)));
    let at = 9 * RATE;
    for await (const part of reverseStream(r, 9)) {
      for (let i = 0; i < part[0].length; i += 991) expect(part[0][i]).toBe(whole[0][at - 1 - i]);
      at -= part[0].length;
    }
    expect(at).toBe(0);
  });
  it('hört mit der Quelle auf', async () => {
    const r = await reader(scene());
    let n = 0;
    for await (const part of r.stream(0)) n += part[0].length;
    expect(n).toBe(16 * RATE);
    expect(await r.stream(17).next()).toMatchObject({ done: true });
  });
  it('rechnet nichts zweimal; andere Medien, Tempi und neu verknüpfte Dateien sind eigene Fassungen', async () => {
    const p = scene(), r = await reader(p);
    await readRange(r, 0, 3);
    const { reads } = files.get('a')!;
    await readRange(r, 1, 2);
    expect(files.get('a')!.reads).toBe(reads);
    expect(await reader(p)).toBe(r);
    expect(await reader(scene({ speed: 1.6 }))).not.toBe(r);
    expect(sourceVersion(p, holdId('a', 1.5))).not.toBe(sourceVersion(p, holdId('a', 1.6)));
    put('a', LONG);
    expect(await reader(p)).not.toBe(r);
  });
  it('bei 44,1 kHz schliessen die umgerechneten Abschnitte ohne Knick aneinander', async () => {
    const rate = 44_100, x = Float32Array.from({ length: 20 * rate }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 330 * i) / rate));
    const r = pitchHold({ sampleRate: rate, channels: 1, start: 0, async *stream(t, end = Infinity) { yield [x.slice(Math.round(t * rate), Math.min(x.length, Math.round(end * rate)))]; } }, 1.2);
    const [y] = await readRange(r, 0, 13);
    let bend = 0;
    for (let i = 2000; i < y.length - 2000; i++) bend = Math.max(bend, Math.abs(y[i - 1] - 2 * y[i] + y[i + 1]));
    expect(bend).toBeLessThan(0.5 * (2 * Math.PI * 330 / RATE) ** 2 * 1.3);
  });
});

describe('Wiedergabe', () => {
  let ctx: Context;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { AudioContext: Context });
    (audioGraph as any)._ctx = null;
    ctx = audioGraph.ctx as unknown as Context;
  });
  afterEach(() => {
    audioPlayer.stop();
    vi.useRealTimers();
  });
  async function play(p: Project, frame: number, seconds: number, during?: (at: number) => Project | void) {
    let now = p;
    audioGraph.syncMix(p, false);
    ctx.currentTime = 1;
    await audioPlayer.cue(p, [frame]);
    const begin = 1.1;
    audioPlayer.start(p, frame, 1, begin);
    for (let t = 1; t < begin + seconds + 0.1; t += 0.02) {
      ctx.currentTime = t;
      const at = frame + Math.max(0, t - begin) * p.fps;
      const next = during?.(at);
      if (next) audioPlayer.update((now = next), at);
      audioPlayer.tick(at);
      await vi.advanceTimersByTimeAsync(20);
    }
    const from = Math.ceil(audioPlayer.timeOf(frame) * RATE - 1e-6) + chainLatencyFrames(RATE);
    audioPlayer.stop();
    return ctx.render(from + Math.round(seconds * RATE)).map((d) => d.subarray(from));
  }
  it('gibt Sample für Sample aus, was der Export schreibt: vorwärts, rückwärts, langsam, schnell, auch mitten hinein gestartet', async () => {
    for (const [over, frame] of [[{}, 0], [{}, 90], [{ reverse: true }, 0], [{ reverse: true, speed: 0.7 }, 40], [{ speed: 4, srcIn: 0, duration: 140 }, 10], [{ speed: 1.1, gain: 0.7 }, 3]] as const) {
      (audioGraph as any)._ctx = null;
      ctx = audioGraph.ctx as unknown as Context;
      const p = scene(over), exported = await mixOf(p), live = await play(p, frame, 3);
      expect(Math.max(...live[0].slice(0, RATE).map(Math.abs))).toBeGreaterThan(0.05);
      expect(apart(exported, live, (frame * RATE) / 25), JSON.stringify([over, frame])).toBeLessThan(EXACT);
    }
  });
  it('umschalten während der Wiedergabe gilt sofort', async () => {
    const p = scene({ holdPitch: undefined }), q = produce(p, (d) => void setHoldPitch(d, 'x', true));
    let done = false;
    const live = await play(p, 0, 4, (at) => {
      if (done || at < 40) return;
      done = true;
      return q;
    });
    const [before, after] = [await mixOf(p), await mixOf(q)];
    expect(apart(live, before, 0, 1.55 * RATE)).toBeLessThan(2e-3);
    expect(apart([live[0].slice(2 * RATE), live[1].slice(2 * RATE)], [after[0].slice(2 * RATE, 3.9 * RATE), after[1].slice(2 * RATE, 3.9 * RATE)])).toBeLessThan(EXACT);
    expect(clipEnd(p.clips.x)).toBe(200);
  });
  it('läuft über den AudioContext, sobald sich das Medium dahinter lesen lässt', () => {
    expect(audioPlayer.handles(holdId('a', 1.5))).toBe(true);
    expect(audioPlayer.handles(holdId(mixId('s'), 1.5))).toBe(true);
    put('a', LONG, RATE, true);
    expect(audioPlayer.handles(holdId('a', 1.5))).toBe(false);
  });
});
