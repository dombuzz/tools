import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import * as ops from '../ops';
import { parseProject, serializeProject } from '../serialize';
import { breakLines, captionsForClip, cleanTranscript, CUE_RULES, freeTrack, groupWords, putCaptions, type Word } from '../transcript';
import type { Asset, CaptionClip, MediaClip, Project } from '../types';
const say = (t: string, a = 0, d = 0.3, s?: number): Word[] => t.split(' ').map((w, i) => ({ a: a + i * d, b: a + i * d + d * 0.9, t: w, ...(s !== undefined ? { s } : {}) }));
describe('Text zum Ton', () => {
  it('hält Zeilenlänge, Standzeit und Reihenfolge ein und verliert kein Wort', () => {
    const w = say('Jeu sun carschius si a Trin quei ei vid il cunfin linguistic cuort avon Flem ed a casa havein nus adina tschintschau romontsch era cura ch’ils auters vevan gia midau sin tudestg');
    const c = groupWords(w);
    expect(c.flatMap((x) => x.ws.map((y) => y.t)).join(' ')).toBe(w.map((x) => x.t).join(' '));
    for (const [i, x] of c.entries()) { expect(breakLines(x.ws.map((y) => y.t)).split('\n').every((l) => l.length <= CUE_RULES.chars)).toBe(true); expect(x.b - x.a).toBeLessThanOrEqual(CUE_RULES.max + 0.2); if (c[i + 1]) expect(x.b).toBeLessThanOrEqual(c[i + 1].a); }
  });
  it('trennt bei Sprecherwechsel und langer Pause', () => {
    const c = groupWords([...say('Co eis ti vegnius cheu', 0, 0.3, 0), ...say('Cun il tren', 1.6, 0.3, 1), ...say('e lu a pei', 4, 0.3, 1)]);
    expect(c.map((x) => x.ws.map((w) => w.t).join(' '))).toEqual(['Co eis ti vegnius cheu', 'Cun il tren', 'e lu a pei']);
  });
  it('nimmt nur den sichtbaren Ausschnitt, auch mit Tempo', () => {
    const tr = { lang: 'rm', words: say('in dus treis quater tschun sis siat otg', 0, 1), who: [] };
    const c = captionsForClip({ start: 100, duration: 75, srcIn: 50, speed: 1 }, tr, 25);
    expect(c.map((x) => x.text.replace('\n', ' ')).join(' ')).toBe('treis quater tschun');
    expect(c[0].startFrame).toBe(100); expect(c[c.length - 1].endFrame).toBeLessThanOrEqual(175);
    const f = captionsForClip({ start: 0, duration: 50, srcIn: 0, speed: 2 }, tr, 25);
    expect(f.map((x) => x.text.replace('\n', ' ')).join(' ')).toBe('in dus treis quater');
    expect(captionsForClip({ start: 0, duration: 50, srcIn: 0, reverse: true }, tr, 25)).toEqual([]);
  });
  it('wirft Ungültiges weg', () => {
    expect(cleanTranscript({ words: [{ a: 1, b: 0, t: 'x' }, { a: 0, b: 1, t: 5 }] })).toBeUndefined();
    expect(cleanTranscript({ lang: 'rm', words: [{ a: 1, b: 2, t: ' bun ' }, { a: 0, b: 0.5, t: 'eh', s: 1, p: 0.4 }], who: ['A', 3] })).toEqual({ lang: 'rm', words: [{ a: 0, b: 0.5, t: 'eh', s: 1, p: 0.4 }, { a: 1, b: 2, t: 'bun' }], who: ['A', ''] });
  });

  /** Projekt mit einem O-Ton von 20 s und einem Wort je Sekunde */
  const setup = () => {
    const p = createProject();
    const a: Asset = { id: 'a1', name: 'O-Ton.wav', kind: 'audio', size: 1, lastModified: 0, duration: 20, kept: true, transcript: { lang: 'rm', words: say(Array.from({ length: 20 }, (_, i) => `pled${i}`).join(' '), 0, 1), who: [] } };
    p.assets.a1 = a;
    const clip = ops.createMediaClip(a, 'audio', '', p.fps) as MediaClip;
    clip.trackId = freeTrack(p, 'audio', 0, clip.duration);
    ops.insertClip(p, clip, 0);
    return { p, clip };
  };
  const caps = (p: Project) => Object.values(p.clips).filter((c): c is CaptionClip => c.kind === 'caption').sort((x, y) => x.start - y.start);
  const text = (p: Project) => caps(p).map((c) => c.caption.text.replace(/\n/g, ' ')).join(' ');

  it('setzt Untertitel, gruppiert mit dem O-Ton', () => {
    const { p, clip } = setup();
    const ids = putCaptions(p, clip);
    expect(ids.length).toBeGreaterThan(2);
    expect(text(p).split(' ')).toHaveLength(20);
    expect(clip.group).toBeTruthy();
    expect(caps(p).every((c) => c.group === clip.group && c.caption.src === 'a1')).toBe(true);
    expect(new Set(caps(p).map((c) => c.trackId)).size).toBe(1);
  });
  it('bildet sie nach dem Trimmen neu und lässt eigene stehen', () => {
    const { p, clip } = setup();
    putCaptions(p, clip);
    const own = ops.createCaptionClip(ops.addTrack(p, 'caption'), p.fps, 'von Hand', 50);
    own.start = 150;
    p.clips[own.id] = own;
    ops.trimClip(p, clip.id, { start: 5 * p.fps });
    ops.trimClip(p, clip.id, { end: 10 * p.fps });
    putCaptions(p, p.clips[clip.id] as MediaClip);
    const mine = caps(p).filter((c) => c.caption.src);
    expect(mine.map((c) => c.caption.text.replace(/\n/g, ' ')).join(' ')).toBe('pled5 pled6 pled7 pled8 pled9');
    expect(p.clips[own.id]).toBe(own);
    // nichts überlappt auf derselben Spur
    for (const t of p.tracks) { const l = caps(p).filter((c) => c.trackId === t.id); l.forEach((c, i) => { if (i) expect(l[i - 1].start + l[i - 1].duration).toBeLessThanOrEqual(c.start); }); }
  });
  it('lässt nach einem Schnitt die Untertitel des anderen Stücks stehen', () => {
    const { p, clip } = setup();
    putCaptions(p, clip);
    const right = ops.splitClip(p, clip.id, 10 * p.fps);
    const other = caps(p).filter((c) => c.start >= 10 * p.fps).map((c) => c.id);
    ops.trimClip(p, clip.id, { end: 5 * p.fps });
    putCaptions(p, p.clips[clip.id] as MediaClip);
    expect(right).toBeTruthy();
    expect(other.length).toBeGreaterThan(0);
    expect(other.every((id) => p.clips[id])).toBe(true);
    expect(caps(p).filter((c) => c.start < 5 * p.fps).map((c) => c.caption.text.replace(/\n/g, ' ')).join(' ')).toBe('pled0 pled1 pled2 pled3 pled4');
    expect(caps(p).some((c) => c.start >= 5 * p.fps && c.start + c.duration <= 10 * p.fps)).toBe(false);
  });
  it('übersteht Speichern und Laden, Kaputtes fällt weg', () => {
    const { p, clip } = setup();
    putCaptions(p, clip);
    const q = parseProject(serializeProject(p));
    expect(q.assets.a1.transcript?.words).toHaveLength(20);
    expect(q.assets.a1.kept).toBe(true);
    expect(caps(q).every((c) => c.caption.src === 'a1')).toBe(true);
    const raw = JSON.parse(serializeProject(p));
    raw.project.assets.a1.transcript = { words: 'nein' };
    for (const c of Object.values(raw.project.clips) as CaptionClip[]) if (c.kind === 'caption') c.caption.src = 'weg';
    const r = parseProject(JSON.stringify(raw));
    expect(r.assets.a1.transcript).toBeUndefined();
    expect(caps(r).some((c) => c.caption.src)).toBe(false);
  });
});
