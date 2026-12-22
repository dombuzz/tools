import { describe, expect, it } from 'vitest';
import {
  UnsupportedError, bitrateFor, frameTimestamps, h264Codec, keyframeInterval, outputFrameCount, projectFrameFor,
  resolveOutputSize, runWithFallback, vp9Codec, waitForQueue, type QueueLike,
} from '../utils';
import { detectWebCodecs, webCodecsAvailable } from '../webcodecsExport';
import type { ExportBackend, ExportJob } from '../types';
import { collectAudioSegments, mergeRanges, segmentRange } from '../audioRender';
import { createProject } from '../../model/defaults';
import { addClipFromRange } from '../../model/ops';

describe('Zeitstempel und Dauer', () => {
  it('entspricht Math.round(n·1e6/fps)', () => {
    expect(frameTimestamps(0, 25)).toEqual({ timestamp: 0, duration: 40_000 });
    expect(frameTimestamps(1, 30).timestamp).toBe(33_333);
    expect(frameTimestamps(7, 30).timestamp).toBe(Math.round((7 * 1_000_000) / 30));
  });

  it('Frames stossen lückenlos aneinander (keine Rundungsdrift), auch bei 29,97 und 30 fps', () => {
    for (const fps of [24, 25, 30, 50, 60, 29.97]) {
      let sum = 0;
      for (let n = 0; n < 5000; n++) {
        const a = frameTimestamps(n, fps);
        expect(a.timestamp).toBe(sum);
        expect(a.duration).toBeGreaterThan(0);
        sum += a.duration;
      }
      expect(sum).toBe(Math.round((5000 * 1_000_000) / fps)); // Summe der Dauern == Endzeit
    }
  });

  it('Dauern bei 30 fps wechseln zwischen 33333 und 33334 µs, bleiben aber ganzzahlig', () => {
    const d = new Set(Array.from({ length: 30 }, (_, n) => frameTimestamps(n, 30).duration));
    expect([...d].sort()).toEqual([33_333, 33_334]);
  });
});

describe('Frame-Zuordnung bei anderer Ausgabe-fps', () => {
  it('gleiche fps: 1:1 und nie über das Ende', () => {
    expect(outputFrameCount(250, 25, 25)).toBe(250);
    expect(projectFrameFor(249, 25, 25, 250)).toBe(249);
    expect(projectFrameFor(999, 25, 25, 250)).toBe(249);
  });
  it('25 → 50 fps: doppelte Frameanzahl, jeder Projektframe zweimal', () => {
    expect(outputFrameCount(250, 25, 50)).toBe(500);
    expect([0, 1, 2, 3].map((n) => projectFrameFor(n, 25, 50, 250))).toEqual([0, 0, 1, 1]);
    expect(projectFrameFor(499, 25, 50, 250)).toBe(249);
  });
  it('50 → 25 fps und 25 → 30 fps: Dauer bleibt erhalten', () => {
    expect(outputFrameCount(500, 50, 25)).toBe(250);
    expect(outputFrameCount(250, 25, 30)).toBe(300);
    expect(outputFrameCount(1, 25, 24)).toBe(1);
  });
  it('Keyframe-Abstand: alle 2 s, mindestens 1', () => {
    expect(keyframeInterval(25)).toBe(50);
    expect(keyframeInterval(30)).toBe(60);
    expect(keyframeInterval(0.2)).toBe(1);
  });
});

describe('Ausgabegrösse, Bitrate, Codecstrings', () => {
  it('Projektgrösse bleibt, Skalierung hält das Seitenverhältnis, Masse sind gerade', () => {
    expect(resolveOutputSize(1920, 1080, null)).toEqual({ width: 1920, height: 1080 });
    expect(resolveOutputSize(1920, 1080, 720)).toEqual({ width: 1280, height: 720 });
    expect(resolveOutputSize(1080, 1920, 720)).toEqual({ width: 406, height: 720 });
    expect(resolveOutputSize(1919, 1079, null)).toEqual({ width: 1920, height: 1080 });
  });
  it('Bitrate wächst mit Preset und Auflösung; VP9 kommt mit weniger aus', () => {
    const lo = bitrateFor(1920, 1080, 30, 'low');
    const mid = bitrateFor(1920, 1080, 30, 'medium');
    const hi = bitrateFor(1920, 1080, 30, 'high');
    expect(lo).toBeLessThan(mid);
    expect(mid).toBeLessThan(hi);
    expect(mid).toBeGreaterThan(4_000_000);
    expect(mid).toBeLessThan(7_000_000);
    expect(bitrateFor(1280, 720, 30, 'medium')).toBeLessThan(mid);
    expect(bitrateFor(1920, 1080, 30, 'medium', 'vp9')).toBeLessThan(mid);
    expect(bitrateFor(64, 64, 1, 'low')).toBe(500_000);
  });
  it('H.264-/VP9-Level passen zur Auflösung', () => {
    expect(h264Codec(1920, 1080, 30)).toBe('avc1.640028');
    expect(h264Codec(1920, 1080, 60)).toBe('avc1.640032');
    expect(h264Codec(3840, 2160, 30)).toBe('avc1.640033');
    expect(h264Codec(3840, 2160, 60)).toBe('avc1.640034');
    expect(vp9Codec(1920, 1080, 30)).toBe('vp09.00.40.08');
    expect(vp9Codec(1920, 1080, 60)).toBe('vp09.00.41.08');
    expect(vp9Codec(3840, 2160, 30)).toBe('vp09.00.50.08');
  });
});

/** Simulierter Encoder: arbeitet die Queue per Timer ab und feuert 'dequeue'. */
function fakeEncoder(initial: number, drainEveryMs: number, emitEvents = true): QueueLike & { size: number; stop(): void } {
  const listeners = new Set<() => void>();
  const enc = {
    size: initial,
    get encodeQueueSize() {
      return enc.size;
    },
    addEventListener: (_t: 'dequeue', fn: () => void) => void listeners.add(fn),
    removeEventListener: (_t: 'dequeue', fn: () => void) => void listeners.delete(fn),
    stop: () => clearInterval(timer),
  };
  const timer = setInterval(() => {
    if (enc.size > 0) enc.size--;
    if (emitEvents) [...listeners].forEach((l) => l());
  }, drainEveryMs);
  return enc;
}

describe('Backpressure (waitForQueue)', () => {
  it('kehrt sofort zurück, wenn die Queue klein genug ist', async () => {
    const enc = fakeEncoder(2, 1000);
    const t = performance.now();
    await waitForQueue(enc, 8);
    expect(performance.now() - t).toBeLessThan(50);
    enc.stop();
  });
  it('wartet, bis die Queue unter dem Limit liegt', async () => {
    const enc = fakeEncoder(12, 5);
    await waitForQueue(enc, 8);
    expect(enc.size).toBeLessThanOrEqual(8);
    enc.stop();
  });
  it('funktioniert auch ohne dequeue-Ereignisse (Polling)', async () => {
    const enc = fakeEncoder(10, 5, false);
    await waitForQueue(enc, 8, undefined, 5);
    expect(enc.size).toBeLessThanOrEqual(8);
    enc.stop();
  });
  it('bricht bei Abort sofort ab, auch wenn der Encoder hängt', async () => {
    const enc = fakeEncoder(100, 1_000_000);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    await expect(waitForQueue(enc, 8, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    enc.stop();
  });
});

describe('Feature-Detection und Fallback', () => {
  it('erkennt fehlende WebCodecs-APIs', () => {
    expect(webCodecsAvailable(detectWebCodecs({}))).toBe(false);
    const f = () => {};
    expect(webCodecsAvailable(detectWebCodecs({ VideoEncoder: f, VideoFrame: f, AudioEncoder: f, AudioData: f, OfflineAudioContext: f }))).toBe(true);
    // Video ohne Audio reicht nicht (Export enthält Ton)
    expect(webCodecsAvailable(detectWebCodecs({ VideoEncoder: f, VideoFrame: f, OfflineAudioContext: f }))).toBe(false);
  });

  const job = {} as ExportJob;
  const backend = (id: string, o: Partial<ExportBackend> = {}): ExportBackend & { calls: number } => {
    const b = {
      id, label: id, description: '', implemented: true, isSupported: () => true, calls: 0,
      async run() {
        b.calls++;
        return { blob: new Blob(), filename: `${id}.x` };
      },
      ...o,
    };
    return b as ExportBackend & { calls: number };
  };

  it('nutzt das bevorzugte Backend, wenn es läuft', async () => {
    const a = backend('wc'), b = backend('mr');
    const out = await runWithFallback(a, [b], job);
    expect(out.usedId).toBe('wc');
    expect(out.fellBackBecause).toBeUndefined();
    expect(b.calls).toBe(0);
  });
  it('fällt zurück, wenn das Backend nicht unterstützt wird', async () => {
    const a = backend('wc', { isSupported: () => false }), b = backend('mr');
    const out = await runWithFallback(a, [b], job);
    expect(out.usedId).toBe('mr');
    expect(out.fellBackBecause).toMatch(/nicht unterstützt/);
    expect(a.calls).toBe(0);
  });
  it('fällt zurück, wenn der Start UnsupportedError wirft (Codec fehlt)', async () => {
    const a = backend('wc', { run: async () => { throw new UnsupportedError('H.264 fehlt'); } }), b = backend('mr');
    const out = await runWithFallback(a, [b], job);
    expect(out.usedId).toBe('mr');
    expect(out.fellBackBecause).toBe('H.264 fehlt');
  });
  it('andere Fehler und Abbruch werden NICHT durch einen Neustart überdeckt', async () => {
    const boom = backend('wc', { run: async () => { throw new Error('Encoder-Fehler'); } });
    const abort = backend('wc2', { run: async () => { throw new DOMException('x', 'AbortError'); } });
    const b = backend('mr');
    await expect(runWithFallback(boom, [b], job)).rejects.toThrow('Encoder-Fehler');
    await expect(runWithFallback(abort, [b], job)).rejects.toMatchObject({ name: 'AbortError' });
    expect(b.calls).toBe(0);
  });
  it('ohne Ersatz kommt ein UnsupportedError', async () => {
    const a = backend('wc', { isSupported: () => false });
    await expect(runWithFallback(a, [], job)).rejects.toBeInstanceOf(UnsupportedError);
  });
});

describe('In/Out-Bereich und Quellbereiche beim Export', () => {
  it('collectAudioSegments ab einem Frame: Zeiten zählen ab dem Bereich, Quellposition stimmt', () => {
    const p = createProject();
    p.fps = 25;
    p.assets = { a: { id: 'a', name: 'a.wav', kind: 'audio', size: 1, lastModified: 0, duration: 20 } };
    const at = p.tracks.find((t) => t.kind === 'audio')!.id;
    addClipFromRange(p, { assetId: 'a', sourceInFrame: 50, sourceOutFrame: 150, trackId: at, timelineStartFrame: 10, mode: 'audio' });
    const [all] = collectAudioSegments(p, 110);
    expect([all.startFrame, all.srcStart, all.gains.length]).toEqual([10, 2, 100]);
    const [part] = collectAudioSegments(p, 30, undefined, 40);
    expect([part.startFrame, part.gains.length]).toEqual([0, 30]);
    expect(part.srcStart).toBeCloseTo(2 + 30 / 25, 9);
  });
  it('benötigte Quellbereiche: Tempo, Richtung, Zusammenfassen', () => {
    const g = Array(50).fill(1);
    expect(segmentRange({ srcStart: 10, rate: 2, reverse: false, gains: g }, 25)).toEqual({ a: 10, b: 14 });
    expect(segmentRange({ srcStart: 10, rate: 1, reverse: true, gains: g }, 25)).toEqual({ a: 8, b: 10 });
    expect(mergeRanges([{ a: 5, b: 6 }, { a: 0, b: 1 }, { a: 6.5, b: 7 }])).toEqual([{ a: 0, b: 1.1 }, { a: 4.9, b: 7.1 }]);
  });
});
