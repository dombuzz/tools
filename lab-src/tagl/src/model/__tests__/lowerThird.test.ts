import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { createProject } from '../defaults';
import { LOWER_THIRD_PRESETS, makeLowerThird } from '../defaults';
import { createLowerThirdClip, insertClip } from '../ops';
import { parseProject, serializeProject } from '../serialize';
import {
  TEMPLATE_STORAGE_KEY, applyStyle, createTemplate, deleteTemplate, duplicateTemplate, extractStyle, loadTemplates,
  lowerThirdAnimState, lowerThirdProgress, normalizeLowerThird, parseTemplates, renameTemplate, saveTemplates,
} from '../lowerThird';
import { evaluateFrame } from '../../engine/evaluate';
import type { LowerThirdClip, LowerThirdContent } from '../types';

const memStorage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe('Schema & Migration', () => {
  it('ergänzt alte Einblender (nur 11 Felder) je Vorlage', () => {
    const old = { template: 'callout', title: 'Hinweis', subtitle: '', accent: '#ffcc00', textColor: '#111111', bgColor: '#ffffff', bgOpacity: 1, fontFamily: 'Arial', titleSize: 44, animIn: 12, animOut: 12 };
    const n = normalizeLowerThird(old as any);
    expect(n).toMatchObject({ tag: '', subColor: '#111111', fontWeight: 700, lineHeight: 1.2, padding: 20, radius: 15, align: 'left', anim: 'pop', title: 'Hinweis' });
    expect(normalizeLowerThird({ template: 'bar' } as any).anim).toBe('wipe');
    expect(normalizeLowerThird({ template: 'minimal' } as any).anim).toBe('slideUp');
    expect(normalizeLowerThird({ template: 'box' } as any).tagColor).toBe('#ffffff');
  });
  it('klemmt und ersetzt ungültige Werte', () => {
    const n = normalizeLowerThird({ titleSize: 9999, lineHeight: 0, padding: -5, radius: 500, fontWeight: 123, align: 'x', anim: 'y', accent: 'rot', animIn: 2.6, bgOpacity: 4 } as any);
    expect(n).toMatchObject({ titleSize: 200, lineHeight: 0.9, padding: 0, radius: 80, fontWeight: 100, align: 'left', anim: 'wipe', accent: '#ff4d4f', animIn: 3, bgOpacity: 1 });
    expect(normalizeLowerThird(undefined).template).toBe('bar');
  });
  it('alte .nle.json laden vollständig; Rundlauf bleibt stabil', () => {
    const p0 = createProject();
    const track = p0.tracks.find((t) => t.kind === 'graphic')!.id;
    let p = produce(p0, (d) => void insertClip(d, createLowerThirdClip('box', track, 25), 0));
    const raw: any = JSON.parse(JSON.stringify(p));
    const clip: any = Object.values(raw.clips)[0];
    for (const k of ['tag', 'subColor', 'tagColor', 'fontWeight', 'lineHeight', 'padding', 'radius', 'align', 'anim']) delete clip.lowerThird[k];
    p = parseProject(JSON.stringify({ format: 'nle-project', version: 1, project: raw }));
    const lt = (Object.values(p.clips)[0] as any).lowerThird as LowerThirdContent;
    expect(lt.anim).toBe('fade');
    expect(lt.padding).toBe(Math.round(lt.titleSize * 0.45));
    const again = parseProject(serializeProject(p));
    expect((Object.values(again.clips)[0] as any).lowerThird).toEqual(lt);
  });
  it('Standardvorlagen sind vollständig normalisiert', () => {
    for (const t of Object.values(LOWER_THIRD_PRESETS)) expect(normalizeLowerThird(t.content)).toEqual(t.content);
  });
});

describe('Animations-Fortschritt', () => {
  it('Frame → pin/pout', () => {
    expect(lowerThirdProgress(0, 100, 10, 20)).toEqual({ pin: 0, pout: 0 });
    expect(lowerThirdProgress(5, 100, 10, 20)).toEqual({ pin: 0.5, pout: 0 });
    expect(lowerThirdProgress(50, 100, 10, 20)).toEqual({ pin: 1, pout: 0 });
    expect(lowerThirdProgress(90, 100, 10, 20)).toEqual({ pin: 1, pout: 0.5 });
    expect(lowerThirdProgress(99, 100, 10, 20).pout).toBeCloseTo(0.95);
    expect(lowerThirdProgress(0, 100, 0, 0)).toEqual({ pin: 1, pout: 0 }); // Dauer 0 = sofort da
  });
  it('evaluateFrame nutzt dieselbe Berechnung', () => {
    const p0 = createProject();
    const track = p0.tracks.find((t) => t.kind === 'graphic')!.id;
    let id = '';
    const p = produce(p0, (d) => {
      const c = insertClip(d, createLowerThirdClip('bar', track, 25), 10) as LowerThirdClip;
      c.lowerThird.animIn = 10;
      c.lowerThird.animOut = 10;
      id = c.id;
    });
    const dur = p.clips[id].duration;
    const f = (frame: number) => evaluateFrame(p, frame).visual.find((l) => l.clipId === id)!;
    expect(f(15).pin).toBeCloseTo(0.5);
    expect(f(10 + dur - 5).pout).toBeCloseTo(0.5);
  });
  it('Zustand je Animation: Position und Deckkraft', () => {
    const none = lowerThirdAnimState('none', 0, 0);
    expect(none).toMatchObject({ alpha: 1, reveal: 1, dx: 0, dy: 0 });
    const fade = lowerThirdAnimState('fade', 0.5, 0);
    expect(fade.alpha).toBeCloseTo(0.5, 6); // easeInOut(0.5) = 0.5
    expect(lowerThirdAnimState('fade', 1, 0).alpha).toBe(1);
    expect(lowerThirdAnimState('fade', 1, 1).p).toBe(0);
    expect(lowerThirdAnimState('slideLeft', 0, 0)).toMatchObject({ alpha: 0, dx: -0.45 });
    expect(lowerThirdAnimState('slideLeft', 1, 0)).toMatchObject({ alpha: 1, dx: 0 });
    expect(lowerThirdAnimState('slideUp', 0, 0).dy).toBeCloseTo(0.6);
    expect(lowerThirdAnimState('slideUp', 1, 0).dy).toBe(0);
    const w = lowerThirdAnimState('wipe', 0.5, 0);
    expect(w.reveal).toBeCloseTo(0.5);
    expect(w.alpha).toBe(1);
    expect(lowerThirdAnimState('wipe', 1, 0.5).reveal).toBeCloseTo(0.5);
    expect(lowerThirdAnimState('wipe', 1, 1).reveal).toBe(0);
    const pop = lowerThirdAnimState('pop', 1, 0);
    expect(pop.scale).toBeCloseTo(1);
    expect(lowerThirdAnimState('pop', 0, 0).scale).toBeCloseTo(0.8);
    // monoton beim Einblenden
    let prev = -1;
    for (let i = 0; i <= 10; i++) {
      const a = lowerThirdAnimState('fade', i / 10, 0).alpha;
      expect(a).toBeGreaterThanOrEqual(prev);
      prev = a;
    }
  });
});

describe('Eigene Vorlagen', () => {
  const content = (patch: Partial<LowerThirdContent> = {}): LowerThirdContent => ({ ...makeLowerThird('bar'), title: 'Anna Muster', subtitle: 'Gemeindepräsidentin', tag: 'LIVE', ...patch });

  it('Stil extrahieren enthält keine Texte; Anwenden behält die Texte', () => {
    const style = extractStyle(content({ accent: '#00ff00', anim: 'slideLeft', align: 'right', template: 'box' }));
    expect(style).not.toHaveProperty('title');
    expect(style).not.toHaveProperty('tag');
    const target = content({ title: 'Max', subtitle: 'Sprecher', tag: 'O-TON' });
    const out = applyStyle(target, style);
    expect(out).toMatchObject({ title: 'Max', subtitle: 'Sprecher', tag: 'O-TON', accent: '#00ff00', anim: 'slideLeft', align: 'right', template: 'box' });
    expect(target.accent).toBe('#ff4d4f'); // Original unverändert
  });
  it('anlegen, umbenennen, duplizieren, löschen (eindeutige Namen)', () => {
    let list = createTemplate([], '  Lokal ', content());
    expect(list[0].name).toBe('Lokal');
    list = createTemplate(list, 'Lokal', content());
    expect(list.map((t) => t.name)).toEqual(['Lokal', 'Lokal 2']);
    list = createTemplate(list, '', content());
    expect(list[2].name).toBe('Eigene Vorlage');
    list = renameTemplate(list, list[1].id, 'Sport');
    expect(list[1].name).toBe('Sport');
    expect(renameTemplate(list, list[1].id, '   ')).toBe(list);
    list = renameTemplate(list, list[1].id, 'Lokal'); // Name vergeben
    expect(list[1].name).toBe('Lokal 2');
    const id = list[0].id;
    list = duplicateTemplate(list, id);
    expect(list.map((t) => t.name)).toEqual(['Lokal', 'Lokal Kopie', 'Lokal 2', 'Eigene Vorlage']);
    expect(new Set(list.map((t) => t.id)).size).toBe(4);
    list = deleteTemplate(list, id);
    expect(list).toHaveLength(3);
    expect(duplicateTemplate(list, 'gibt-es-nicht')).toBe(list);
  });
  it('Speichern/Laden über localStorage, projektunabhängig und robust', () => {
    const st = memStorage();
    expect(loadTemplates(st)).toEqual([]);
    const list = createTemplate([], 'A', content({ accent: '#123456', anim: 'wipe' }));
    expect(saveTemplates(st, list)).toBe(true);
    expect(st.m.has(TEMPLATE_STORAGE_KEY)).toBe(true);
    const back = loadTemplates(st);
    expect(back).toEqual(list);
    expect(saveTemplates(undefined, list)).toBe(false);
    expect(saveTemplates({ getItem: () => null, setItem: () => { throw new Error('quota'); } }, list)).toBe(false);
  });
  it('defekte oder alte Speicherstände werden bereinigt', () => {
    expect(parseTemplates('{kaputt')).toEqual([]);
    expect(parseTemplates(null)).toEqual([]);
    expect(parseTemplates(JSON.stringify({ templates: [null, { name: 5 }, { id: 'x', name: 'Alt', style: { template: 'minimal', accent: '#abcdef' } }, { id: 'x', name: 'Doppelt', style: {} }] }))).toMatchObject([
      { id: 'x', name: 'Alt', style: { template: 'minimal', accent: '#abcdef', anim: 'slideUp' } },
      { name: 'Doppelt' },
    ]);
    const ids = parseTemplates(JSON.stringify([{ id: 'x', name: 'a', style: {} }, { id: 'x', name: 'b', style: {} }])).map((t) => t.id);
    expect(new Set(ids).size).toBe(2);
  });
  it('Clip aus eigener Vorlage übernimmt Stil, nicht die Textvorgaben der Vorlage', () => {
    const style = extractStyle(content({ template: 'callout', accent: '#00ffaa', align: 'center' }));
    const p0 = createProject();
    const track = p0.tracks.find((t) => t.kind === 'graphic')!.id;
    const clip = createLowerThirdClip('bar', track, 25, style);
    expect(clip.lowerThird).toMatchObject({ template: 'callout', accent: '#00ffaa', align: 'center' });
    expect(clip.lowerThird.title).toBe(makeLowerThird('callout').title);
  });
});
