/**
 * Verschachtelte Sequenzen in Schnittlisten: Die EDL löst sie in die Medien darin auf, OTIO behält sie als Stapel. Beide werden wieder eingelesen
 * (readCutLists.ts) und Bild für Bild mit dem verglichen, was Tagl zeigt.
 */
import { describe, expect, it } from 'vitest';
import { createProject } from '../defaults';
import { exportEdlForTrack, exportEdls, exportOtio } from '../interchange';
import type { Loss } from '../losses';
import { buildNested, MAX_SEQUENCE_DEPTH } from '../nesting';
import { createCaptionClip, createLowerThirdClip, createTextClip, addTrack, insertClip, projectDuration, setTransition } from '../ops';
import { activate, addSequence, ensureSequences } from '../tabs';
import { audioTracks, visualTracks } from '../tracks';
import type { Clip, MediaClip, Project, SequenceClip, Transition } from '../types';
import { edlFrames, otioFrames, readEdl, shownBy, type Seen, type Shown } from './readCutLists';

const V = (p: Project, n = 0) => visualTracks(p)[n].id;
const A = (p: Project, n = 0) => audioTracks(p)[n].id;
const briefly = (l: readonly Loss[]) => l.map((x) => `${x.what} ${x.count}`);
let count = 0;
/** Clip aus a, b (Video), m (Ton) oder i (Standbild) direkt ins Projekt legen */
function put(p: Project, assetId: string, trackId: string, start: number, duration: number, srcIn = 0, over: Partial<MediaClip> = {}): MediaClip {
  const c: MediaClip = {
    id: `c${++count}`, kind: p.assets[assetId].kind, assetId, name: p.assets[assetId].name.split('.')[0], trackId, start, duration, srcIn, speed: 1, reverse: false, fadeIn: 0, fadeOut: 0,
    gain: p.assets[assetId].kind === 'video' ? 0 : 1, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, keyframes: {}, ...over,
  };
  p.clips[c.id] = c;
  return c;
}
function project(fps = 25) {
  const p = createProject({ fps });
  ensureSequences(p);
  p.name = 'Film';
  const media = (id: string, name: string, kind: 'video' | 'audio' | 'image', duration?: number) => (p.assets[id] = { id, name, kind, size: 1, lastModified: 0, duration, width: 1920, height: 1080 });
  media('a', 'anna.mp4', 'video', 60);
  media('b', 'berge im abendlicht.mov', 'video', 60);
  media('m', 'musik.wav', 'audio', 60);
  media('i', 'karte.png', 'image');
  return p;
}
/** Neue Sequenz bauen und danach zurück in die vorige */
function inner(p: Project, name: string, build: (p: Project) => void, fps = p.fps): string {
  const back = p.activeSequenceId!;
  const id = addSequence(p, name);
  p.fps = fps;
  build(p);
  activate(p, back);
  return id;
}
function nest(p: Project, id: string, at: number, half: 'picture' | 'sound' | 'both' = 'picture', over: Partial<SequenceClip> = {}): SequenceClip[] {
  const list = buildNested(p, id, at, half === 'sound' ? null : V(p), half === 'picture' ? null : A(p));
  for (const c of list) p.clips[c.id] = Object.assign(c, over);
  return list;
}
const events = (p: Project, track: string, opts = {}) => readEdl(exportEdlForTrack(p, track, opts)!.text, p.fps).map((e) => [e.name, e.kind, ...e.src, ...e.rec, e.speed]);
const stackAt = (p: Project, track: number, child: number) => JSON.parse(exportOtio(p).text).tracks.children[track].children[child];

describe('EDL: Sequenz aufgelöst', () => {
  /** Innen: anna 0–50 ab 100, berge 50–80 ab 200; aussen ab Bild 20 */
  const scene = (over: Partial<SequenceClip> = {}) => {
    const p = project();
    put(p, 'b', V(p), 0, 20, 500);
    const id = inner(p, 'Intro', (q) => void (put(q, 'a', V(q), 0, 50, 100), put(q, 'b', V(q), 50, 30, 200)));
    nest(p, id, 20, 'picture', over);
    return p;
  };
  it('an ihrer Stelle stehen die Clips darin, mit gekürzten Reel-Namen und der Herkunft als Kommentar', () => {
    const p = scene();
    expect(events(p, V(p))).toEqual([['berge im abendlicht.mov', 'C', 500, 520, 0, 20, 1], ['anna.mp4', 'C', 100, 150, 20, 70, 1], ['berge im abendlicht.mov', 'C', 200, 230, 70, 100, 1]]);
    const f = exportEdlForTrack(p, V(p))!;
    expect(f).toMatchObject({ layer: 1, layers: 1, events: 3, losses: [] });
    expect(readEdl(f.text, 25).map((e) => [e.reel, e.notes])).toEqual([['BERGE_IM', []], ['ANNA', ['AUS SEQUENZ: Intro']], ['BERGE_IM', ['AUS SEQUENZ: Intro']]]);
  });
  it('Ausschnitt: nur, was der Clip davon zeigt', () => {
    const p = scene({ srcIn: 30, duration: 35 });
    expect(events(p, V(p)).slice(1)).toEqual([['anna.mp4', 'C', 130, 150, 20, 40, 1], ['berge im abendlicht.mov', 'C', 200, 215, 40, 55, 1]]);
  });
  it('Tempo und Richtung von aussen und innen werden verrechnet, als M2', () => {
    const fast = scene({ speed: 2, duration: 40 });
    expect(events(fast, V(fast)).slice(1)).toEqual([['anna.mp4', 'C', 100, 150, 20, 45, 2], ['berge im abendlicht.mov', 'C', 200, 230, 45, 60, 2]]);
    const back = scene({ reverse: true });
    expect(events(back, V(back)).slice(1)).toEqual([['berge im abendlicht.mov', 'C', 200, 230, 20, 50, -1], ['anna.mp4', 'C', 100, 150, 50, 100, -1]]);
    const twice = project();
    const id = inner(twice, 'Intro', (q) => void put(q, 'a', V(q), 0, 50, 100, { speed: 1.5, reverse: true }));
    nest(twice, id, 0, 'picture', { speed: 0.5, reverse: true, duration: 100 });
    expect(events(twice, V(twice))).toEqual([['anna.mp4', 'C', 100, 175, 0, 100, 18.8 / 25]]);
    expect(exportEdlForTrack(twice, V(twice))!.text).toMatch(/^M2   ANNA +018\.8 +00:00:04:00$/m);
    expect(briefly(exportEdlForTrack(twice, V(twice))!.losses)).toEqual(['tempo 1']); // 18,75 Bilder je Sekunde
  });
  it('Überblendungen darin werden D-Ereignisse, auch im Tempo der äusseren und rückwärts', () => {
    const build = (over: Partial<SequenceClip>) => {
      const p = project();
      const id = inner(p, 'Intro', (q) => {
        put(q, 'a', V(q), 0, 50, 100);
        setTransition(q, put(q, 'b', V(q), 50, 30, 200).id, 'in', { kind: 'wipeLeft', duration: 12 });
      });
      nest(p, id, 0, 'picture', over);
      return readEdl(exportEdlForTrack(p, V(p))!.text, 25).map((e) => [e.name.slice(0, 5), e.kind, e.dissolve, ...e.src, ...e.rec, ...e.notes.filter((n) => n.startsWith('EFFECT'))]);
    };
    expect(build({})).toEqual([['anna.', 'C', 0, 100, 144, 0, 44], ['anna.', 'C', 0, 144, 144, 44, 44], ['berge', 'D', 12, 194, 230, 44, 80, 'EFFECT NAME: WIPE LEFT']]);
    expect(build({ speed: 2, duration: 40 })).toEqual([['anna.', 'C', 0, 100, 144, 0, 22], ['anna.', 'C', 0, 144, 144, 22, 22], ['berge', 'D', 6, 194, 230, 22, 40, 'EFFECT NAME: WIPE LEFT']]);
    // rückwärts läuft die Kante andersherum
    expect(build({ reverse: true })).toEqual([['berge', 'C', 0, 206, 230, 0, 24], ['berge', 'C', 0, 206, 206, 24, 24], ['anna.', 'D', 12, 100, 156, 24, 80, 'EFFECT NAME: WIPE RIGHT']]);
  });
  it('Übergang vom Nachbarn in die Sequenz hinein und wieder hinaus', () => {
    const p = scene();
    const nested = Object.values(p.clips).find((c) => c.kind === 'sequence')!;
    Object.assign(nested, { srcIn: 10, duration: 60 });
    const after = put(p, 'a', V(p), 80, 40, 700);
    expect(setTransition(p, nested.id, 'in', { kind: 'dissolve', duration: 10 }) && setTransition(p, after.id, 'in', { kind: 'dissolve', duration: 10 })).toBe(true);
    expect(events(p, V(p))).toEqual([
      ['berge im abendlicht.mov', 'C', 500, 515, 0, 15, 1], ['berge im abendlicht.mov', 'C', 515, 515, 15, 15, 1], ['anna.mp4', 'D', 105, 150, 15, 60, 1],
      ['berge im abendlicht.mov', 'C', 200, 215, 60, 75, 1], ['berge im abendlicht.mov', 'C', 215, 215, 75, 75, 1], ['anna.mp4', 'D', 695, 740, 75, 120, 1],
    ]);
    expect(exportEdlForTrack(p, V(p))!.losses).toEqual([]);
    // Ab dem ersten Bild gezeigt, hat sie davor nichts: Tagl hält ihr Bild an, die EDL nimmt das Medium
    Object.assign(nested, { srcIn: 0 });
    expect(briefly(exportEdlForTrack(p, V(p))!.losses)).toEqual(['freeze 1']);
    // Fällt der nächste Schnitt der inneren in den Übergang, zeigt ihn die EDL nicht
    Object.assign(nested, { srcIn: 47 });
    nested.duration = 33;
    after.start = 53;
    expect(briefly(exportEdlForTrack(p, V(p))!.losses)).toContain('freeze 1');
    Object.assign(nested, { srcIn: 10, duration: 38 });
    after.start = 58;
    expect(briefly(exportEdlForTrack(p, V(p))!.losses)).toEqual(['over 1']);
  });
  it('mehrere Spuren übereinander: je Ebene eine Datei, die unterste bei den übrigen Clips', () => {
    const p = project();
    put(p, 'a', V(p), 0, 20, 300);
    const id = inner(p, 'Intro', (q) => {
      put(q, 'a', V(q), 0, 80, 100);
      put(q, 'b', V(q, 1), 20, 30, 200);
      put(q, 'm', A(q), 0, 80, 0);
      put(q, 'm', A(q, 1), 10, 20, 400);
    });
    nest(p, id, 20, 'both');
    expect(exportEdls(p).map((f) => [f.filename, f.events, f.layer, f.layers])).toEqual([
      ['Film - Sequenz 1_Video 1.edl', 2, 1, 2], ['Film - Sequenz 1_Video 1_Ebene 2.edl', 1, 2, 2], ['Film - Sequenz 1_Audio 1.edl', 1, 1, 2], ['Film - Sequenz 1_Audio 1_Ebene 2.edl', 1, 2, 2],
    ]);
    expect(events(p, V(p), { layer: 2 })).toEqual([['berge im abendlicht.mov', 'C', 200, 230, 40, 70, 1]]);
    expect(events(p, A(p), { layer: 2 })).toEqual([['musik.wav', 'C', 400, 420, 30, 50, 1]]);
    expect(exportEdlForTrack(p, A(p))!.text).toMatch(/^001  MUSIK +AA /m);
  });
  it('Übergang am Rand einer Sequenz mit mehreren Ebenen: nur die unterste blendet, die anderen beginnen hart und das steht da', () => {
    const p = project();
    put(p, 'a', V(p), 0, 40, 300);
    const id = inner(p, 'Intro', (q) => void (put(q, 'a', V(q), 0, 80, 100), put(q, 'b', V(q, 1), 0, 80, 200)));
    const [c] = nest(p, id, 40, 'picture', { srcIn: 20, duration: 40 });
    setTransition(p, c.id, 'in', { kind: 'dissolve', duration: 10 });
    expect(briefly(exportEdlForTrack(p, V(p))!.losses)).toEqual([]);
    expect(briefly(exportEdlForTrack(p, V(p), { layer: 2 })!.losses)).toEqual(['hard 1']);
  });
  it('stumme und ausgeblendete Spuren der inneren kommen nicht mit, Solo gilt wie im Mix', () => {
    const p = project();
    const id = inner(p, 'Intro', (q) => {
      put(q, 'a', V(q), 0, 50, 100);
      put(q, 'b', V(q, 1), 0, 50, 200);
      q.tracks.find((t) => t.id === V(q, 1))!.muted = true;
      put(q, 'm', A(q), 0, 50, 0);
      put(q, 'm', A(q, 1), 0, 50, 400);
      q.tracks.find((t) => t.id === A(q, 1))!.solo = true;
    });
    nest(p, id, 0, 'both');
    expect(exportEdls(p).map((f) => [f.kind, f.layers, briefly(f.losses)])).toEqual([['V', 1, ['hidden 1']], ['A', 1, ['hidden 1']]]);
    expect(events(p, A(p))[0].slice(2, 4)).toEqual([400, 450]);
  });
  it('andere Bildrate innen: Zeiten in Bildern der äusseren', () => {
    const p = project();
    const id = inner(p, 'Intro', (q) => void (put(q, 'a', V(q), 0, 100, 300), put(q, 'b', V(q), 100, 60, 200)), 50);
    nest(p, id, 10);
    expect(events(p, V(p))).toEqual([['anna.mp4', 'C', 150, 200, 10, 60, 1], ['berge im abendlicht.mov', 'C', 100, 130, 60, 90, 1]]);
    expect(exportEdlForTrack(p, V(p))!.losses).toEqual([]);
  });
  it('Standbilder laufen nicht schneller', () => {
    const p = project();
    const id = inner(p, 'Intro', (q) => void put(q, 'i', V(q), 0, 100));
    nest(p, id, 0, 'picture', { speed: 4, reverse: true, duration: 25 });
    expect(events(p, V(p))).toEqual([['karte.png', 'C', 0, 25, 0, 25, 1]]);
    expect(exportEdlForTrack(p, V(p))!.text).not.toContain('M2');
  });
  it('was zwischen zwei Bilder fällt, fehlt und steht da', () => {
    const p = project();
    const id = inner(p, 'Intro', (q) => void (put(q, 'a', V(q), 0, 41, 100), put(q, 'b', V(q), 41, 2, 200), put(q, 'a', V(q), 43, 57, 300)));
    nest(p, id, 0, 'picture', { speed: 10, duration: 10 });
    const f = exportEdlForTrack(p, V(p))!;
    expect([f.events, briefly(f.losses)]).toEqual([2, ['short 1']]);
    expect(f.losses[0].places).toEqual(['Intro: 00:00:01:16 «berge im abendlicht»']);
    expect(f.text).toContain('* FEHLT: 01:00:00:05 01:00:00:05 KUERZER ALS EIN BILD: Intro > berge im abendlicht');
  });
});

describe('EDL: was nicht geht, steht als Kommentar da', () => {
  const scene = () => {
    const p = project();
    put(p, 'a', V(p), 0, 50, 100);
    const id = inner(p, 'Intro', (q) => {
      put(q, 'b', V(q), 0, 50, 200);
      insertClip(q, { ...createTextClip(V(q, 1), 25), duration: 20 }, 10);
      insertClip(q, createCaptionClip(addTrack(q, 'caption'), 25, 'Grüezi', 25), 5);
    });
    nest(p, id, 50);
    return { p, id };
  };
  it('auf Wunsch bleibt die Sequenz ganz, mit Lage im Kommentar nach dem Ereignis davor', () => {
    const { p } = scene();
    const f = exportEdlForTrack(p, V(p), { flat: false })!;
    expect(f.text.split('\r\n').slice(3)).toEqual([expect.stringMatching(/^001  ANNA /), '* FROM CLIP NAME: anna.mp4', '* FEHLT: 01:00:02:00 01:00:04:00 SEQUENZ, NICHT AUFGELOEST: Intro', '']);
    expect(f.losses).toEqual([{ what: 'nested', kind: 'left', count: 1, label: 'Sequenz, nicht aufgelöst', places: ['00:00:02:00 «Intro»'] }]);
  });
  it('Titel und Untertitel darin werden gezählt, der Titel steht an seiner Stelle', () => {
    const { p } = scene();
    const f = exportEdlForTrack(p, V(p))!;
    expect(f).toMatchObject({ events: 2, layers: 1 });
    expect(f.losses.map((l) => [l.what, l.count, l.places])).toEqual([['title', 1, ['Intro: 00:00:00:10 «Titel»']], ['caption', 1, ['Intro: 00:00:00:05 «Grüezi»']]]);
    expect(readEdl(f.text, 25)[1].notes).toEqual(['AUS SEQUENZ: Intro', 'FEHLT: 01:00:02:10 01:00:03:05 TITEL: Intro > Titel']);
  });
  it('fehlt gleich am Anfang etwas, steht es beim ersten Ereignis: Davor verstehen Kommentare nicht alle Programme', () => {
    const p = project();
    insertClip(p, createLowerThirdClip('bar', V(p), 25), 0);
    put(p, 'a', V(p), 200, 50, 100);
    const lines = exportEdlForTrack(p, V(p))!.text.split('\r\n');
    expect(lines[3]).toMatch(/^001 /);
    expect(lines[5]).toMatch(/^\* FEHLT: 01:00:00:00 01:00:0\d:\d\d EINBLENDER: /);
  });
  it('zu tief verschachtelte und im Kreis verweisende Sequenzen: gezählt, nie endlos', () => {
    const p = project();
    let id = inner(p, 'S0', (q) => void put(q, 'a', V(q), 0, 50, 100));
    // das Modell lässt höchstens MAX_SEQUENCE_DEPTH zu, hier wird eine mehr gebaut
    for (let i = 1; i <= MAX_SEQUENCE_DEPTH; i++) {
      const below = id;
      id = inner(p, `S${i}`, (q) => void nest(q, below, 0));
    }
    nest(p, id, 0);
    expect(exportEdlForTrack(p, V(p))).toMatchObject({ events: 0, losses: [{ what: 'deep', count: 1, places: ['S4: S3: S2: S1: 00:00:00:00 «S0»'] }] });
    expect(briefly(exportOtio(p).losses)).toEqual(['deep 1']);
    expect(exportOtio(p)).toMatchObject({ clips: 0, stacks: 4 });
    // eine Ebene weniger geht
    const q = project();
    let x = inner(q, 'S0', (r) => void put(r, 'a', V(r), 0, 50, 100));
    for (let i = 1; i < MAX_SEQUENCE_DEPTH; i++) {
      const below = x;
      x = inner(q, `S${i}`, (r) => void nest(r, below, 0));
    }
    nest(q, x, 0);
    expect(events(q, V(q))).toEqual([['anna.mp4', 'C', 100, 150, 0, 50, 1]]);
    expect(exportOtio(q)).toMatchObject({ clips: 1, stacks: 4, losses: [] });
    // Kreis
    const r = project();
    const outer = r.activeSequenceId!;
    const y = inner(r, 'Kreis', (s) => {
      put(s, 'a', V(s), 0, 50, 100);
      s.clips.k = { ...put(s, 'a', V(s), 60, 50), id: 'k', kind: 'sequence', sequenceId: outer } as unknown as SequenceClip;
      delete s.clips[`c${count}`];
    });
    nest(r, y, 0);
    expect(briefly(exportEdlForTrack(r, V(r))!.losses)).toEqual(['ring 1']);
    expect(briefly(exportOtio(r).losses)).toEqual(['ring 1']);
  });
});

describe('OTIO: Sequenz bleibt eine Sequenz', () => {
  const scene = (over: Partial<SequenceClip> = {}) => {
    const p = project();
    put(p, 'a', V(p), 0, 20, 500);
    const id = inner(p, 'Intro', (q) => {
      put(q, 'a', V(q), 0, 100, 300);
      put(q, 'b', V(q, 1), 20, 40, 200);
      put(q, 'm', A(q), 0, 100, 0);
      q.markers = [{ id: 'k', frame: 30, name: 'Anfang', color: 'red' }];
    }, 50);
    nest(p, id, 20, 'both', over);
    return { p, id };
  };
  it('Stapel mit eigenen Spuren, Bildrate, Marken und Namen; Bild und Ton je für sich, über die Metadaten verbunden', () => {
    const { p, id } = scene();
    const [picture, sound] = [stackAt(p, 0, 1), stackAt(p, 1, 1)];
    expect(picture).toMatchObject({
      OTIO_SCHEMA: 'Stack.1', name: 'Intro', enabled: true, effects: [], source_range: { start_time: { rate: 25, value: 0 }, duration: { rate: 25, value: 50 } },
      metadata: { nle: { sequenceId: id, sequence: 'Intro', width: 1920, height: 1080, fps: 50, timelineStart: 20, timelineDuration: 50 } },
    });
    expect(picture.children.map((t: { kind: string; children: unknown[] }) => [t.kind, t.children.length])).toEqual([['Video', 1], ['Video', 2]]);
    expect(picture.children[1].children[0]).toMatchObject({ OTIO_SCHEMA: 'Gap.1', source_range: { duration: { rate: 50, value: 20 } } });
    expect(picture.children[0].children[0]).toMatchObject({ name: 'anna', source_range: { start_time: { rate: 50, value: 300 } } });
    expect(picture.markers).toMatchObject([{ name: 'Anfang', color: 'RED', marked_range: { start_time: { rate: 50, value: 30 } } }]);
    expect(sound.children.map((t: { kind: string }) => t.kind)).toEqual(['Audio']);
    expect(sound.metadata.nle.link).toBe(picture.metadata.nle.link);
    expect(sound.metadata.nle.link).toBeTruthy();
    expect(exportOtio(p)).toMatchObject({ tracks: 2, clips: 4, stacks: 2, losses: [] });
  });
  it('Ausschnitt, Tempo und Richtung stehen am Stapel, die Länge ist die in der Spur', () => {
    const { p } = scene({ srcIn: 10, duration: 15, speed: 2, reverse: true });
    expect(stackAt(p, 0, 1)).toMatchObject({
      source_range: { start_time: { value: 10 }, duration: { value: 15 } }, effects: [{ OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: -2 }],
      metadata: { nle: { srcIn: 10, speed: 2, reverse: true } },
    });
  });
  it('Übergänge zum Nachbarn liegen neben dem Stapel', () => {
    const { p } = scene({ srcIn: 10, duration: 40 });
    const nested = Object.values(p.clips).find((c) => c.kind === 'sequence' && !c.sound)!;
    setTransition(p, nested.id, 'in', { kind: 'dissolve', duration: 11 });
    const { children } = JSON.parse(exportOtio(p).text).tracks.children[0];
    expect(children.map((c: { OTIO_SCHEMA: string }) => c.OTIO_SCHEMA)).toEqual(['Clip.2', 'Transition.1', 'Stack.1']);
    expect(children[1]).toMatchObject({ in_offset: { value: 5 }, out_offset: { value: 6 } });
    expect(exportOtio(p).losses).toEqual([]);
  });
  it('Bildspuren von unten, dann A1, A2; stumme und ausgeblendete sind aus', () => {
    const p = project();
    put(p, 'm', A(p, 1), 0, 10);
    put(p, 'm', A(p), 0, 10);
    put(p, 'b', V(p, 1), 0, 10);
    put(p, 'a', V(p), 0, 10);
    p.tracks.find((t) => t.id === V(p, 1))!.muted = true;
    p.tracks.find((t) => t.id === A(p))!.solo = true;
    const { children } = JSON.parse(exportOtio(p).text).tracks;
    expect(children.map((t: { name: string; enabled: boolean }) => [t.name, t.enabled])).toEqual([['Video 1', true], [p.tracks.find((t) => t.id === V(p, 1))!.name, false], ['Audio 1', true], ['Audio 2', false]]);
  });
});

describe('Aufzählung dessen, was fehlt', () => {
  it('jede Stelle einmal, mit Ort und Zeit, auch wenn die Sequenz zweimal vorkommt', () => {
    const p = project();
    const id = inner(p, 'Intro', (q) => {
      put(q, 'a', V(q), 0, 50, 0, { fx: { exposure: 1 }, blend: 'screen', transform: { x: 10, y: 0, scale: 1, rotation: 0, opacity: 1 }, gain: 1 });
      put(q, 'm', A(q), 0, 50, 0, { gain: 0.5, speed: 2, holdPitch: true, fadeIn: 10 });
      q.tracks.find((t) => t.id === A(q))!.gain = 0.7;
      q.master = { gain: 0.8 };
    });
    nest(p, id, 0, 'both');
    nest(p, id, 50, 'both');
    const l = exportOtio(p).losses;
    expect(briefly(l)).toEqual(['embedded 1', 'fx 1', 'motion 1', 'blend 1', 'fade 1', 'gain 1', 'pitch 1', 'strip 1', 'master 1']);
    expect(l.find((x) => x.what === 'strip')!.places).toEqual(['Intro: A1 «Audio 1»']);
    expect(l.find((x) => x.what === 'fx')!.places).toEqual(['Intro: 00:00:00:00 «anna»']);
    expect(briefly(exportEdlForTrack(p, V(p))!.losses)).toEqual(['embedded 1', 'fx 1', 'motion 1', 'blend 1']);
    expect(briefly(exportEdlForTrack(p, A(p))!.losses)).toEqual(['embedded 1', 'fade 1', 'gain 1', 'pitch 1', 'strip 1', 'master 1']);
  });
  it('nur, was im gezeigten Ausschnitt liegt (EDL)', () => {
    const p = project();
    const id = inner(p, 'Intro', (q) => void (put(q, 'a', V(q), 0, 50, 0, { fx: { exposure: 1 } }), put(q, 'b', V(q), 50, 50, 0)));
    nest(p, id, 0, 'picture', { srcIn: 50, duration: 50 });
    expect(exportEdlForTrack(p, V(p))!.losses).toEqual([]);
    expect(briefly(exportOtio(p).losses)).toEqual(['fx 1']);
  });
  it('Übergang über Schwarz zählt einmal, nicht an beiden Clips', () => {
    const p = project();
    put(p, 'a', V(p), 0, 50, 0);
    setTransition(p, put(p, 'b', V(p), 50, 50, 50).id, 'in', { kind: 'dipToBlack', duration: 10 });
    expect(briefly(exportOtio(p).losses)).toEqual(['dip 1']);
    expect(exportOtio(p).losses[0].places).toEqual(['00:00:02:00 «berge im abendlicht»']);
  });
  it('ein Übergang neben einem Titel wird zum harten Schnitt', () => {
    const p = project();
    insertClip(p, { ...createTextClip(V(p), 25), duration: 50 }, 0);
    setTransition(p, put(p, 'a', V(p), 50, 50, 50).id, 'in', { kind: 'dissolve', duration: 10 });
    expect(briefly(exportOtio(p).losses)).toEqual(['title 1', 'hard 1']);
    expect(briefly(exportEdlForTrack(p, V(p))!.losses)).toEqual(['title 1', 'hard 1']);
    // auch, wenn der Titel dahinter liegt oder dort eine Sequenz ist, die nicht aufgelöst wird
    const q = project();
    put(q, 'a', V(q), 0, 50, 50);
    setTransition(q, insertClip(q, { ...createTextClip(V(q), 25), duration: 50 }, 50).id, 'in', { kind: 'dissolve', duration: 10 });
    expect(briefly(exportOtio(q).losses)).toEqual(['title 1', 'hard 1']);
    expect(briefly(exportEdlForTrack(q, V(q))!.losses)).toEqual(['title 1', 'hard 1']);
    const r = project();
    put(r, 'a', V(r), 0, 50, 50);
    const [c] = nest(r, inner(r, 'Intro', (x) => void put(x, 'b', V(x), 0, 50, 50)), 50);
    setTransition(r, c.id, 'in', { kind: 'dissolve', duration: 10 });
    expect(briefly(exportEdlForTrack(r, V(r), { flat: false })!.losses)).toEqual(['nested 1', 'hard 1']);
  });
});

describe('Zufällige Projekte: EDL und OTIO zeigen in jedem Bild dasselbe wie Tagl', () => {
  const SPEEDS = [1, 1, 1, 2, 0.5, 1.5, 3, 0.8];
  function rng(seed: number) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function random(seed: number, dissolves: boolean): Project {
    const rnd = rng(seed), pick = <T,>(l: readonly T[]) => l[Math.floor(rnd() * l.length)], int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    const p = project(), made: string[] = [];
    const fill = (q: Project, below: readonly string[]) => {
      for (const t of [V(q), V(q, 1)]) {
        let at = int(0, 10), last: Clip | null = null;
        for (let n = int(2, 5); n > 0; n--) {
          const speed = pick(SPEEDS), reverse = rnd() < 0.3, inside = below.length && rnd() < 0.5 ? pick(below) : null;
          let c: Clip;
          if (inside) {
            [c] = buildNested(q, inside, at, t, null);
            const total = c.duration, srcIn = int(0, Math.floor(total / 3));
            Object.assign(c, { speed, reverse, srcIn, duration: Math.max(4, Math.floor((total - srcIn - int(0, Math.floor(total / 3))) / speed)) });
            q.clips[c.id] = c;
          } else c = put(q, pick(['a', 'b', 'i']), t, at, int(8, 60), int(100, 900), { speed, reverse });
          if (c.kind === 'image') Object.assign(c, { speed: 1, reverse: false, srcIn: 0 });
          if (dissolves && last && last.start + last.duration === c.start && rnd() < 0.7) setTransition(q, c.id, 'in', { kind: pick(['dissolve', 'zoom', 'wipeLeft'] as Transition['kind'][]), duration: int(2, 14) });
          last = c;
          at += c.duration + (rnd() < 0.2 ? int(1, 8) : 0);
        }
      }
    };
    for (let i = 0; i < 3; i++) made.push(inner(p, `S${i}`, (q) => fill(q, made.slice()), pick([25, 25, 50])));
    fill(p, made);
    return p;
  }
  /** `exact`: auf das Bild genau, sonst so genau, wie es in der EDL geht. Dasselbe Medium kann mehrmals zu sehen sein: Jede Stelle braucht ihre eigene */
  const same = (a: readonly Shown[], b: readonly Seen[], exact: boolean): boolean => {
    const moving = <T extends readonly unknown[]>(l: readonly T[]) => l.filter((x) => x[0] !== 'karte.png'); // Standbilder: nur die Zahl
    const match = (from: readonly Shown[], to: readonly Seen[]): boolean => !to.length || from.some((x, i) => x[0] === to[0][0] && Math.abs(x[1] - to[0][1]) <= (exact ? 0 : to[0][2]) + 1e-3 && match(from.toSpliced(i, 1), to.slice(1)));
    return a.length === b.length && moving(a).length === moving(b).length && match(moving(a), moving(b));
  };

  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('Startwert %i', (seed) => {
    for (const dissolves of [false, true]) {
      const p = random(seed, dissolves), total = projectDuration(p), otio = exportOtio(p), files = exportEdls(p);
      const read = otioFrames(otio.text, p.fps), edl = files.map((f) => edlFrames(f.text, p.fps)), odd: number[] = [];
      expect(otio.losses.filter((l) => l.what !== 'custom' && l.what !== 'freeze')).toEqual([]);
      for (let f = 0; f < total; f++) {
        const real = shownBy(p, f);
        expect(same(read(f), real, true), `OTIO, Bild ${f}: ${JSON.stringify([read(f), real])}`).toBe(true);
        if (!same(edl.flatMap((m) => m.get(f) ?? []), real, false)) odd.push(f);
      }
      // Weicht die EDL irgendwo ab, dann nur um einen Übergang herum, und die Liste sagt es
      const near = files.flatMap((f) => f.losses.filter((l) => ['late', 'freeze', 'over', 'shorter', 'hard'].includes(l.what)));
      if (odd.length) expect(near.length, `EDL weicht unerwähnt ab in ${odd}`).toBeGreaterThan(0);
      if (!dissolves) expect([odd, near]).toEqual([[], []]);
    }
  });
});
