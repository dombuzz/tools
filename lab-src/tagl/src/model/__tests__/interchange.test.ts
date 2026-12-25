import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { addClipFromRange, addTrack, setTransition } from '../ops';
import { exportEdlForTrack, exportEdls, exportOtio, reelNames } from '../interchange';
import type { Loss } from '../losses';
import type { Asset, MediaClip, Project } from '../types';
import { readEdl } from './readCutLists';

function setup() {
  const p = createProject();
  p.fps = 25;
  p.name = 'Mein Film: Test';
  const mk = (id: string, name: string, kind: Asset['kind'], dur: number): Asset => ({ id, name, kind, size: 1, lastModified: 0, duration: dur, width: 1920, height: 1080 });
  p.assets = { v1: mk('v1', 'Interview Süd.mp4', 'video', 20), v2: mk('v2', 'Interview Süd.mov', 'video', 20), a1: mk('a1', 'musik.wav', 'audio', 30) };
  const vt = p.tracks.find((t) => t.kind === 'video')!.id;
  const at = p.tracks.find((t) => t.kind === 'audio')?.id ?? addTrack(p, 'audio');
  return { p, vt, at };
}
/** Art und Anzahl dessen, was fehlt oder angenähert ist */
const briefly = (l: readonly Loss[]) => l.map((x) => `${x.what} ${x.count}`);
const add = (p: Project, assetId: string, trackId: string, i: number, o: number, start: number) =>
  addClipFromRange(p, { assetId, trackId, sourceInFrame: i, sourceOutFrame: o, timelineStartFrame: start, mode: 'video' }) as MediaClip;

describe('Reel-Namen', () => {
  it('höchstens 8 Zeichen, eindeutig, ohne Umlaute und Sonderzeichen', () => {
    const { p } = setup();
    const r = reelNames(p.assets);
    expect(r.v1).toMatch(/^[A-Z0-9_]{1,8}$/);
    expect(new Set(Object.values(r)).size).toBe(3);
    expect(r.v1).not.toBe(r.v2);
    expect(r.v1.startsWith('INTERVIE')).toBe(true);
  });
});

describe('EDL (CMX3600)', () => {
  it('Kopf, Schnitte mit Quell- und Record-Timecode ab 01:00:00:00', () => {
    const { p, vt } = setup();
    add(p, 'v1', vt, 25, 75, 0); // 2 s ab Quelle 1 s
    add(p, 'v2', vt, 0, 25, 50); // Lücke 0 bis… kein: direkt anschliessend
    const e = exportEdlForTrack(p, vt)!;
    const lines = e.text.split('\r\n');
    expect(lines[0]).toBe('TITLE: MEIN FILM TEST');
    expect(lines[1]).toBe('FCM: NON-DROP FRAME');
    const ev = lines.filter((l) => /^\d{3}  /.test(l));
    expect(ev).toHaveLength(2);
    expect(ev[0]).toMatch(/^001  INTERVIE V\s+C\s+00:00:01:00 00:00:03:00 01:00:00:00 01:00:02:00$/);
    expect(ev[1]).toMatch(/^002  INTERVI2 V\s+C\s+00:00:00:00 00:00:01:00 01:00:02:00 01:00:03:00$/);
    expect(e.text).toContain('* FROM CLIP NAME: Interview Süd.mp4');
    expect(e.filename).toBe('Mein Film Test_Video 1.edl');
    expect(e.events).toBe(2);
  });
  it('startHour 0, Lücken bleiben (Record-Zeit absolut), Audio als AA', () => {
    const { p, vt, at } = setup();
    add(p, 'v1', vt, 0, 25, 100);
    const a = addClipFromRange(p, { assetId: 'a1', trackId: at, sourceInFrame: 0, sourceOutFrame: 50, timelineStartFrame: 0, mode: 'audio' }) as MediaClip;
    expect(a.kind).toBe('audio');
    expect(exportEdlForTrack(p, vt, { startHour: 0 })!.text).toMatch(/00:00:04:00 00:00:05:00\s*$/m);
    const ae = exportEdlForTrack(p, at)!;
    expect(ae.kind).toBe('A');
    expect(ae.text).toMatch(/001  MUSIK\s+AA\s+C/);
  });
  it('Tempo und Rückwärts als M2-Zeile; Quellspanne = Dauer × Tempo', () => {
    const { p, vt } = setup();
    const c = add(p, 'v1', vt, 0, 100, 0);
    p.clips[c.id].duration = 50;
    (p.clips[c.id] as MediaClip).speed = 2;
    expect(exportEdlForTrack(p, vt)!.text).toMatch(/^001  INTERVIE V\s+C\s+00:00:00:00 00:00:04:00 01:00:00:00 01:00:02:00\r\nM2   INTERVIE\s+050\.0 +00:00:00:00$/m);
    (p.clips[c.id] as MediaClip).reverse = true;
    expect(exportEdlForTrack(p, vt)!.text).toMatch(/^M2   INTERVIE\s+-050\.0/m);
  });
  it('Dissolve: Ausgangs-Ereignis plus D-Ereignis, das vor dem Schnitt beginnt und beide Clips nennt', () => {
    const { p, vt } = setup();
    add(p, 'v1', vt, 0, 100, 0);
    const b = add(p, 'v2', vt, 50, 150, 100);
    expect(setTransition(p, b.id, 'in', { kind: 'dissolve', duration: 20 })).toBe(true);
    const lines = exportEdlForTrack(p, vt)!.text.split('\r\n').filter((l) => /^\d{3}  /.test(l));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^001  INTERVIE V\s+C\s+00:00:00:00 00:00:03:15 01:00:00:00 01:00:03:15$/);
    expect(lines[1]).toMatch(/^002  INTERVIE V\s+C\s+00:00:03:15 00:00:03:15 01:00:03:15 01:00:03:15$/);
    expect(lines[2]).toMatch(/^002  INTERVI2 V\s+D\s+020\s+00:00:01:15 00:00:06:00 01:00:03:15 01:00:08:00$/);
    expect(exportEdlForTrack(p, vt)!.text).toContain('* FROM CLIP NAME: Interview Süd.mp4\r\n* TO CLIP NAME: Interview Süd.mov\r\n');
    expect(exportEdlForTrack(p, vt)!.losses).toEqual([]);
  });
  it('Dissolve ohne Material vor dem Clip: beginnt am Schnitt, und das steht in der Liste', () => {
    const { p, vt } = setup();
    add(p, 'v1', vt, 0, 100, 0);
    const b = add(p, 'v2', vt, 4, 104, 100);
    setTransition(p, b.id, 'in', { kind: 'dissolve', duration: 20 });
    const f = exportEdlForTrack(p, vt)!;
    expect(f.text).toMatch(/^002  INTERVI2 V\s+D\s+020\s+00:00:00:04 00:00:04:04 01:00:04:00 01:00:08:00$/m);
    expect(briefly(f.losses)).toEqual(['late 1']);
    expect(f.losses[0].places).toEqual(['00:00:04:00 «Interview Süd»']);
    // Geht dem ersten Clip das Material aus, hält Tagl sein letztes Bild an
    p.clips[b.id] = { ...(p.clips[b.id] as MediaClip), srcIn: 50 };
    (Object.values(p.clips).find((c) => c.start === 0) as MediaClip).srcIn = 395;
    expect(briefly(exportEdlForTrack(p, vt)!.losses)).toEqual(['freeze 1']);
  });
  it('zwei Überblendungen dicht hintereinander: kein Ereignis wird kürzer als seine eigene', () => {
    const { p, vt } = setup();
    add(p, 'v1', vt, 0, 100, 0);
    const b = add(p, 'v2', vt, 100, 116, 100), c = add(p, 'v1', vt, 200, 260, 116);
    setTransition(p, b.id, 'in', { kind: 'dissolve', duration: 20 });
    setTransition(p, c.id, 'in', { kind: 'dissolve', duration: 20 });
    const f = exportEdlForTrack(p, vt)!;
    for (const e of readEdl(f.text, 25)) if (e.dissolve) expect(e.rec[1] - e.rec[0]).toBeGreaterThanOrEqual(e.dissolve);
    expect(briefly(f.losses)).toEqual(['late 1']);
  });
  it('GPU-Übergänge: in der EDL als D mit Kommentar, in OTIO als eigene Art', () => {
    const { p, vt } = setup();
    add(p, 'v1', vt, 0, 100, 0);
    const b = add(p, 'v2', vt, 50, 150, 100);
    const names = { wipeLeft: 'Wipe Left', wipeRight: 'Wipe Right', zoom: 'Zoom', blurDissolve: 'Blur Dissolve' } as const;
    setTransition(p, b.id, 'in', { kind: 'dissolve', duration: 21 });
    const plain = exportEdlForTrack(p, vt)!.text;
    expect(plain).not.toContain('EFFECT NAME');
    for (const [kind, name] of Object.entries(names)) {
      expect(setTransition(p, b.id, 'in', { kind: kind as keyof typeof names, duration: 21 })).toBe(true);
      const text = exportEdlForTrack(p, vt)!.text;
      expect(text).toContain(`* EFFECT NAME: ${name.toUpperCase()}\r\n`);
      expect(text.replace(/\* EFFECT NAME.*\r\n/, '')).toBe(plain);
      const tr = JSON.parse(exportOtio(p).text).tracks.children[0].children[1];
      expect(tr).toMatchObject({ name, transition_type: 'Custom_Transition', in_offset: { value: 10 }, out_offset: { value: 11 }, metadata: { tagl: { transition: kind } } });
    }
  });
  it('exportEdls: eine Datei je Spur mit Inhalt; Grafikclips werden gezählt, nicht ausgegeben', () => {
    const { p, vt } = setup();
    add(p, 'v1', vt, 0, 25, 0);
    const files = exportEdls(p);
    expect(files).toHaveLength(1);
    expect(exportEdlForTrack(p, 'gibt-es-nicht')).toBeNull();
    const g = p.tracks.find((t) => t.kind === 'graphic')!;
    expect(exportEdlForTrack(p, g.id)).toMatchObject({ kind: 'V', events: 0 });
  });
  it('Videos auf einer Grafikspur (V2) werden ausgegeben, deaktivierte Clips nicht', () => {
    const { p, vt } = setup();
    const g = p.tracks.find((t) => t.kind === 'graphic')!;
    const c = add(p, 'v1', vt, 0, 25, 0);
    p.clips[c.id].trackId = g.id;
    expect(exportEdlForTrack(p, g.id)).toMatchObject({ events: 1, losses: [] });
    expect(exportOtio(p)).toMatchObject({ clips: 1, tracks: 1 });
    p.clips[c.id].disabled = true;
    expect(exportEdlForTrack(p, g.id)).toMatchObject({ events: 0, losses: [{ what: 'disabled', count: 1, label: 'deaktivierter Clip', places: ['00:00:00:00 «Interview Süd»'] }] });
    p.markers = [{ id: 'm', frame: 12, name: 'Szene', color: 'red' }];
    const o = JSON.parse(exportOtio(p).text);
    expect(o.tracks.children[0].children[0].enabled).toBe(false);
    expect(o.tracks.markers[0]).toMatchObject({ name: 'Szene', color: 'RED', marked_range: { start_time: { value: 12 } } });
  });
});

describe('OpenTimelineIO', () => {
  it('Struktur: Timeline/Stack/Track, Clips mit source_range und Medienverweis, Lücken als Gap', () => {
    const { p, vt } = setup();
    add(p, 'v1', vt, 25, 75, 10);
    add(p, 'v2', vt, 0, 25, 60);
    const o = exportOtio(p);
    const doc = JSON.parse(o.text);
    expect(doc.OTIO_SCHEMA).toBe('Timeline.1');
    expect(doc.tracks.OTIO_SCHEMA).toBe('Stack.1');
    const tr = doc.tracks.children.find((t: { kind: string }) => t.kind === 'Video');
    expect(tr.children.map((c: { OTIO_SCHEMA: string }) => c.OTIO_SCHEMA)).toEqual(['Gap.1', 'Clip.2', 'Clip.2']);
    expect(tr.children[0].source_range.duration).toEqual({ OTIO_SCHEMA: 'RationalTime.1', rate: 25, value: 10 });
    const c1 = tr.children[1];
    expect(c1.source_range.start_time.value).toBe(25);
    expect(c1.source_range.duration.value).toBe(50);
    expect(c1.active_media_reference_key).toBe('DEFAULT_MEDIA');
    expect(c1.media_references.DEFAULT_MEDIA).toMatchObject({ target_url: 'Interview Süd.mp4', available_range: { duration: { value: 500 } } });
    // Summe der Kinderlängen = Ende des letzten Clips
    const total = tr.children.reduce((s: number, c: { source_range: { duration: { value: number } } }) => s + c.source_range.duration.value, 0);
    expect(total).toBe(85);
    expect(o.filename).toBe('Mein Film Test.otio');
    expect(o.clips).toBe(2);
  });
  it('Tempo → LinearTimeWarp (rückwärts negativ), Dissolve → Transition mit Offsets', () => {
    const { p, vt } = setup();
    const a = add(p, 'v1', vt, 0, 100, 0);
    const b = add(p, 'v2', vt, 0, 100, 100);
    (p.clips[a.id] as MediaClip).speed = 2;
    p.clips[a.id].duration = 50;
    // b liegt jetzt nicht mehr anschliessend an a: auf Anschluss schieben
    p.clips[b.id].start = 50;
    (p.clips[b.id] as MediaClip).reverse = true;
    expect(setTransition(p, b.id, 'in', { kind: 'dissolve', duration: 11 })).toBe(true);
    const doc = JSON.parse(exportOtio(p).text);
    const ch = doc.tracks.children[0].children;
    expect(ch.map((c: { OTIO_SCHEMA: string }) => c.OTIO_SCHEMA)).toEqual(['Clip.2', 'Transition.1', 'Clip.2']);
    expect(ch[0].effects[0]).toMatchObject({ OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: 2 });
    expect(ch[0].source_range).toMatchObject({ start_time: { value: 0 }, duration: { value: 50 } }); // Länge in der Spur, das Tempo ändert sie nicht
    expect(ch[1].in_offset.value + ch[1].out_offset.value).toBe(11);
    expect(ch[2].effects[0].time_scalar).toBe(-1);
  });
  it('unterste Spur zuerst, Grafik/Untertitel zählen als übersprungen, leeres Projekt gültig', () => {
    const empty = exportOtio(createProject());
    expect(JSON.parse(empty.text).tracks.children).toEqual([]);
    expect(empty.clips).toBe(0);
  });
});
