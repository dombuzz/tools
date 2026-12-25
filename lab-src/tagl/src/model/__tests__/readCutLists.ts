/**
 * Liest EDL und OTIO wieder ein und sagt, welches Medium in einem Bild zu sehen wäre und an welcher Stelle. So lässt sich beides mit dem
 * vergleichen, was `evaluateFrame` zeigt. Gelesen wird nach den Regeln der Formate, nicht nach denen von Tagl.
 */
import { evaluateFrame, type FrameState } from '../../engine/evaluate';
import { clipsOnPath } from '../../engine/videoUses';
import { clipReverse, clipSpeed } from '../clipTime';
import { viewOf } from '../tabs';
import type { Project, SequenceClip } from '../types';

/** [Name des Mediums, Stelle in der Quelle in Bildern der äusseren Sequenz] */
export type Shown = [string, number];

/** dazu, wie weit eine EDL davon abweichen darf */
export type Seen = [...Shown, number];
/**
 * Was Tagl zeigt, durch verschachtelte Sequenzen hindurch. Es zeigt immer ganze Bilder der inneren, und bei schnellem Lauf eines von mehreren; in
 * einer EDL läuft das Medium gleichmässig durch. Dazwischen liegt höchstens, was in einem Bild vorbeizieht. Dazu kommt das Runden auf ganze Bilder.
 */
export function shownBy(p: Project, frame: number): Seen[] {
  const flat = (s: FrameState): Seen[] => s.visual.flatMap((L): Seen[] => {
    if (L.nested) return flat(L.nested.state);
    const path = clipsOnPath(p, L.clipId)!, speeds = path.map(clipSpeed), rates = path.slice(0, -1).map((c) => viewOf(p, (c as SequenceClip).sequenceId)!.fps);
    const whole = path.every((c) => Number.isInteger(c.srcIn)) && speeds.every(Number.isInteger) && rates.every((fps) => fps === p.fps) && (speeds.slice(0, -1).every((x) => x === 1) || !path.slice(1).some(clipReverse));
    const off = rates.reduce((sum, fps, i) => sum + Math.max(p.fps / fps, speeds[i]) * speeds.slice(i + 1).reduce((x, y) => x * y, 1), 1);
    return L.assetId ? [[p.assets[L.assetId].name, L.srcSeconds * p.fps, whole ? 0 : off]] : [];
  });
  return flat(evaluateFrame(p, frame, 'picture'));
}

export interface EdlEvent {
  no: string;
  reel: string;
  kind: 'C' | 'D';
  dissolve: number;
  src: [number, number];
  rec: [number, number];
  speed: number;
  name: string;
  notes: string[];
}
const frames = (tc: string, fps: number) => {
  const [h, m, s, f] = tc.split(':').map(Number);
  return ((h * 60 + m) * 60 + s) * fps + f;
};
/** Ereignisse einer EDL; Record-Zeit ab `hour` = Bild 0 */
export function readEdl(text: string, fps: number, hour = 1): EdlEvent[] {
  const out: EdlEvent[] = [];
  let pair: EdlEvent[] = [];
  for (const line of text.split('\r\n')) {
    const e = /^(\d{3,})  (\S+)\s+(\S+)\s+([CD])\s+(?:(\d{3}) +)?(\S+) (\S+) (\S+) (\S+)$/.exec(line);
    if (e) {
      const at = (i: number) => frames(e[i], fps);
      const ev: EdlEvent = { no: e[1], reel: e[2], kind: e[4] as 'C' | 'D', dissolve: Number(e[5] ?? 0), src: [at(6), at(7)], rec: [at(8) - hour * 3600 * fps, at(9) - hour * 3600 * fps], speed: 1, name: '', notes: [] };
      pair = pair[0]?.no === ev.no ? [...pair, ev] : [ev];
      out.push(ev);
      continue;
    }
    const last = pair[pair.length - 1];
    const m2 = /^M2   (\S+) +(-?[\d.]+) +(\S+)$/.exec(line);
    if (m2) for (const x of pair) if (x.reel === m2[1] && x.src[0] === frames(m2[3], fps)) x.speed = Number(m2[2]) / fps;
    if (line.startsWith('* FROM CLIP NAME: ')) pair[0].name = line.slice(18);
    else if (line.startsWith('* TO CLIP NAME: ')) last.name = line.slice(16);
    else if (line.startsWith('* ')) last.notes.push(line.slice(2));
  }
  return out;
}
/** Je Bild, was die EDL dort zeigt; in einer Überblendung beide Seiten */
export function edlFrames(text: string, fps: number): Map<number, Shown[]> {
  const out = new Map<number, Shown[]>();
  const put = (f: number, x: Shown) => (out.get(f) ?? out.set(f, []).get(f)!).push(x);
  let prev: { e: EdlEvent; at: (k: number) => number; len: number } | null = null;
  for (const e of readEdl(text, fps)) {
    const len = e.rec[1] - e.rec[0];
    if (!len) continue; // abgehende Seite einer Überblendung
    const at = (k: number) => e.src[0] + (e.speed < 0 ? len - 1 - k : k) * Math.abs(e.speed);
    for (let k = 0; k < len; k++) put(e.rec[0] + k, [e.name, at(k)]);
    for (let k = 0; k < e.dissolve; k++) put(e.rec[0] + k, [prev!.e.name, prev!.at(prev!.len + k)]);
    prev = { e, at, len };
  }
  return out;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Welche Medien zeigen die Bildspuren eines OTIO-Dokuments? Zeiten in Sekunden, Tempo als Faktor auf die Zeit ab `start_time` */
export function otioFrames(text: string, fps: number): (frame: number) => Shown[] {
  const doc = JSON.parse(text);
  const secs = (t: any) => t.value / t.rate;
  const isStep = (x: any) => x.OTIO_SCHEMA === 'Transition.1';
  const inTrack = (t: any, sec: number): Shown[] => {
    const out: Shown[] = [];
    let pos = 0;
    t.children.forEach((c: any, i: number) => {
      if (isStep(c)) return;
      const { start_time, duration } = c.source_range, len = secs(duration), a = pos;
      pos += len;
      const [before, after] = [t.children[i - 1], t.children[i + 1]];
      const from = a - (before && isStep(before) ? secs(before.in_offset) : 0), to = pos + (after && isStep(after) ? secs(after.out_offset) : 0);
      if (c.OTIO_SCHEMA === 'Gap.1' || !c.enabled || sec < from - 1e-7 || sec >= to - 1e-7) return;
      const speed = c.effects[0]?.time_scalar ?? 1, k = Math.round((sec - a) * duration.rate * 1e6) / 1e6;
      const at = (start_time.value + (speed < 0 ? duration.value - 1 - k : k) * Math.abs(speed)) / start_time.rate;
      const beyond = sec < a - 1e-7 || sec >= pos - 1e-7; // läuft im Übergang am Rand weiter; ohne Material hält Tagl das Bild an
      if (c.OTIO_SCHEMA === 'Clip.2') {
        const m = c.media_references[c.active_media_reference_key], end = m.available_range ? secs(m.available_range.duration) - 1 / fps : 0;
        out.push([m.target_url, (beyond ? Math.max(0, Math.min(at, end)) : at) * fps]);
      } else {
        const own = c.metadata.nle.fps, total = Math.max(0, ...c.children.map((x: any) => x.children.reduce((n: number, y: any) => n + (isStep(y) ? 0 : secs(y.source_range.duration)), 0)));
        const f = Math.floor(at * own + 1e-6), held = beyond ? Math.max(0, Math.min(f, Math.round(total * own) - 1)) : f;
        for (const x of c.children) if (x.enabled) out.push(...inTrack(x, held / own));
      }
    });
    return out;
  };
  return (frame) => doc.tracks.children.filter((t: any) => t.kind === 'Video' && t.enabled).flatMap((t: any) => inTrack(t, frame / fps));
}
