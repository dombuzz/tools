import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { createProject } from '../defaults';
import { clipEnd, createMediaClip, insertClip, moveClips, rippleDelete, setTransition, splitClip, trimClip } from '../ops';
import { maxTransitionFrames, pruneTransitions } from '../transitions';
import { parseProject, serializeProject } from '../serialize';
import { evaluateFrame, dissolveProgress } from '../../engine/evaluate';
import type { Asset, Project } from '../types';

const video: Asset = { id: 'a1', name: 'v.mp4', kind: 'video', size: 1, lastModified: 0, duration: 20, width: 1920, height: 1080 };
const FPS = 25;

/** Spur V1 mit zwei Clips A [0,100) und B [100,200); B.srcIn = 50, A.srcIn = 50 (Material davor und danach vorhanden) */
function twoClips(): { p: Project; a: string; b: string; v: string } {
  let p = createProject({ fps: FPS });
  p = produce(p, (d) => {
    d.assets[video.id] = video;
  });
  const v = p.tracks.find((t) => t.kind === 'video')!.id;
  let a = '';
  let b = '';
  p = produce(p, (d) => {
    const ca = createMediaClip(video, 'video', v, FPS);
    ca.duration = 100;
    ca.srcIn = 50;
    a = insertClip(d, ca, 0).id;
    const cb = createMediaClip(video, 'video', v, FPS);
    cb.duration = 100;
    cb.srcIn = 50;
    b = insertClip(d, cb, 100).id;
  });
  return { p, a, b, v };
}

describe('Übergänge: Modell', () => {
  it('Cross-Dissolve wird auf beide Clips gespiegelt', () => {
    const { p, a, b } = twoClips();
    const q = produce(p, (d) => void setTransition(d, b, 'in', { kind: 'dissolve', duration: 20 }));
    expect(q.clips[b].transitionIn).toEqual({ kind: 'dissolve', duration: 20 });
    expect(q.clips[a].transitionOut).toEqual({ kind: 'dissolve', duration: 20 });
  });

  it('Dauer wird auf 2 × kürzester Clip begrenzt, Fade auf die Clip-Dauer', () => {
    const { p, a, b } = twoClips();
    const q = produce(p, (d) => {
      setTransition(d, b, 'in', { kind: 'dissolve', duration: 9999 });
      setTransition(d, a, 'in', { kind: 'fade', duration: 9999 });
    });
    expect(q.clips[b].transitionIn!.duration).toBe(200);
    expect(q.clips[a].transitionIn!.duration).toBe(100);
    expect(maxTransitionFrames(q.clips[a], 'dissolve', q.clips[b])).toBe(200);
  });

  it('Dissolve ohne direkten Nachbarn wird abgelehnt', () => {
    const { p, a } = twoClips();
    let ok = true;
    const q = produce(p, (d) => void (ok = setTransition(d, a, 'in', { kind: 'dissolve', duration: 10 })));
    expect(ok).toBe(false);
    expect(q.clips[a].transitionIn).toBeUndefined();
  });

  it('Entfernen löscht auch das Gegenstück', () => {
    const { p, a, b } = twoClips();
    let q = produce(p, (d) => void setTransition(d, a, 'out', { kind: 'dissolve', duration: 20 }));
    q = produce(q, (d) => void setTransition(d, b, 'in', null));
    expect(q.clips[a].transitionOut).toBeUndefined();
    expect(q.clips[b].transitionIn).toBeUndefined();
  });

  it('Verschieben/Trimmen, das den Nachbarn trennt, entfernt den Übergang (prune)', () => {
    const { p, a, b } = twoClips();
    let q = produce(p, (d) => void setTransition(d, b, 'in', { kind: 'dissolve', duration: 20 }));
    q = produce(q, (d) => {
      trimClip(d, a, { end: 90 }); // Lücke 90..100
      pruneTransitions(d);
    });
    expect(q.clips[a].transitionOut).toBeUndefined();
    expect(q.clips[b].transitionIn).toBeUndefined();
  });

  it('Kürzen eines Clips begrenzt die Dauer nachträglich', () => {
    const { p, a, b } = twoClips();
    let q = produce(p, (d) => void setTransition(d, b, 'in', { kind: 'dissolve', duration: 200 }));
    q = produce(q, (d) => {
      trimClip(d, b, { end: 130 }); // B ist nur noch 30 lang -> max 60
      pruneTransitions(d);
    });
    expect(q.clips[b].transitionIn!.duration).toBe(60);
    expect(q.clips[a].transitionOut!.duration).toBe(60);
  });

  it('Teilen setzt an der Trennstelle keinen Übergang', () => {
    const { p, a, b } = twoClips();
    let q = produce(p, (d) => void setTransition(d, b, 'out', { kind: 'fade', duration: 10 }));
    let right = '';
    q = produce(q, (d) => void (right = splitClip(d, b, 150)!));
    expect(q.clips[b].transitionOut).toBeUndefined();
    expect(q.clips[right].transitionOut).toEqual({ kind: 'fade', duration: 10 });
    expect(q.clips[right].transitionIn).toBeUndefined();
    expect(q.clips[a]).toBeDefined();
  });
});

describe('Ripple-Delete', () => {
  it('zieht nachfolgende Clips derselben Spur lückenlos nach vorne, andere Spuren bleiben', () => {
    const { p, a, b, v } = twoClips();
    let c = '';
    let other = '';
    const q0 = produce(p, (d) => {
      const cc = createMediaClip(video, 'video', v, FPS);
      cc.duration = 50;
      c = insertClip(d, cc, 200).id;
      d.tracks.push({ ...d.tracks.find((t) => t.id === v)!, id: 'v2', name: 'V2' });
      const o = createMediaClip(video, 'video', 'v2', FPS);
      o.duration = 80;
      other = insertClip(d, o, 120).id;
    });
    const q = produce(q0, (d) => void rippleDelete(d, [b]));
    expect(q.clips[b]).toBeUndefined();
    expect(q.clips[a].start).toBe(0);
    expect(q.clips[c].start).toBe(100);
    expect(clipEnd(q.clips[a])).toBe(q.clips[c].start); // lückenlos
    expect(q.clips[other].start).toBe(120);
  });

  it('mehrere Clips gleichzeitig: Verschiebung ist die Summe der davorliegenden gelöschten Dauern', () => {
    const { p, a, b, v } = twoClips();
    let c = '';
    const q0 = produce(p, (d) => {
      const cc = createMediaClip(video, 'video', v, FPS);
      cc.duration = 50;
      c = insertClip(d, cc, 200).id;
    });
    const q = produce(q0, (d) => void rippleDelete(d, [a, b]));
    expect(q.clips[c].start).toBe(0);
  });

  it('gesperrte Spuren werden nicht verändert', () => {
    const { p, b, v } = twoClips();
    const q0 = produce(p, (d) => void (d.tracks.find((t) => t.id === v)!.locked = true));
    const q = produce(q0, (d) => void rippleDelete(d, [b]));
    expect(q.clips[b]).toBeDefined();
  });
});

describe('Kompatibilität alter .nle.json', () => {
  it('Dateien ohne Übergangsfelder laden unverändert', () => {
    const { p } = twoClips();
    const text = serializeProject(p);
    expect(text.includes('transition')).toBe(false);
    const back = parseProject(text);
    for (const c of Object.values(back.clips)) {
      expect(c.transitionIn).toBeUndefined();
      expect(c.transitionOut).toBeUndefined();
    }
  });

  it('Übergänge überleben Speichern/Laden; Müll wird verworfen', () => {
    const { p, a, b } = twoClips();
    const q = produce(p, (d) => void setTransition(d, b, 'in', { kind: 'dissolve', duration: 20 }));
    const back = parseProject(serializeProject(q));
    expect(back.clips[b].transitionIn).toEqual({ kind: 'dissolve', duration: 20 });
    expect(back.clips[a].transitionOut).toEqual({ kind: 'dissolve', duration: 20 });

    const raw = JSON.parse(serializeProject(q));
    raw.project.clips[a].transitionIn = { kind: 'wipe', duration: 10 };
    raw.project.clips[b].transitionOut = { kind: 'fade', duration: -3 };
    const bad = parseProject(JSON.stringify(raw));
    expect(bad.clips[a].transitionIn).toBeUndefined();
    expect(bad.clips[b].transitionOut).toBeUndefined();
  });
});

describe('Übergänge: Auswertung', () => {
  const D = 20; // Cross-Dissolve-Dauer: Fenster [90, 110)
  function dissolved() {
    const { p, a, b } = twoClips();
    return { a, b, p: produce(p, (d) => void setTransition(d, b, 'in', { kind: 'dissolve', duration: D })) };
  }

  it('ausserhalb des Fensters nur ein Clip, im Fenster zwei Ebenen', () => {
    const { p, a, b } = dissolved();
    expect(evaluateFrame(p, 80).visual.map((l) => l.clipId)).toEqual([a]);
    expect(evaluateFrame(p, 89).visual.map((l) => l.clipId)).toEqual([a]);
    expect(evaluateFrame(p, 90).visual.map((l) => l.clipId)).toEqual([a, b]); // B läuft vorab
    expect(evaluateFrame(p, 99).visual.map((l) => l.clipId)).toEqual([a, b]);
    expect(evaluateFrame(p, 100).visual.map((l) => l.clipId)).toEqual([a, b]); // A läuft nach
    expect(evaluateFrame(p, 109).visual.map((l) => l.clipId)).toEqual([a, b]);
    expect(evaluateFrame(p, 110).visual.map((l) => l.clipId)).toEqual([b]);
  });

  it('echter Cross-Dissolve: unten voll deckend, oben Fortschritt p, monoton steigend', () => {
    const { p } = dissolved();
    let last = -1;
    for (let f = 90; f < 110; f++) {
      const v = evaluateFrame(p, f).visual;
      expect(v[0].transform.opacity).toBeCloseTo(1, 6);
      const alpha = v[1].transform.opacity;
      expect(alpha).toBeCloseTo(dissolveProgress(100, D, f), 6);
      expect(alpha).toBeGreaterThan(last);
      last = alpha;
    }
    expect(dissolveProgress(100, D, 100)).toBeCloseTo(0.525, 6); // symmetrisch um den Schnitt
  });

  it('Audio-Crossfade ist Equal-Power (Summe der Quadrate = 1)', () => {
    const { p, a, b } = dissolved();
    for (let f = 90; f < 110; f++) {
      const au = evaluateFrame(p, f).audio;
      const ga = au.find((x) => x.clipId === a)!.gain;
      const gb = au.find((x) => x.clipId === b)!.gain;
      expect(ga * ga + gb * gb).toBeCloseTo(1, 6);
    }
    expect(evaluateFrame(p, 80).audio.map((x) => x.clipId)).toEqual([a]);
  });

  it('Partner ohne Quellmaterial: Bild wird gehalten, Ton bleibt stumm', () => {
    let { p, b } = dissolved();
    p = produce(p, (d) => void (d.clips[b].srcIn = 0)); // vor B gibt es kein Material
    const s = evaluateFrame(p, 95); // B-Partner liegt 5 Frames vor seinem Start
    const layer = s.visual.find((l) => l.clipId === b)!;
    expect(layer.hold).toBe(true);
    expect(layer.srcSeconds).toBe(0);
    expect(s.audio.find((x) => x.clipId === b)).toBeUndefined();
  });

  it('Über Schwarz: A fährt zum Schnitt auf 0, B kommt von 0', () => {
    const { p, a, b } = twoClips();
    const q = produce(p, (d) => void setTransition(d, b, 'in', { kind: 'dipToBlack', duration: 20 }));
    const op = (f: number, id: string) => evaluateFrame(q, f).visual.find((l) => l.clipId === id)!.transform.opacity;
    expect(op(89, a)).toBe(1);
    expect(op(99, a)).toBeCloseTo(0.1, 6); // letzter Frame vor dem Schnitt: 1/10
    expect(op(100, b)).toBeCloseTo(0.1, 6); // erster Frame danach: 1/10
    expect(op(109, b)).toBeCloseTo(1, 6);
    expect(evaluateFrame(q, 95).visual).toHaveLength(1); // keine Partner-Ebene
  });

  it('Fade am Clip-Rand dimmt Bild und Ton nur dieses Clips', () => {
    const { p, a } = twoClips();
    const q = produce(p, (d) => void setTransition(d, a, 'in', { kind: 'fade', duration: 10 }));
    const s0 = evaluateFrame(q, 0);
    expect(s0.visual[0].transform.opacity).toBeCloseTo(0.1, 6);
    expect(s0.audio[0].gain).toBeCloseTo(0.1, 6);
    expect(evaluateFrame(q, 20).visual[0].transform.opacity).toBe(1);
  });
});
