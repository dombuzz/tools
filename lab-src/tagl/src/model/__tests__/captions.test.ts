import { describe, expect, it } from 'vitest';
import { captionCuesOf, createCaptionClip, importCaptionCues, insertClip, splitClip } from '../ops';
import { captionLayer, DEFAULT_CAPTION_STYLE, exportSrt, exportVtt, framesToMs, msToFrames, normalizeCaptionStyle, parseCaptions, parseSrt, parseVtt, wrapCaption } from '../captions';
import { createProject } from '../defaults';
import { parseProject, serializeProject } from '../serialize';
import { evaluateFrame } from '../../engine/evaluate';

const SRT = '\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\nHallo <i>Welt</i>\r\nzweite Zeile\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,000\r\nEnde\r\n';

describe('SRT', () => {
  it('liest CRLF, BOM, mehrzeilige Texte und Tags; ms → Frames', () => {
    const c = parseSrt(SRT, 25);
    expect(c).toHaveLength(2);
    expect(c[0]).toMatchObject({ startFrame: 25, endFrame: 88, text: 'Hallo Welt\nzweite Zeile' }); // 3.5 s·25 = 87.5 → 88
    expect(c[1]).toMatchObject({ startFrame: 100, endFrame: 125, text: 'Ende' });
  });
  it('toleriert fehlende Nummern, Punkt statt Komma, kaputte Blöcke', () => {
    const c = parseSrt('00:00:01.5 --> 00:00:02.0\nA\n\nMüll ohne Zeit\n\n1\nxx --> yy\nB\n', 10);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ startFrame: 15, endFrame: 20, text: 'A' });
  });
  it('klemmt: Ende ≤ Beginn → 1 Frame; Überlappung wird gekürzt; unsortiert → sortiert', () => {
    const c = parseSrt('1\n00:00:05,000 --> 00:00:04,000\nspät\n\n2\n00:00:01,000 --> 00:00:06,000\nlang\n', 25);
    expect(c.map((x) => x.text)).toEqual(['lang', 'spät']);
    expect(c[0].endFrame).toBe(c[1].startFrame);
    expect(c[1].endFrame).toBeGreaterThan(c[1].startFrame);
  });
  it('Roundtrip bei 25, 30 und 24 fps ist frame-genau', () => {
    for (const fps of [24, 25, 30, 50]) {
      const cues = [
        { id: 'a', startFrame: 0, endFrame: 7, text: 'eins' },
        { id: 'b', startFrame: 13, endFrame: 91, text: 'zwei\nzeilen' },
        { id: 'c', startFrame: 91, endFrame: 4000, text: 'drei' },
      ];
      const back = parseSrt(exportSrt(cues, fps), fps);
      expect(back.map(({ startFrame, endFrame, text }) => ({ startFrame, endFrame, text }))).toEqual(cues.map(({ startFrame, endFrame, text }) => ({ startFrame, endFrame, text })));
    }
  });
  it('Export-Format: Nummerierung, Komma, Stunden', () => {
    const s = exportSrt([{ id: 'x', startFrame: 25 * 3661, endFrame: 25 * 3662, text: 'T' }], 25);
    expect(s).toBe('1\n01:01:01,000 --> 01:01:02,000\nT\n');
  });
});

describe('WebVTT', () => {
  const VTT = 'WEBVTT - Titel\r\n\r\nNOTE Kommentar\r\n\r\nSTYLE\r\n::cue { color: red }\r\n\r\nintro\r\n00:01.000 --> 00:02.500 align:start position:10%\r\n<v Anna>Hallo\r\nzweite\r\n\r\n01:00:00.000 --> 01:00:01.000\r\nSpät\r\n';
  it('liest Kopf, NOTE/STYLE, Cue-ID, Einstellungen, Sprecher, kurze und lange Zeiten', () => {
    const c = parseVtt(VTT, 25);
    expect(c).toHaveLength(2);
    expect(c[0]).toMatchObject({ startFrame: 25, endFrame: 63, text: 'Hallo\nzweite', speaker: 'Anna' });
    expect(c[1]).toMatchObject({ startFrame: 25 * 3600, text: 'Spät' });
  });
  it('Roundtrip inkl. Sprecher', () => {
    const cues = [{ id: 'a', startFrame: 10, endFrame: 60, text: 'Hi', speaker: 'Bo' }, { id: 'b', startFrame: 70, endFrame: 80, text: 'Ok' }];
    const out = exportVtt(cues, 25);
    expect(out.startsWith('WEBVTT\n\n')).toBe(true);
    const back = parseVtt(out, 25);
    expect(back[0]).toMatchObject({ startFrame: 10, endFrame: 60, text: 'Hi', speaker: 'Bo' });
    expect(back[1].speaker).toBeUndefined();
  });
  it('parseCaptions erkennt das Format', () => {
    expect(parseCaptions('WEBVTT\n\n00:00.000 --> 00:01.000\nA\n', 25)).toHaveLength(1);
    expect(parseCaptions(SRT, 25, 'x.srt')).toHaveLength(2);
    expect(parseCaptions('00:00.000 --> 00:01.000\nA\n', 25, 'x.vtt')).toHaveLength(1);
  });
});

describe('Zeit und Darstellung', () => {
  it('ms ↔ Frames', () => {
    expect(msToFrames(1000, 25)).toBe(25);
    expect(framesToMs(1, 30)).toBe(33);
    expect(msToFrames(framesToMs(7, 30), 30)).toBe(7);
  });
  it('Umbruch und Position', () => {
    expect(wrapCaption('eins zwei drei vier fünf sechs', 50, 330).split('\n').length).toBeGreaterThan(1);
    const bottom = captionLayer({ ...DEFAULT_CAPTION_STYLE, position: 'bottom' }, { text: 'a' }, 1920, 1080);
    const top = captionLayer({ ...DEFAULT_CAPTION_STYLE, position: 'top' }, { text: 'a' }, 1920, 1080);
    const mid = captionLayer({ ...DEFAULT_CAPTION_STYLE, position: 'middle' }, { text: 'a' }, 1920, 1080);
    expect(bottom.y).toBeGreaterThan(0);
    expect(top.y).toBeLessThan(0);
    expect(mid.y).toBe(0);
    expect(bottom.text.background).toBe('#000000');
    expect(captionLayer({ ...DEFAULT_CAPTION_STYLE, showSpeaker: true }, { text: 'a', speaker: 'Z' }, 1920, 1080).text.text).toBe('Z:\na');
  });
  it('Stil-Normalisierung klemmt und ersetzt Müll', () => {
    const s = normalizeCaptionStyle({ fontSize: 9999, position: 'quer' as any, color: 'rot', bgOpacity: -2, background: null });
    expect(s.fontSize).toBe(300);
    expect(s.position).toBe('bottom');
    expect(s.color).toBe('#ffffff');
    expect(s.bgOpacity).toBe(0);
    expect(s.background).toBeNull();
  });
});

describe('Untertitel im Projekt', () => {
  const cues = parseSrt(SRT, 25);
  it('Import legt Spur + Clips an und ersetzt Überlappendes', () => {
    const p = createProject();
    const r = importCaptionCues(p, cues);
    expect(p.tracks.find((t) => t.id === r.trackId)!.kind).toBe('caption');
    expect(captionCuesOf(p).map((c) => c.text)).toEqual(['Hallo Welt\nzweite Zeile', 'Ende']);
    importCaptionCues(p, [{ id: 'n', startFrame: 0, endFrame: 200, text: 'Neu' }], r.trackId);
    expect(captionCuesOf(p).map((c) => c.text)).toEqual(['Neu']);
  });
  it('Auswertung: aktiver Cue → Text-Ebene mit Spurstil; ausserhalb nichts', () => {
    const p = createProject();
    importCaptionCues(p, cues);
    expect(evaluateFrame(p, 10).visual).toHaveLength(0);
    const L = evaluateFrame(p, 30).visual;
    expect(L).toHaveLength(1);
    expect(L[0].kind).toBe('text');
    expect(L[0].text!.text).toBe('Hallo Welt\nzweite Zeile');
    expect(L[0].transform.y).toBeGreaterThan(0); // unten
    expect(evaluateFrame(p, 88).visual).toHaveLength(0); // Ende exklusiv
    expect(evaluateFrame(p, 100).visual[0].text!.text).toBe('Ende');
  });
  it('Teilen: Text an Wortgrenze, Zeiten passen', () => {
    const p = createProject();
    const tid = importCaptionCues(p, [{ id: 'a', startFrame: 0, endFrame: 100, text: 'a b c d' }]).trackId;
    const id = Object.values(p.clips).find((c) => c.trackId === tid)!.id;
    const right = splitClip(p, id, 50)!;
    expect(p.clips[id]).toMatchObject({ duration: 50, caption: { text: 'a b' } });
    expect(p.clips[right]).toMatchObject({ start: 50, duration: 50, caption: { text: 'c d' } });
  });
  it('Neu anlegen weicht belegten Zeiten aus; Typen passen nur auf Untertitel-Spuren', () => {
    const p = createProject();
    const tid = importCaptionCues(p, [{ id: 'a', startFrame: 0, endFrame: 100, text: 'x' }]).trackId;
    const c = insertClip(p, createCaptionClip(tid, p.fps), 10);
    expect(c.start).toBeGreaterThanOrEqual(100);
    const video = p.tracks.find((t) => t.kind === 'video')!;
    expect(() => insertClip(p, createCaptionClip(video.id, p.fps), 0)).toThrow();
  });
  it('Alte Projekte ohne Untertitel laden unverändert; Roundtrip behält Stil und Cues', () => {
    const old = createProject();
    expect(parseProject(serializeProject(old)).tracks.every((t) => t.caption === undefined)).toBe(true);
    const p = createProject();
    const tid = importCaptionCues(p, cues).trackId;
    p.tracks.find((t) => t.id === tid)!.caption = { ...DEFAULT_CAPTION_STYLE, position: 'top', fontSize: 70 };
    const q = parseProject(serializeProject(p));
    expect(q.tracks.find((t) => t.id === tid)!.caption).toMatchObject({ position: 'top', fontSize: 70 });
    expect(captionCuesOf(q).map((c) => [c.startFrame, c.endFrame])).toEqual(captionCuesOf(p).map((c) => [c.startFrame, c.endFrame]));
  });
});
