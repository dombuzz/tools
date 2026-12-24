import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { evaluateFrame } from '../../engine/evaluate';
import {
  addClipFromRange, applyCrossfade, clipsOnTrack, deleteClips, duplicateClips, moveClips, setClipReverse, setClipSpeed, setTransition, splitClip, trimClip,
} from '../ops';
import { rollEdit, slideClip, slipClip } from '../trimEdits';
import { clipSpeed } from '../clipTime';
import { parseProject, serializeProject } from '../serialize';
import { TRANSITION_KINDS, headFrames, isGpu, isOverlap, isPaired, maxTransitionFrames, neighbors, pruneTransitions, tailFrames } from '../transitions';
import type { Asset, Clip, MediaClip, Project } from '../types';

/** Kleiner deterministischer Zufallsgenerator (mulberry32) */
function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FPS = 25, ASSET_FRAMES = 500;

function check(p: Project, step: string) {
  for (const t of p.tracks) {
    const list = clipsOnTrack(p, t.id);
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const where = `${step}: Clip ${c.id} auf ${t.name}`;
      expect(Number.isInteger(c.start) && c.start >= 0, `${where} Start ${c.start}`).toBe(true);
      expect(Number.isInteger(c.duration) && c.duration >= 1, `${where} Dauer ${c.duration}`).toBe(true);
      if (i > 0) expect(list[i - 1].start + list[i - 1].duration <= c.start, `${where} überlappt`).toBe(true);
      if (c.kind === 'video' || c.kind === 'audio') {
        const m = c as MediaClip;
        expect(Number.isFinite(m.srcIn) && m.srcIn >= -1e-9, `${where} srcIn ${m.srcIn}`).toBe(true);
        const span = m.duration * clipSpeed(m);
        expect(m.srcIn + span <= ASSET_FRAMES + 1e-6, `${where} Quelle ${m.srcIn}+${span} > ${ASSET_FRAMES}`).toBe(true);
      }
    }
  }
}

/** Übergänge nach `pruneTransitions` (läuft nach jedem Schritt des Nutzers): beidseitig gleich, nicht zu lang, und die Auswertung passt dazu */
function checkTransitions(p: Project, step: string) {
  for (const c of Object.values(p.clips)) {
    const { prev, next } = neighbors(p, c);
    for (const [t, nb, other] of [[c.transitionIn, prev, prev?.transitionOut], [c.transitionOut, next, next?.transitionIn]] as const) {
      if (!t) continue;
      const where = `${step}: ${t.kind} an ${c.id}`;
      expect(t.duration >= 1 && t.duration <= maxTransitionFrames(c, t.kind, nb), `${where} Dauer ${t.duration}`).toBe(true);
      if (isOverlap(t.kind)) expect(nb, `${where} ohne Nachbarn`).toBeDefined();
      if (isPaired(t.kind) && nb) expect(other, `${where} nur auf einer Seite`).toEqual(t);
    }
    const t = c.transitionIn;
    if (!t || !isOverlap(t.kind)) continue;
    for (const f of [c.start - headFrames(t.duration), c.start, c.start + tailFrames(t.duration) - 1]) {
      const layers = evaluateFrame(p, f).visual;
      const [from, to] = [prev, c].map((x) => layers.find((L) => L.clipId === x!.id));
      expect(from && to, `${step}: Frame ${f}, eine Seite fehlt`).toBeTruthy();
      if (!isGpu(t.kind)) continue;
      expect(to!.transition?.kind).toBe(t.kind);
      expect(to!.transition!.t > 0 && to!.transition!.t < 1, `${step}: Fortschritt ${to!.transition!.t}`).toBe(true);
      expect([from!.run, to!.run]).toEqual([to!.run ?? -1, from!.run ?? -1]);
    }
  }
}

function run(seed: number, steps: number) {
  const rand = rng(seed);
  const pick = <T,>(a: T[]): T => a[Math.floor(rand() * a.length)];
  const ri = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const p = createProject();
  p.fps = FPS;
  const a: Asset = { id: 'v1', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: ASSET_FRAMES / FPS, width: 1280, height: 720 };
  p.assets = { v1: a };
  const vt = p.tracks.find((t) => t.kind === 'video')!.id;
  const log: string[] = [];
  for (let i = 0; i < steps; i++) {
    const ids = Object.keys(p.clips);
    const c: Clip | undefined = ids.length ? p.clips[pick(ids)] : undefined;
    const op = ri(0, 11);
    let what = '';
    try {
      switch (op) {
        case 0: { const s = ri(0, 400); what = `add ${s}`; addClipFromRange(p, { assetId: 'v1', sourceInFrame: s, sourceOutFrame: s + ri(5, 90), trackId: vt, timelineStartFrame: ri(0, 600), mode: 'video' }); break; }
        case 1: if (c) { const at = c.start + ri(0, c.duration + 3); what = `split ${c.id} @${at}`; splitClip(p, c.id, at); } break;
        case 2: if (c) { const w = { start: c.start + ri(-30, 30), end: c.start + c.duration + ri(-30, 30) }; what = `trim ${c.id} ${JSON.stringify(w)}`; trimClip(p, c.id, rand() < 0.5 ? { start: w.start } : { end: w.end }); } break;
        case 3: if (c) { what = `move ${c.id}`; moveClips(p, [{ id: c.id, trackId: c.trackId, start: Math.max(0, c.start + ri(-80, 80)) }]); } break;
        case 4: if (c) { what = `delete ${c.id}`; deleteClips(p, [c.id], rand() < 0.5); } break;
        case 5: if (c && (c.kind === 'video' || c.kind === 'audio')) { const s = pick([0.25, 0.5, 1, 2, 3, 4]); what = `speed ${c.id} ${s}`; setClipSpeed(p, c.id, s); } break;
        case 6: if (c && (c.kind === 'video' || c.kind === 'audio')) { what = `reverse ${c.id}`; setClipReverse(p, c.id, rand() < 0.5); } break;
        case 7: if (c) { what = `transition ${c.id}`; setTransition(p, c.id, rand() < 0.5 ? 'in' : 'out', { kind: pick(TRANSITION_KINDS), duration: ri(1, 40) }); } break;
        case 8: if (c) { what = `crossfade ${c.id}`; applyCrossfade(p, c.id); } break;
        case 9: if (c) { what = `dup ${c.id}`; duplicateClips(p, [c.id]); } break;
        case 10: if (c) { const l = clipsOnTrack(p, c.trackId); const k = l.findIndex((x) => x.id === c.id); if (k >= 0 && k < l.length - 1) { const d = ri(-30, 30); what = `roll ${l[k].id}|${l[k + 1].id} ${d}`; rollEdit(p, l[k].id, l[k + 1].id, d); } } break;
        case 11: if (c) { const d = ri(-40, 40); const f = rand() < 0.5; what = `${f ? 'slip' : 'slide'} ${c.id} ${d}`; (f ? slipClip : slideClip)(p, c.id, d); } break;
      }
    } catch (e) {
      throw new Error(`seed ${seed} Schritt ${i} (${what}) warf: ${(e as Error).message}\n${log.slice(-6).join('\n')}`);
    }
    log.push(what);
    try {
      check(p, `seed ${seed} Schritt ${i} (${what})`);
      pruneTransitions(p);
      checkTransitions(p, `seed ${seed} Schritt ${i} (${what})`);
      if (i % 7 === 0) evaluateFrame(p, ri(0, 700));
    } catch (e) {
      throw new Error(`${(e as Error).message}\nLetzte Schritte:\n${log.slice(-6).join('\n')}`);
    }
  }
  // Speichern und Laden: Zeitgeometrie bleibt erhalten, und ab der zweiten Runde ändert sich nichts mehr
  const strip = (t: string) => t.replace(/"savedAt": "[^"]*"/, '');
  const back = parseProject(serializeProject(p));
  expect(Object.keys(back.clips).sort(), `seed ${seed}: Clips gingen verloren`).toEqual(Object.keys(p.clips).sort());
  for (const id of Object.keys(p.clips)) {
    const x = p.clips[id], y = back.clips[id];
    expect([y.start, y.duration, y.trackId], `seed ${seed}: ${id} verändert`).toEqual([x.start, x.duration, x.trackId]);
    if (x.kind === 'video' || x.kind === 'audio') expect((y as MediaClip).srcIn).toBeCloseTo((x as MediaClip).srcIn, 9);
  }
  const twice = serializeProject(back);
  expect(strip(serializeProject(parseProject(twice))), `seed ${seed}: nicht stabil`).toBe(strip(twice));
}

describe('Fuzz: Schnitt-Operationen halten die Invarianten', () => {
  for (let seed = 1; seed <= 60; seed++) {
    it(`Seed ${seed}`, () => { run(seed, 120); });
  }
});
