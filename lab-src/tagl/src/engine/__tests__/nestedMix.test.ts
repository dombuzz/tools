/**
 * Ton verschachtelter Sequenzen, Sample für Sample: im Export wie der Export der inneren, in der Wiedergabe wie im Export. Gerechnet wird in
 * der Nachbildung aus renderAudio.ts, die Medien sind künstliche Signale.
 */
import { produce } from 'immer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioReader } from '../audioSources';
import { Buffer, Context } from './renderAudio';

const files = vi.hoisted(() => new Map<string, { url: string; data: Float32Array[]; rate: number; file: { size: number; arrayBuffer: () => Promise<unknown> } }>());
vi.mock('../mediaRegistry', async (original) => ({ ...(await original<object>()), getRuntime: (id: string) => files.get(id) }));
vi.mock('../audioSources', async (original) => {
  const reader = (id: string): AudioReader | null => {
    const f = files.get(id);
    if (!f) return null;
    return {
      sampleRate: f.rate, channels: f.data.length, start: 0,
      async *stream(t, end = Infinity) {
        for (let i = Math.round(t * f.rate); i < Math.min(f.data[0].length, end * f.rate); i += 7000) yield f.data.map((d) => d.slice(i, i + 7000));
      },
    };
  };
  return { ...(await original<object>()), audioReader: async (id: string) => reader(id), audioReaderState: reader };
});

import { collectAudioSegments, planAudioMix, renderAudioMix } from '../../export/audioRender';
import { dialogueKey } from '../../export/soundRun';
import { mixId } from '../../model/clipKinds';
import { createProject } from '../../model/defaults';
import { buildNested } from '../../model/nesting';
import { clipEnd, createTextClip, insertClip, projectDuration, setMasterGain, setTrackCompressor, setTrackGain, setTrackSend, setTransition } from '../../model/ops';
import { setClipRole } from '../../model/sound';
import { activate, addSequence, renameSequence, viewOf } from '../../model/tabs';
import type { Clip, MediaClip, Project, SequenceClip } from '../../model/types';
import { audioGraph } from '../audio';
import { audioPlayer } from '../audioPlayer';
import { readRange, reverseStream } from '../audioSources';
import { chainLatencyFrames } from '../dsp';
import { useRuntimeVersion } from '../mediaRegistry';
import { makePeaks, nestedMix, peaksFor, sourceReader, sourceVersion } from '../nestedMix';

const RATE = 48_000;
const never = new AbortController().signal;
let url = 0;
/** 30 Sekunden gefiltertes Rauschen, links und rechts verschieden, leise genug für den Limiter */
function noise(s: number): Float32Array[] {
  return [0, 1].map(() => {
    const out = new Float32Array(30 * RATE);
    for (let i = 0, y = 0; i < out.length; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      out[i] = (y += (s / 2 ** 32 - 0.5 - y) * 0.3) * 0.24;
    }
    return out;
  });
}
const [NOISE_A, NOISE_B] = [noise(1), noise(2)];
/** Künstliches Medium anlegen oder neu verknüpfen */
function put(id: string, data: Float32Array[], rate = RATE) {
  files.set(id, { url: `blob:${++url}`, data, rate, file: { size: 1000, arrayBuffer: async () => id } });
  useRuntimeVersion.getState().bump();
}

beforeEach(() => {
  vi.stubGlobal('OfflineAudioContext', Context);
  Context.decode = (id) => {
    const f = files.get(id as never)!;
    const b = new Buffer(2, f.data[0].length, f.rate);
    f.data.forEach((d, c) => b.copyToChannel(d, c));
    return b;
  };
  put('a', NOISE_A);
  put('b', NOISE_B);
});
afterEach(() => vi.unstubAllGlobals());

const audio = (p: Project, n = 0) => p.tracks.filter((t) => t.kind === 'audio')[n].id;
const clip = (over: Partial<MediaClip> & { trackId: string; duration: number }): MediaClip => ({
  id: 'x', kind: 'audio', assetId: 'a', name: 'a', start: 0, srcIn: 0, speed: 1, reverse: false, fadeIn: 0, fadeOut: 0, gain: 1,
  transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, keyframes: {}, ...over,
});
/** Innere Sequenz B mit Schnitten, Blenden, Automation, Kompressor und Bus; H zeigt sie ab `at` */
function scene({ fps = 25, outer = fps, seconds = 4, at = 10 }: { fps?: number; outer?: number; seconds?: number; at?: number } = {}) {
  const p = createProject({ fps });
  p.assets = Object.fromEntries(['a', 'b'].map((id) => [id, { id, name: `${id}.wav`, kind: 'audio' as const, size: 1, lastModified: 0, duration: 30 }]));
  const b = addSequence(p, 'B');
  const n = Math.round(seconds * fps);
  const put1 = (c: Clip) => insertClip(p, c, c.start);
  put1(clip({ id: 'a1', trackId: audio(p), start: 0, duration: Math.round(n * 0.4), srcIn: 10, fadeIn: 8, gain: 0.8 }));
  put1(clip({ id: 'a2', trackId: audio(p), start: Math.round(n * 0.4), duration: n - Math.round(n * 0.4), srcIn: 50, keyframes: { gain: [{ t: 0, v: 1, ease: 'linear' }, { t: 30, v: 0.4, ease: 'linear' }] } }));
  setTransition(p, 'a2', 'in', { kind: 'dissolve', duration: 10 });
  put1(clip({ id: 'b1', trackId: audio(p, 1), assetId: 'b', start: 5, duration: n - 15, srcIn: 30, speed: 1.25, reverse: true }));
  p.tracks.find((t) => t.id === audio(p, 1))!.gainKeyframes = [{ t: 0, v: 0.3, ease: 'linear' }, { t: n, v: 1, ease: 'linear' }];
  setTrackGain(p, audio(p), 0.7);
  setTrackSend(p, audio(p), 'A', 0.5);
  setMasterGain(p, 0.9);
  const h = addSequence(p, 'H');
  p.fps = outer;
  const [sound] = buildNested(p, b, at, null, audio(p));
  put1(sound);
  return { p, b, h, sound: p.clips[sound.id] as SequenceClip };
}
/** in einer Sequenz etwas ändern, während die andere offen bleibt */
const change = (p: Project, id: string, run: (d: Project) => void) => produce(p, (d) => {
  const now = d.activeSequenceId!;
  activate(d, id);
  run(d);
  activate(d, now);
});
const mixOf = async (p: Project, from = 0, frames = projectDuration(p) - from) => (await renderAudioMix(p, planAudioMix(p, frames, undefined, from), never)).channels!;
/** grösster Unterschied zweier Tonspuren; `shift` = so viele Samples später beginnt `a` */
function apart(a: ArrayLike<number>[], b: ArrayLike<number>[], shift = 0, from = 0, to = Infinity) {
  let max = 0;
  for (const c of [0, 1]) for (let i = from; i < Math.min(b[c].length, a[c].length - shift, to); i++) max = Math.max(max, Math.abs(a[c][i + shift] - b[c][i]));
  return max;
}
const loudest = (x: ArrayLike<number>[], from = 0, to = Infinity) => {
  let max = 0;
  for (const d of x) for (let i = from; i < Math.min(d.length, to); i++) max = Math.max(max, Math.abs(d[i]));
  return max;
};
/** 24-Bit-Genauigkeit: darunter liegt nur noch das Runden der Zwischenwerte */
const EXACT = 1e-6;

describe('Export', () => {
  it('die verschachtelte Sequenz klingt genau wie ihr eigener Export, an der richtigen Stelle', async () => {
    for (const fps of [25, 30, 50]) {
      const { p, b } = scene({ fps });
      const [outer, inner] = [await mixOf(p), await mixOf(viewOf(p, b)!)];
      const start = (10 * RATE) / fps;
      expect(loudest(inner)).toBeGreaterThan(0.05);
      expect(loudest(outer, 0, start)).toBe(0);
      expect(apart(outer, inner, start)).toBeLessThan(EXACT);
      expect(apart(outer, inner, start + 1)).toBeGreaterThan(0.01); // schon ein Sample daneben fiele auf
    }
  });
  it('jede Stufe gleicht ihre 12 ms selbst aus: dreifach verschachtelt sitzt alles noch auf dem Sample', async () => {
    const { p, b, h } = scene({ seconds: 2 });
    const inner = await mixOf(viewOf(p, b)!);
    let last = h;
    for (const name of ['I', 'J']) {
      const next = addSequence(p, name);
      insertClip(p, buildNested(p, last, 5, null, audio(p))[0], 5);
      last = next;
    }
    const outer = await mixOf(p);
    expect(apart(outer, inner, (20 * RATE) / 25)).toBeLessThan(EXACT);
  });
  it('Ausschnitt, Tempo, Richtung, Blenden und Kanalzug wirken wie auf ein Medium mit demselben Ton', async () => {
    const { p, b, sound } = scene();
    put('fertig', (await mixOf(viewOf(p, b)!)).map((d) => Float32Array.from(d)));
    p.assets.fertig = { ...p.assets.a, id: 'fertig', duration: 4 };
    for (const [srcIn, speed, reverse] of [[0, 1, false], [13, 1, false], [20, 2, false], [20, 0.5, false], [0, 1, true], [7, 1.5, true]] as const) {
      const duration = Math.floor((100 - srcIn) / speed) - 3;
      const extra = { srcIn, speed, reverse, duration, fadeIn: 6, fadeOut: 9, keyframes: { gain: [{ t: 0, v: 0.5, ease: 'linear' as const }, { t: 40, v: 1, ease: 'linear' as const }] } };
      const as = (c: Clip): Project => produce(p, (d) => {
        d.clips = { [c.id]: c };
        setTrackCompressor(d, c.trackId, { threshold: -30, ratio: 3, makeup: 2 });
        setTrackGain(d, c.trackId, 0.6);
      });
      const [nested, flat] = [await mixOf(as({ ...sound, ...extra } as Clip)), await mixOf(as(clip({ ...extra, assetId: 'fertig', trackId: sound.trackId, start: sound.start })))];
      expect(loudest(nested)).toBeGreaterThan(0.02);
      expect(apart(nested, flat), `${srcIn} ${speed} ${reverse}`).toBeLessThan(EXACT);
    }
  });
  it('lange Sequenzen entstehen in Stücken, die nahtlos aneinander schliessen, auch bei krummen Bildraten', async () => {
    for (const fps of [25, 29.97, 23.976]) {
      const { p, b } = scene({ fps, seconds: 21 });
      const view = viewOf(p, b)!;
      const whole = await mixOf(view);
      const mix = nestedMix(p, b)!;
      expect(mix.length).toBe(Math.round((projectDuration(view) / fps) * RATE));
      const parts: Float32Array[][] = [];
      for await (const x of mix.stream(0)) parts.push(x);
      expect(parts.reduce((n, x) => n + x[0].length, 0)).toBe(mix.length);
      const joined = [0, 1].map((c) => {
        const out = new Float32Array(mix.length);
        let at = 0;
        for (const x of parts) {
          out.set(x[c], at);
          at += x[c].length;
        }
        return out;
      });
      expect(apart(joined, whole), `${fps}`).toBeLessThan(EXACT);
      // ab irgendwo gelesen dasselbe, auch dicht an den Stückgrenzen, die bei krummen Raten neben den ganzen fünf Sekunden liegen
      for (const t of [0.7, 4.99, 4.9975, 5, 5.0025, 5.004, 5.01, 9.5, 10.005, 15.013, 20.02, 20.9]) {
        const part = await readRange(mix, t, t + 0.02);
        expect(part[0]).toHaveLength(960);
        expect(loudest(part)).toBeGreaterThan(0.005);
        expect(apart(whole, part, Math.round(t * RATE)), `${fps} ab ${t}`).toBeLessThan(EXACT);
      }
      const part = await readRange(mix, 9.5, 11.25);
      expect(apart(whole, part, 9.5 * RATE)).toBeLessThan(EXACT);
    }
  }, 60_000);
  it('ein Export ab In klingt am Anfang wie dieselbe Stelle im Ganzen', async () => {
    const { p } = scene();
    const [whole, part] = [await mixOf(p), await mixOf(p, 37)];
    expect(apart(whole, part, (37 * RATE) / 25)).toBeLessThan(EXACT);
  });
  it('andere Bildrate aussen: gleiche Zeiten', async () => {
    const { p, b } = scene({ fps: 50, outer: 25 });
    const [outer, inner] = [await mixOf(p), await mixOf(viewOf(p, b)!)];
    expect(outer[0].length / RATE).toBeCloseTo(10 / 25 + 4, 4);
    expect(apart(outer, inner, (10 * RATE) / 25)).toBeLessThan(EXACT);
  });
  it('Medien mit anderer Abtastrate werden auf 48 kHz umgerechnet, ohne Versatz', async () => {
    const sine = (rate: number) => [440, 1500].map((hz) => Float32Array.from({ length: 6 * rate }, (_, i) => 0.2 * Math.sin((2 * Math.PI * hz * i) / rate)));
    const { p, b } = scene();
    const only = change(p, b, (d) => {
      d.clips = { s: clip({ id: 's', trackId: audio(d), duration: 100, srcIn: 25, assetId: 's' }) };
      d.assets.s = { ...d.assets.a, id: 's', duration: 6 };
      setTrackSend(d, audio(d), 'A', 0);
    });
    put('s', sine(44_100), 44_100);
    const low = await mixOf(only);
    put('s', sine(RATE));
    const high = await mixOf(only);
    expect(loudest(high)).toBeGreaterThan(0.1);
    // Anfang und Ende haben je eine harte Kante, dort klingt der Filter
    expect(apart(low, high, 0, 0.5 * RATE, 4 * RATE)).toBeLessThan(2e-4);
  });
  it('fehlende Medien in der inneren stehen im Bericht des Exports, einmal', async () => {
    const { p } = scene();
    files.delete('a');
    useRuntimeVersion.getState().bump();
    const mix = await renderAudioMix(p, planAudioMix(p, 110), never);
    expect(mix.warnings).toEqual(['Ton von «a.wav» fehlt (Medium offline).']);
    expect(loudest(mix.channels!)).toBeGreaterThan(0.01); // b ist noch da
  });
  it('leere, stumme oder fehlende innere: Stille ohne Fehler', async () => {
    const { p, b } = scene();
    const mute = change(p, b, (d) => d.tracks.forEach((t) => void (t.muted = true)));
    const got = await renderAudioMix(mute, planAudioMix(mute, 110), never);
    expect(got.warnings).toEqual([]);
    if (got.channels) expect(loudest(got.channels)).toBe(0);
    const empty = change(p, b, (d) => void (d.clips = {}));
    expect(collectAudioSegments(empty, 110)).toEqual([]);
    expect(nestedMix(p, 'fehlt')).toBeNull();
    expect(await sourceReader(p, mixId('fehlt'))).toBeNull();
  });
});

describe('Fassung', () => {
  it('ändert sich mit dem Ton der inneren und sonst nicht', () => {
    const { p, b } = scene();
    const v = (q: Project) => sourceVersion(q, mixId(b));
    const first = v(p);
    const same: [string, (d: Project) => void][] = [
      ['Titel', (d) => void insertClip(d, createTextClip(d.tracks[0].id, 25), 0)], ['Name', (d) => void (d.clips.a1.name = 'neu')], ['Bildspur', (d) => void (d.tracks[0].muted = true)],
      ['Rolle', (d) => void ((d.clips.a1 as MediaClip).role = 'music')], ['Marke', (d) => void (d.markers = [{ id: 'm', frame: 1, name: '' }])],
    ];
    for (const [what, run] of same) expect(v(change(p, b, run)), what).toBe(first);
    expect(v(produce(p, (d) => renameSequence(d, b, 'Anders')))).toBe(first);
    expect(v(produce(p, (d) => void insertClip(d, createTextClip(d.tracks[0].id, 25), 0)))).toBe(first); // Schnitt in der äusseren
    const other: [string, (d: Project) => void][] = [
      ['Pegel', (d) => void (d.clips.a1.gain = 0.5)], ['Lage', (d) => void (d.clips.b1.start = 6)], ['Tempo', (d) => void ((d.clips.b1 as MediaClip).speed = 1)], ['gelöscht', (d) => void delete d.clips.a1],
      ['Regler', (d) => setTrackGain(d, audio(d), 0.2)], ['Automation', (d) => void delete d.tracks.find((t) => t.id === audio(d, 1))!.gainKeyframes], ['Mute', (d) => void (d.tracks.find((t) => t.id === audio(d))!.muted = true)],
      ['Solo', (d) => void (d.tracks.find((t) => t.id === audio(d))!.solo = true)], ['Kompressor', (d) => setTrackCompressor(d, audio(d), { threshold: -20, ratio: 2 })], ['Bus', (d) => setTrackSend(d, audio(d), 'A', 0.9)],
      ['Master', (d) => setMasterGain(d, 0.5)], ['länger', (d) => void insertClip(d, { ...createTextClip(d.tracks[0].id, 25), start: 0 }, 900)],
    ];
    const seen = new Set([first]);
    for (const [what, run] of other) {
      const now = v(change(p, b, run));
      expect(seen.has(now), what).toBe(false);
      seen.add(now);
    }
  });
  it('auch, wenn sich zwei Stufen tiefer etwas ändert oder ein Medium neu verknüpft wird', () => {
    const { p, b, h } = scene();
    const top = addSequence(p, 'Oben');
    insertClip(p, buildNested(p, h, 0, null, audio(p))[0], 0);
    const v = (q: Project) => sourceVersion(q, mixId(h));
    const first = v(p);
    expect(v(change(p, b, (d) => void (d.clips.a1.gain = 0.5)))).not.toBe(first);
    expect(v(change(p, b, (d) => void (d.clips.a1.name = 'neu')))).toBe(v(p));
    const now = v(p);
    put('b', NOISE_A);
    expect(v(p)).not.toBe(now);
    expect(sourceVersion(p, 'a')).toBe('a');
    expect(top).toBe(p.activeSequenceId);
  });
  it('eine gemessene Dialogspur gilt nicht mehr, wenn sich der Ton darin ändert', () => {
    const { p, b, sound } = scene();
    setClipRole(p, [sound.id], 'dialogue');
    const key = dialogueKey(p);
    expect(dialogueKey(change(p, b, (d) => void (d.clips.a1.name = 'neu')))).toBe(key);
    expect(dialogueKey(change(p, b, (d) => void (d.clips.a1.gain = 0.5)))).not.toBe(key);
  });
  it('unverändert wird nichts zweimal gerechnet', async () => {
    const { p, b } = scene();
    let rendered = 0;
    vi.stubGlobal('OfflineAudioContext', class extends Context {
      constructor(...a: ConstructorParameters<typeof Context>) {
        super(...a);
        rendered++;
      }
    });
    const mix = nestedMix(p, b)!;
    await Promise.all([readRange(mix, 0, 1), readRange(mix, 1, 3), readRange(mix, 0.5, 2)]);
    expect(rendered).toBe(1);
    await readRange(nestedMix(produce(p, (d) => void (d.name = 'x')), b)!, 0, 4);
    await readRange(nestedMix(change(p, b, (d) => void (d.clips.a1.name = 'x')), b)!, 0, 4);
    expect(rendered).toBe(1);
    await readRange(nestedMix(change(p, b, (d) => void (d.clips.a1.gain = 0.1)), b)!, 0, 4);
    expect(rendered).toBe(2);
    await readRange(nestedMix(structuredClone(p), b)!, 0, 4); // zurück zum alten Stand (Undo)
    expect(rendered).toBe(2);
  });
  it('im Stillstand liegt der Ton ab dem Playhead bereit, vorwärts wie rückwärts; ist der Playhead weiter, hört das Vorausrechnen auf', async () => {
    let rendered = 0;
    vi.stubGlobal('OfflineAudioContext', class extends Context {
      constructor(...a: ConstructorParameters<typeof Context>) {
        super(...a);
        rendered++;
      }
    });
    const { p, b, sound } = scene({ seconds: 26 });
    const mix = nestedMix(p, b)!;
    const idle = () => new Promise((r) => setTimeout(r, 300));
    await audioPlayer.cue(p, [10]); // Anfang: das erste Stück ist da, das zweite in Arbeit …
    expect(rendered).toBeLessThanOrEqual(2);
    await idle(); // … dann geht es bis 12 s weiter
    expect(rendered).toBe(3);
    await audioPlayer.cue(p, [10 + 4.6 * 25]); // bis 16,6 s fehlt noch eines
    await idle();
    expect(rendered).toBe(4);
    await mix.prepare(-5, 1, 99);
    expect(rendered).toBe(6); // 26 s sind sechs Stücke, darüber hinaus gibt es nichts
    const q = change(p, b, (d) => void (d.clips.a1.gain = 0.5));
    rendered = 0;
    const back = produce(q, (d) => void Object.assign(d.clips[sound.id], { reverse: true }));
    await audioPlayer.cue(back, [10]); // rückwärts beginnt es hinten: 26 bis 14 s
    await idle();
    expect(rendered).toBe(4);
    let stop = false;
    rendered = 0;
    const run = nestedMix(change(p, b, (d) => void (d.clips.a1.gain = 0.4)), b)!.prepare(0, 1, 26, () => stop);
    stop = true;
    await run;
    expect(rendered).toBe(1);
  });
  it('Wellenform der ganzen Sequenz, sobald sie gerechnet ist', async () => {
    const { p, b } = scene();
    const id = mixId(b);
    expect(peaksFor(p, id)).toBeNull();
    makePeaks(p, id);
    await vi.waitFor(() => expect(peaksFor(p, id)).not.toBeNull());
    const { data, perSec } = peaksFor(p, id)!;
    const inner = await mixOf(viewOf(p, b)!);
    expect(data).toHaveLength(4 * perSec);
    for (const s of [0.5, 1.7, 3.9]) expect(data[s * perSec]).toBeCloseTo(loudest(inner, s * RATE, (s + 1 / perSec) * RATE), 5);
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
  /** `seconds` lang ab `frame` spielen; `during` greift unterwegs ein. Rückgabe: was aus dem Lautsprecher kommt, ab dem ersten Bild */
  async function play(p: Project, frame: number, seconds: number, during?: (at: number) => Project | void) {
    let now = p;
    audioGraph.syncMix(p, false);
    ctx.currentTime = 1; // Limiter eingeschwungen
    await audioPlayer.cue(p, [frame]);
    const begin = 1.1;
    audioPlayer.start(p, frame, 1, begin);
    for (let t = 1; t < begin + seconds + 0.1; t += 0.02) {
      ctx.currentTime = t;
      const at = frame + Math.max(0, t - begin) * p.fps;
      const next = during?.(at);
      if (next) {
        audioGraph.syncMix((now = next));
        audioPlayer.update(now, at);
      }
      audioPlayer.tick(at);
      await vi.advanceTimersByTimeAsync(20);
    }
    const from = Math.ceil(audioPlayer.timeOf(frame) * RATE - 1e-6) + chainLatencyFrames(RATE);
    audioPlayer.stop();
    return ctx.render(from + Math.round(seconds * RATE)).map((d) => d.subarray(from));
  }

  it('gibt Sample für Sample aus, was der Export schreibt', async () => {
    const { p, sound } = scene();
    const exported = await mixOf(p);
    const live = await play(p, 0, 4);
    expect(loudest(live)).toBeGreaterThan(0.05);
    expect(apart(live, exported, 0, 0, 3.9 * RATE)).toBeLessThan(EXACT);
    expect(clipEnd(sound)).toBe(110);
  });
  it('auch mitten hinein gestartet, über eine Stückgrenze und zwei Stufen tief', async () => {
    const { p, h } = scene({ seconds: 14 });
    addSequence(p, 'Oben');
    insertClip(p, buildNested(p, h, 3, null, audio(p))[0], 3);
    const exported = await mixOf(p);
    const live = await play(p, 240, 2);
    expect(loudest(live)).toBeGreaterThan(0.05);
    expect(apart(exported, live, (240 * RATE) / 25)).toBeLessThan(EXACT);
  });
  it('rückwärts und mit doppeltem Tempo wie im Export', async () => {
    const { p, sound } = scene();
    for (const [extra, tolerance] of [[{ reverse: true }, EXACT], [{ speed: 2, duration: 50 }, 2e-3], [{ speed: 2, duration: 50, reverse: true }, 2e-3]] as const) {
      const q = produce(p, (d) => void Object.assign(d.clips[sound.id], extra));
      (audioGraph as any)._ctx = null;
      ctx = audioGraph.ctx as unknown as Context;
      const exported = await mixOf(q);
      const live = await play(q, 0, 2);
      expect(loudest(live)).toBeGreaterThan(0.05);
      expect(apart(live, exported, 0, 0, 1.9 * RATE), JSON.stringify(extra)).toBeLessThan(tolerance);
    }
  });
  it('eine Änderung in der inneren ist beim Abspielen der äusseren gleich zu hören', async () => {
    const { p, b } = scene();
    const q = change(p, b, (d) => void delete d.clips.a2);
    let done = false;
    const live = await play(p, 0, 4, (at) => {
      if (done || at < 40) return;
      done = true;
      return q;
    });
    const [before, after] = [await mixOf(p), await mixOf(q)];
    expect(apart(live, before, 0, 0, 1.55 * RATE)).toBeLessThan(EXACT);
    expect(apart(live, after, 0, 2 * RATE, 3.9 * RATE)).toBeLessThan(EXACT);
    expect(apart(before, after, 0, 2 * RATE, 3.9 * RATE)).toBeGreaterThan(0.02);
  });
  it('eine Änderung am Bild der inneren unterbricht den Ton nicht', async () => {
    const { p, b } = scene();
    let done = false;
    const live = await play(p, 0, 3, (at) => {
      if (done || at < 40) return;
      done = true;
      return change(p, b, (d) => void insertClip(d, createTextClip(d.tracks[0].id, 25), 0));
    });
    expect(apart(live, await mixOf(p), 0, 0, 2.9 * RATE)).toBeLessThan(EXACT);
  });
  it('rückwärts gelesen stimmt jeder Block', async () => {
    const { p, b } = scene();
    const mix = nestedMix(p, b)!;
    const whole = await readRange(mix, 0, 4);
    let at = 3 * RATE;
    for await (const part of reverseStream(mix, 3)) {
      for (const c of [0, 1]) for (let i = 0; i < part[c].length; i += 997) expect(part[c][i]).toBe(whole[c][at - 1 - i]);
      at -= part[0].length;
    }
    expect(at).toBe(0);
  });
});
