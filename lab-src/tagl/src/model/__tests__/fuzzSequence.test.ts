import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { evaluateFrame } from '../../engine/evaluate';
import { expandSelection, linkedPartners, pruneLinks, syncOffset } from '../links';
import { addMarker } from '../markers';
import { addTrack, clipEnd, clipsOnTrack, createTextClip, projectDuration, setTransition } from '../ops';
import * as seq from '../sequence';
import { clipSpeed } from '../clipTime';
import { parseProject, serializeProject } from '../serialize';
import { pruneTransitions } from '../transitions';
import type { Asset, Clip, MediaClip, Project } from '../types';

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const FRAMES = 800;

function invariants(p: Project) {
  for (const t of p.tracks) {
    let end = 0;
    for (const c of clipsOnTrack(p, t.id)) {
      expect(Number.isInteger(c.start) && Number.isInteger(c.duration) && c.duration >= 1, `${c.id}: ${c.start}+${c.duration}`).toBe(true);
      expect(c.start, `Überlappung auf ${t.name}`).toBeGreaterThanOrEqual(end);
      end = clipEnd(c);
      if (c.kind === 'video' || c.kind === 'audio') {
        expect(c.srcIn, `${c.id} srcIn`).toBeGreaterThanOrEqual(-1e-6);
        expect(c.srcIn + c.duration * clipSpeed(c), `${c.id} Quellende`).toBeLessThanOrEqual(FRAMES + 1e-3);
      }
    }
  }
  const links = new Map<string, number>();
  for (const c of Object.values(p.clips)) if (c.link) links.set(c.link, (links.get(c.link) ?? 0) + 1);
  for (const [l, n] of links) expect(n, `Verknüpfung ${l} allein`).toBeGreaterThan(1);
  for (const t of p.tracks) t.gainKeyframes?.forEach((k, i, a) => {
    expect(Number.isInteger(k.t) && k.t >= 0 && Number.isFinite(k.v), `Automation ${t.name}: ${k.t}`).toBe(true);
    if (i) expect(k.t, `Automation ${t.name}`).toBeGreaterThan(a[i - 1].t);
  });
  const m = p.markers ?? [];
  for (let i = 1; i < m.length; i++) expect(m[i].frame).toBeGreaterThanOrEqual(m[i - 1].frame);
}

/** Versatz aller einfachen Paare (genau ein Bild- und ein Ton-Clip, die sich zeitlich überlappen) */
function offsets(p: Project): Map<string, number> {
  const out = new Map<string, number>();
  for (const v of Object.values(p.clips)) {
    if (v.kind !== 'video') continue;
    const l = linkedPartners(p, v.id);
    if (l.length === 1 && l[0].start < clipEnd(v) && v.start < clipEnd(l[0])) out.set(v.id, syncOffset(p, v.id));
  }
  return out;
}

/** Operationen, die Bild und Ton eines Paars nie gegeneinander verschieben dürfen */
function run(seed: number, steps: number) {
  const rand = rng(seed);
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(rand() * a.length)];
  const ri = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const p = createProject();
  p.fps = 25;
  const a: Asset = { id: 'm', name: 'm.mp4', kind: 'video', size: 1, lastModified: 0, duration: FRAMES / 25, width: 1920, height: 1080, audio: true };
  p.assets = { m: a };
  addTrack(p, 'video');
  addTrack(p, 'caption');
  const V = p.tracks.filter((t) => t.kind === 'video' || t.kind === 'graphic').map((t) => t.id).reverse();
  const A = p.tracks.filter((t) => t.kind === 'audio').map((t) => t.id);
  // eigene Zufallsreihe, damit die Startwerte weiter dieselben Abläufe ergeben
  const auto = rng(seed + 1e6);
  for (const t of p.tracks) if (t.kind === 'audio') t.gainKeyframes = [...new Set(Array.from({ length: 6 }, () => Math.floor(auto() * 600)))].sort((x, y) => x - y).map((t) => ({ t, v: auto() * 2, ease: auto() < 0.3 ? 'hold' : 'linear' }));
  const log: string[] = [];
  for (let i = 0; i < steps; i++) {
    const ids = Object.keys(p.clips);
    const c: Clip | undefined = ids.length ? p.clips[pick(ids)] : undefined;
    const unit = c ? expandSelection(p, [c.id], true) : [];
    const targets = [V[0], ...(rand() < 0.5 ? [V[1]] : []), ...A];
    const at = ri(0, Math.max(100, projectDuration(p) + 20));
    let what = '';
    const before = offsets(p);
    const snap = process.env.DBG ? Object.values(p.clips).map((c) => [p.tracks.find((t) => t.id === c.trackId)!.name, c.id.slice(-5), c.link?.slice(-4) ?? '-', c.start, clipEnd(c), 'src' + c.srcIn.toFixed(1), 'x' + (c.speed ?? 1), c.reverse ? 'R' : ''].join(' ')).sort() : [];
    let syncSafe = true;
    try {
      switch (ri(0, 17)) {
        case 0: case 1: case 2: {
          const s = ri(0, FRAMES - 100);
          const mode = rand() < 0.5 ? 'insert' : 'overwrite';
          what = `${mode} @${at}`;
          seq.editFromSource(p, { assetId: 'm', sourceIn: s, sourceOut: s + ri(5, 100), at, videoTrack: pick(V.slice(0, 2)), audioTrack: rand() < 0.8 ? pick(A) : null }, { mode });
          break;
        }
        case 3: { const t = createTextClip(V[2] ?? V[1], 25); t.start = at; t.duration = ri(5, 60); what = 'title'; seq.placeNew(p, [t], { mode: 'overwrite' }); break; }
        case 4: { what = `addEdit @${at}`; seq.addEdit(p, rand() < 0.5 ? targets : p.tracks.map((t) => t.id), at); break; }
        case 5: { const b = at + ri(1, 60); what = `lift ${at}-${b}`; seq.liftRange(p, at, b, targets); break; }
        case 6: { const b = at + ri(1, 60); what = `extract ${at}-${b}`; seq.extractRange(p, at, b, targets); break; }
        case 7: { what = 'rippleDelete'; seq.rippleDeleteClips(p, unit); break; }
        case 8: if (c) { const d = ri(-60, 60); const side = pick(['l', 'r'] as const); what = `ripple ${side} ${d}`; seq.rippleEdges(p, seq.rippleUnit(p, seq.linkedEdges(p, { id: c.id, side })), d); } break;
        case 9: if (c) { const d = ri(-60, 60); what = `roll ${d}`; seq.rollEdges(p, seq.linkedEdges(p, { id: c.id, side: pick(['l', 'r'] as const) }), d); } break;
        case 10: if (c) { const d = ri(-60, 60); what = `trim ${d}`; seq.trimEdges(p, seq.linkedEdges(p, { id: c.id, side: pick(['l', 'r'] as const) }), d); } break;
        case 11: if (c) { const d = ri(-80, 80); what = `nudge ${d}`; seq.nudgeClips(p, unit, d, pick([0, 0, 1, -1])); } break;
        case 12: if (c) {
          const base = Math.min(...unit.map((id) => p.clips[id].start));
          what = `move → ${at}`;
          seq.moveClipsTo(p, unit.map((id) => ({ id, start: p.clips[id].start - base + at, trackId: p.clips[id].trackId })), { mode: pick(['insert', 'overwrite'] as const), closeOrigin: rand() < 0.5, onlyDest: false });
        } break;
        case 13: if (c) { what = 'copy'; const base = Math.min(...unit.map((id) => p.clips[id].start)); seq.placeCopies(p, unit.map((id) => ({ clip: p.clips[id], start: p.clips[id].start - base + at, trackId: p.clips[id].trackId })), { mode: pick(['insert', 'overwrite'] as const) }); } break;
        case 14: if (c) { const s = pick([0.5, 1, 1.5, 2, 3]); what = `speed ${s}`; syncSafe = false; seq.setSpeed(p, unit, s, { ripple: rand() < 0.5, reverse: rand() < 0.2 ? true : undefined, holdPitch: auto() < 0.5 ? auto() < 0.7 : undefined }); } break;
        case 15: if (c) { what = 'stretch'; syncSafe = false; seq.stretchEdges(p, seq.linkedEdges(p, { id: c.id, side: pick(['l', 'r'] as const) }), ri(-40, 40)); } break;
        case 16: if (c) { what = 'slip/slide'; if (rand() < 0.5) { syncSafe = false; seq.slipClips(p, unit, ri(-40, 40)); } else seq.slideClips(p, unit, ri(-40, 40)); } break;
        case 17: { what = 'gaps/join/marker'; addMarker(p, at); if (rand() < 0.3) seq.closeAllGaps(p); if (rand() < 0.3) seq.joinThroughEdits(p); if (c && rand() < 0.4) setTransition(p, c.id, 'in', { kind: 'dissolve', duration: ri(2, 30) }); break; }
      }
      pruneLinks(p);
      pruneTransitions(p);
      log.push(what);
      invariants(p);
      if (syncSafe) for (const [k, o] of offsets(p)) if (before.has(k)) expect(Math.abs(o - before.get(k)!), `Sync verloren: ${k}`).toBeLessThanOrEqual(clipSpeed(p.clips[k]) % 1 ? 1 : 0); // krumme Tempi: ein Frame Rundung
      if (i % 9 === 0) evaluateFrame(p, at);
    } catch (e) {
      const now = process.env.DBG ? '\nVORHER\n' + snap.join('\n') + '\nNACHHER\n' + Object.values(p.clips).map((x) => [p.tracks.find((t) => t.id === x.trackId)!.name, x.id.slice(-5), x.link?.slice(-4) ?? '-', x.start, clipEnd(x), 'src' + x.srcIn.toFixed(1), 'x' + (x.speed ?? 1), x.reverse ? 'R' : ''].join(' ')).sort().join('\n') + `\nunit ${unit.map((u) => u.slice(-5))}` : '';
      throw new Error(`seed ${seed} Schritt ${i} (${what}): ${(e as Error).message}\n${log.slice(-6).join('\n')}${now}`);
    }
  }
  const back = parseProject(serializeProject(p));
  expect(Object.values(back.clips).map((c) => [c.id, c.start, c.duration]).sort()).toEqual(Object.values(p.clips).map((c) => [c.id, c.start, c.duration]).sort());
}

describe('Fuzz: Sequenz-Schnitte (Premiere-Verhalten) halten Invarianten und Sync', () => {
  // 1–50 plus Startwerte, die während der Entwicklung Fehler gezeigt haben (mit 2900 Startwerten geprüft)
  for (const seed of [...Array.from({ length: 50 }, (_, i) => i + 1), 53, 60, 860, 1152, 1845, 1890, 1978, 1982]) it(`Seed ${seed}`, () => run(seed, 100));
});
