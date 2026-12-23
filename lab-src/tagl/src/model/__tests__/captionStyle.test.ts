import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CAPTION_STYLE, captionLayer, captionOverrideLabel, cleanCaptionOverride, exportSrt, exportVtt, mergeCaptionStyle, normalizeCaptionStyle, parseCaptions, patchCaptionOverride,
  type CaptionOverride, type CaptionStyle,
} from '../captions';
import { createProject } from '../defaults';
import { captionCuesOf, duplicateClips, importCaptionCues, splitClip } from '../ops';
import { pasteAttributes } from '../sequence';
import { parseProject, serializeProject } from '../serialize';
import type { CaptionClip, Project } from '../types';
import { evaluateFrame } from '../../engine/evaluate';
import { frameKey } from '../../engine/frameKey';

const SPUR: CaptionStyle = { ...DEFAULT_CAPTION_STYLE, fontSize: 60, color: '#ffee00', position: 'top', margin: 10, background: '#112233', bgOpacity: 0.4, bold: false };

/** Projekt mit drei Cues (0–50, 50–100, 100–150) auf einer Spur mit dem Stil SPUR */
function setup(...styles: (CaptionOverride | undefined)[]) {
  const p = createProject();
  const cues = ['eins', 'zwei drei', 'vier'].map((text, i) => ({ id: `c${i}`, startFrame: i * 50, endFrame: (i + 1) * 50, text }));
  const { trackId } = importCaptionCues(p, cues);
  p.tracks.find((t) => t.id === trackId)!.caption = { ...SPUR };
  const clips = clipsOf(p);
  styles.forEach((s, i) => { if (s) clips[i].caption.style = s; });
  return { p, trackId, clips };
}
const clipsOf = (p: Project) => Object.values(p.clips).filter((c): c is CaptionClip => c.kind === 'caption').sort((a, b) => a.start - b.start);
const layerAt = (p: Project, f: number) => evaluateFrame(p, f).visual[0];

describe('Cue-Stil über Spurstil', () => {
  it('überschreibt nur die gesetzten Werte', () => {
    expect(mergeCaptionStyle(SPUR, { color: '#ff0000', position: 'middle' })).toEqual({ ...SPUR, color: '#ff0000', position: 'middle' });
    for (const k of Object.keys(SPUR) as (keyof CaptionStyle)[]) {
      const own = { fontFamily: 'Georgia, serif', fontSize: 33, bold: true, color: '#010203', position: 'bottom', align: 'right', background: '#abcdef', bgOpacity: 1, margin: 0, showSpeaker: true }[k];
      const m = mergeCaptionStyle(SPUR, { [k]: own });
      expect(m[k]).toBe(own);
      expect({ ...m, [k]: SPUR[k] }).toEqual(SPUR); // alles andere bleibt
    }
  });
  it('fällt ohne, mit leerem und mit ungültigem Stil sauber auf die Spur zurück', () => {
    const kaputt = { color: 'rot', fontSize: NaN, position: 'quer', align: 3, background: 'x', bgOpacity: '1', margin: null, bold: 'ja', showSpeaker: 1, fontFamily: '', fremd: true };
    for (const own of [undefined, null, {}, kaputt as any]) expect(mergeCaptionStyle(SPUR, own)).toEqual(SPUR);
    // ohne Spurstil gilt der Standard
    expect(mergeCaptionStyle(undefined, undefined)).toEqual(DEFAULT_CAPTION_STYLE);
    expect(mergeCaptionStyle(undefined, { margin: 20 })).toEqual({ ...DEFAULT_CAPTION_STYLE, margin: 20 });
  });
  it('Box: `null` schaltet sie für den Cue aus, eine Farbe schaltet sie ein', () => {
    expect(mergeCaptionStyle(SPUR, { background: null }).background).toBeNull();
    expect(mergeCaptionStyle({ ...SPUR, background: null }, {}).background).toBeNull();
    expect(mergeCaptionStyle({ ...SPUR, background: null }, { background: '#000000' }).background).toBe('#000000');
    expect(mergeCaptionStyle(SPUR, { bgOpacity: 0 }).bgOpacity).toBe(0); // 0 ist ein Wert, kein Fehlen
  });
  it('bereinigt: klemmt Zahlen, verwirft Fremdes, leer → keine Abweichung', () => {
    expect(cleanCaptionOverride({ fontSize: 9999, bgOpacity: -2, margin: 80, fremd: 1, color: '#FFF' })).toEqual({ fontSize: 300, bgOpacity: 0, margin: 40 });
    for (const x of [undefined, null, {}, [], 'x', 5, { fremd: 1 }, { color: undefined }]) expect(cleanCaptionOverride(x)).toBeUndefined();
  });
  it('einzelne Felder ändern und zurückgeben', () => {
    let own = patchCaptionOverride(undefined, { color: '#ff0000' });
    own = patchCaptionOverride(own, { position: 'top' });
    expect(own).toEqual({ color: '#ff0000', position: 'top' });
    expect(captionOverrideLabel(own!)).toBe('Eigener Stil: Position, Farbe');
    own = patchCaptionOverride(own, { color: undefined });
    expect(own).toEqual({ position: 'top' });
    expect(patchCaptionOverride(own, { position: undefined })).toBeUndefined();
  });
  it('Wert wie im Spurstil ist keine Abweichung, andere eigene Werte bleiben', () => {
    expect(patchCaptionOverride({ color: '#ff0000', fontSize: 80 }, { fontSize: 60 }, SPUR)).toEqual({ color: '#ff0000' });
    expect(patchCaptionOverride({ background: null }, { background: SPUR.background }, SPUR)).toBeUndefined();
    expect(patchCaptionOverride(undefined, { background: null }, { ...SPUR, background: null })).toBeUndefined();
    expect(patchCaptionOverride(undefined, { position: 'bottom' }, SPUR)).toEqual({ position: 'bottom' }); // Spur steht oben
    expect(patchCaptionOverride(undefined, { position: 'bottom' })).toBeUndefined(); // Spur ohne Stil: Standard unten
  });
});

describe('Auswertung', () => {
  it('Cue mit eigenem Stil neben Cues im Spurstil', () => {
    const { p } = setup(undefined, { color: '#ff0000', fontSize: 90, position: 'bottom', bgOpacity: 1 });
    const [a, b, c] = [10, 60, 110].map((f) => layerAt(p, f));
    expect(a.text).toMatchObject({ color: '#ffee00', fontSize: 60, bgOpacity: 0.4, bold: false, background: '#112233' });
    expect(b.text).toMatchObject({ color: '#ff0000', fontSize: 90, bgOpacity: 1, bold: false, background: '#112233' });
    expect(a.transform.y).toBeLessThan(0);
    expect(b.transform.y).toBeGreaterThan(0);
    expect(c.text).toMatchObject({ color: '#ffee00', fontSize: 60 });
    expect(b.transform.scale).toBe(1); // Grösse über die Schrift, nicht über Skalierung – bleibt scharf
  });
  it('Änderung am Spurstil wirkt weiter auf alle nicht überschriebenen Werte', () => {
    const { p, trackId } = setup({ color: '#ff0000' });
    p.tracks.find((t) => t.id === trackId)!.caption = { ...SPUR, color: '#00ff00', fontSize: 24 };
    expect(layerAt(p, 10).text).toMatchObject({ color: '#ff0000', fontSize: 24 });
    expect(layerAt(p, 60).text).toMatchObject({ color: '#00ff00', fontSize: 24 });
  });
  it('leerer Stil ergibt genau dasselbe Bild wie keiner', () => {
    const [ohne, leer] = [setup().p, setup({}, {}, {}).p];
    for (const f of [0, 60, 149]) expect(frameKey(evaluateFrame(leer, f), 1920, 1080)).toBe(frameKey(evaluateFrame(ohne, f), 1920, 1080));
  });
  it('Zeilenumbruch rechnet mit der eigenen Schriftgrösse', () => {
    const lang = 'Ein ziemlich langer Untertitel, der bei grosser Schrift umbrechen muss';
    const { p, clips } = setup();
    clips[0].caption.text = lang;
    expect(layerAt(p, 10).text!.text.split('\n')).toHaveLength(lang.length * 60 * 0.55 > 1920 * 0.9 ? 2 : 1);
    clips[0].caption.style = { fontSize: 150 };
    expect(layerAt(p, 10).text!.text.split('\n').length).toBeGreaterThan(3);
  });
  it('Ausrichtung: Kante im Rand, Zeilen auf derselben Seite; zentriert wie bisher', () => {
    const at = (align: CaptionStyle['align']) => captionLayer({ ...SPUR, align }, { text: 'a' }, 1000, 500);
    expect(at('left')).toMatchObject({ x: -450, anchor: 'left', text: { align: 'left' } });
    expect(at('right')).toMatchObject({ x: 450, anchor: 'right', text: { align: 'right' } });
    expect(at('center')).toMatchObject({ x: 0, text: { align: 'center' } });
    expect('anchor' in at('center')).toBe(false);
    const { p } = setup({ align: 'left' });
    expect(layerAt(p, 10)).toMatchObject({ anchor: 'left', transform: { x: -1920 * 0.45 } });
    expect(layerAt(p, 60).anchor).toBeUndefined();
    expect(layerAt(p, 60).transform.x).toBe(0);
  });
});

describe('Projektdatei und Bearbeitung', () => {
  it('alte Projekte: kein `style`, zentriert, Bild unverändert', () => {
    const { p, trackId } = setup();
    const roh = JSON.parse(serializeProject(p));
    delete roh.project.tracks.find((t: any) => t.id === trackId).caption.align; // Feld gab es noch nicht
    const q = parseProject(JSON.stringify(roh));
    expect(q.tracks.find((t) => t.id === trackId)!.caption).toEqual(SPUR);
    for (const c of clipsOf(q)) expect(c.caption).toEqual({ text: c.caption.text });
    for (const f of [10, 60, 110]) expect(evaluateFrame(q, f).visual).toEqual(evaluateFrame(p, f).visual);
  });
  it('Speichern und Laden behält den Stil; Ungültiges fällt weg', () => {
    const own: CaptionOverride = { align: 'right', background: null, bgOpacity: 0.25 };
    const { p, clips } = setup(own, { color: 'rot', fontSize: 9999 } as any, { fremd: 1 } as any);
    clips[0].caption.speaker = 'Anna';
    const q = clipsOf(parseProject(serializeProject(p)));
    expect(q[0].caption).toEqual({ text: 'eins', speaker: 'Anna', style: own });
    expect(q[1].caption.style).toEqual({ fontSize: 300 });
    expect('style' in q[2].caption).toBe(false);
  });
  it('Teilen und Duplizieren nehmen den Stil mit, Kopien sind unabhängig', () => {
    const { p, clips } = setup(undefined, { color: '#ff0000' });
    const id = clips[1].id;
    const right = p.clips[splitClip(p, id, 75)!] as CaptionClip;
    expect(right.caption).toEqual({ text: 'drei', style: { color: '#ff0000' } });
    right.caption.style!.color = '#00ff00';
    expect((p.clips[id] as CaptionClip).caption.style).toEqual({ color: '#ff0000' });
    const kopie = p.clips[duplicateClips(p, [id])[0]] as CaptionClip;
    expect(kopie.caption.style).toEqual({ color: '#ff0000' });
    expect(kopie.caption.style).not.toBe((p.clips[id] as CaptionClip).caption.style);
  });
  it('Attribute einfügen überträgt oder entfernt den eigenen Stil', () => {
    const { p, clips: [a, b, c] } = setup({ color: '#ff0000' }, undefined, { margin: 3 });
    pasteAttributes(p, a, [b.id, c.id], { caption: true });
    expect([b.caption.style, c.caption.style]).toEqual([{ color: '#ff0000' }, { color: '#ff0000' }]);
    b.caption.style!.color = '#0000ff';
    expect(a.caption.style).toEqual({ color: '#ff0000' });
    delete a.caption.style;
    pasteAttributes(p, a, [b.id], { motion: true });
    expect(b.caption.style).toEqual({ color: '#0000ff' }); // nicht angehakt: bleibt
    pasteAttributes(p, a, [b.id], { caption: true });
    expect('style' in b.caption).toBe(false);
  });
});

describe('SRT und WebVTT bleiben gleich', () => {
  it('Export ist mit und ohne eigenen Stil identisch', () => {
    const [ohne, mit] = [setup().p, setup({ color: '#ff0000', position: 'top' }, { align: 'left' }, { background: null }).p];
    for (const ex of [exportSrt, exportVtt]) expect(ex(captionCuesOf(mit), 25)).toBe(ex(captionCuesOf(ohne), 25));
    expect(exportSrt(captionCuesOf(mit), 25)).toBe('1\n00:00:00,000 --> 00:00:02,000\neins\n\n2\n00:00:02,000 --> 00:00:04,000\nzwei drei\n\n3\n00:00:04,000 --> 00:00:06,000\nvier\n');
  });
  it('Formatierung in Dateien stört nicht: sauberer Text, kein eigener Stil', () => {
    const srt = '1\n00:00:00,000 --> 00:00:02,000\n{\\an8}<font color="#ff0000">Oben</font> <b>fett</b>\n';
    const vtt = 'WEBVTT\n\nSTYLE\n::cue { color: lime }\n\n00:00.000 --> 00:02.000 line:0 align:start position:10%\n<v Anna><c.gelb>Oben</c> <i>kursiv</i>\n';
    const p = createProject();
    for (const [datei, name] of [[srt, 'a.srt'], [vtt, 'a.vtt']]) importCaptionCues(p, parseCaptions(datei, 25, name));
    const c = clipsOf(p);
    expect(c.map((x) => x.caption)).toEqual(expect.arrayContaining([{ text: 'Oben fett' }, { text: 'Oben kursiv', speaker: 'Anna' }]));
    expect(p.tracks.filter((t) => t.kind === 'caption').every((t) => JSON.stringify(normalizeCaptionStyle(t.caption)) === JSON.stringify(DEFAULT_CAPTION_STYLE))).toBe(true);
  });
});
