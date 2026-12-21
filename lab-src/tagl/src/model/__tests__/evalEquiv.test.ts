import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { evaluateFrame, makeEvaluator } from '../../engine/evaluate';
import { addClipFromRange, addTrack, applyCrossfade, createCaptionClip, insertClip, setTransition } from '../ops';
import type { Asset } from '../types';

describe('makeEvaluator liefert dasselbe wie evaluateFrame', () => {
  it('über mehrere Spuren, Übergänge und Untertitel', () => {
    const p = createProject();
    p.fps = 25;
    const a: Asset = { id: 'v1', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: 20, width: 1280, height: 720 };
    p.assets = { v1: a };
    const vt = p.tracks.find((t) => t.kind === 'video')!.id;
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(addClipFromRange(p, { assetId: 'v1', sourceInFrame: i * 50, sourceOutFrame: i * 50 + 60, trackId: vt, timelineStartFrame: i * 60, mode: 'video' })!.id);
    setTransition(p, ids[1], 'in', { kind: 'dissolve', duration: 12 });
    applyCrossfade(p, ids[3]);
    const ct = addTrack(p, 'caption');
    for (let i = 0; i < 30; i++) insertClip(p, createCaptionClip(ct, 25, 'Z' + i, 30), i * 40);
    const ev = makeEvaluator(p);
    for (let f = 0; f < 420; f += 3) expect(JSON.stringify(ev(f))).toBe(JSON.stringify(evaluateFrame(p, f)));
  });
});
