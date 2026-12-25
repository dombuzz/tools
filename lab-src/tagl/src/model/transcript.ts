/**
 * Text zum Ton (rein, ohne DOM): Wörter mit Zeiten in Sekunden der Quelle, wie sie Tun mitliefert. Er gehört zum Medium,
 * nicht zum Clip: Untertitel entstehen daraus für genau den Ausschnitt, der auf der Timeline liegt (auch nach Trimmen und Tempo).
 */
import type { CaptionCue } from './captions';
import { clipReverse, clipSpeed, sourceSpan } from './clipTime';
import { newId } from './ids';
import * as ops from './ops';
import type { CaptionClip, MediaClip, Project } from './types';

/** a/b Beginn und Ende (s), t Text, s Sprecher (Index in `who`), p Sicherheit der Erkennung 0…1 (fehlt = geprüft) */
export interface Word { a: number; b: number; t: string; s?: number; p?: number }
export interface Transcript { lang: string; words: Word[]; who?: string[] }

/** Regeln für Untertitel: Zeichen je Zeile, Zeilen, kürzeste/längste Standzeit und Pause (s), die immer trennt */
export interface CueRules { chars: number; lines: number; min: number; max: number; gap: number }
export const CUE_RULES: CueRules = { chars: 37, lines: 2, min: 1, max: 6, gap: 0.7 };

const ENDS = /[.!?…]["»)]*$/;
/** Zeilenumbruch möglichst ausgewogen, lieber nach einem Satzzeichen; passt alles in eine Zeile, bleibt es eine. */
export function breakLines(ws: string[], r: CueRules = CUE_RULES): string {
  const all = ws.join(' ');
  if (all.length <= r.chars || r.lines < 2) return all;
  let best = 0, cost = Infinity;
  for (let i = 1; i < ws.length; i++) {
    const a = ws.slice(0, i).join(' ').length, b = all.length - a - 1;
    const c = Math.abs(a - b) + Math.max(0, a - r.chars) * 20 + Math.max(0, b - r.chars) * 20 - (/[,;:.!?…]$/.test(ws[i - 1]) ? 8 : 0);
    if (c < cost) { cost = c; best = i; }
  }
  return ws.slice(0, best).join(' ') + '\n' + ws.slice(best).join(' ');
}
const fits = (ws: string[], r: CueRules) => breakLines(ws, r).split('\n').every((l) => l.length <= r.chars);

/** Wörter zu Untertiteln gruppieren: Sprecherwechsel und Pausen trennen immer, Satzenden, sobald genug Text da ist. Zeiten in Sekunden. */
export function groupWords(words: readonly Word[], r: CueRules = CUE_RULES): { a: number; b: number; ws: Word[] }[] {
  const out: { a: number; b: number; ws: Word[] }[] = [];
  let cur: Word[] = [];
  const flush = () => { if (cur.length) out.push({ a: cur[0].a, b: cur[cur.length - 1].b, ws: cur }); cur = []; };
  for (const w of words) {
    const l = cur[cur.length - 1];
    if (l && (l.s !== w.s || w.a - l.b > r.gap || w.b - cur[0].a > r.max || !fits([...cur, w].map((x) => x.t), r)
      || (ENDS.test(l.t) && cur.map((x) => x.t).join(' ').length > r.chars * 0.6))) flush();
    cur.push(w);
  }
  flush();
  // Standzeit: bis zu `min` Sekunden, höchstens bis zum nächsten Untertitel
  out.forEach((c, i) => { const next = out[i + 1]?.a ?? Infinity; c.b = Math.min(Math.max(c.b + 0.15, c.a + r.min), next); });
  return out;
}

/** Untertitel aus Wörtern eines Textes; `words` = welche (erstes, Anzahl) */
export interface TextCue extends CaptionCue { words: [first: number, count: number] }
const cueText = (ws: readonly Word[], tr: Transcript, r: CueRules = CUE_RULES) => {
  const who = ws[0].s !== undefined ? tr.who?.[ws[0].s] : undefined;
  return { text: breakLines(ws.map((w) => w.t), r), ...(who ? { speaker: who } : {}) };
};
/** Steht in diesem Untertitel noch genau das, was aus dem Text kam? */
export function isUntouched({ text, speaker, words }: CaptionClip['caption'], tr: Transcript): boolean {
  const ws = words ? tr.words.slice(words[0], words[0] + words[1]) : [];
  if (!ws.length) return false;
  const was = cueText(ws, tr);
  return was.text === text && was.speaker === speaker;
}

/**
 * Untertitel für den Ausschnitt eines Clips, in Frames der Timeline. Ein Wort gehört dazu, wenn seine Mitte darin liegt; ausgelassene
 * (`skip`, Nummern) trennen ihre Nachbarn. Rückwärts laufende Clips bekommen keine.
 */
export function captionsForClip(c: { start: number; duration: number; srcIn: number; speed?: number; reverse?: boolean }, tr: Transcript, fps: number, r: CueRules = CUE_RULES, skip?: ReadonlySet<number>): TextCue[] {
  if (clipReverse(c)) return [];
  const sp = clipSpeed(c), from = c.srcIn / fps, to = (c.srcIn + sourceSpan(c)) / fps, end = c.start + c.duration;
  const at = (t: number) => c.start + Math.round(((t - from) * fps) / sp);
  const runs: { first: number; ws: Word[] }[] = [];
  let next = -1;
  tr.words.forEach((w, i) => {
    const m = (w.a + w.b) / 2;
    if (m < from || m >= to || skip?.has(i)) return;
    if (i === next) runs[runs.length - 1].ws.push(w);
    else runs.push({ first: i, ws: [w] });
    next = i + 1;
  });
  const cues = runs.flatMap(({ first, ws }) => {
    let n = first;
    return groupWords(ws, r).map((q) => {
      const words: TextCue['words'] = [n, q.ws.length];
      n += q.ws.length;
      return { ...q, words };
    });
  });
  return cues.map((q, i) => {
    const s = Math.max(c.start, at(q.a));
    return { id: `tr_${i}`, startFrame: s, endFrame: Math.max(s + 1, Math.min(end, at(Math.min(q.b, cues[i + 1]?.a ?? Infinity)))), ...cueText(q.ws, tr, r), words: q.words };
  }).filter((q) => q.startFrame < end);
}

/** Erste offene Spur dieser Art, auf der im Bereich Platz ist (am liebsten eine Dialogspur), sonst eine neue. */
export function freeTrack(d: Project, kind: 'audio' | 'caption', start: number, duration: number): string {
  const ok = (t: Project['tracks'][number]) => t.kind === kind && !t.locked && ops.isFree(d, t.id, start, duration);
  const t = d.tracks.find((x) => ok(x) && x.role === 'dialogue') ?? d.tracks.find((x) => ok(x) && (kind === 'caption' || !x.role));
  if (t) return t.id;
  const id = ops.addTrack(d, kind);
  if (kind === 'audio') d.tracks.find((x) => x.id === id)!.role = 'dialogue';
  return id;
}

/**
 * Untertitel für den sichtbaren Ausschnitt eines O-Tons setzen und mit ihm gruppieren. Ersetzt, was aus demselben Text schon
 * da ist: in diesem Bereich und, was nach dem Trimmen ohne Ton übrig blieb. Eigene Untertitel und die anderer Stücke desselben
 * O-Tons bleiben. Gibt die Kennungen der neuen zurück.
 */
export function putCaptions(d: Project, clip: MediaClip): string[] {
  const text = d.assets[clip.assetId]?.transcript;
  if (!text) return [];
  const meets = (a: { start: number; duration: number }, b: { start: number; duration: number }) => a.start < b.start + b.duration && a.start + a.duration > b.start;
  const locked = new Set(d.tracks.filter((t) => t.locked).map((t) => t.id));
  const others = Object.values(d.clips).filter((c) => c.id !== clip.id && c.kind === 'audio' && c.assetId === clip.assetId);
  for (const c of Object.values(d.clips)) {
    if (c.kind !== 'caption' || c.caption.src !== clip.assetId || locked.has(c.trackId)) continue;
    if (meets(c, clip) || (c.group && c.group === clip.group && !others.some((o) => meets(c, o)))) delete d.clips[c.id];
  }
  const cues = captionsForClip(clip, text, d.fps);
  if (!cues.length) return [];
  return layCues(d, cues, freeTrack(d, 'caption', clip.start, clip.duration), clip.assetId, (clip.group ??= newId('group')));
}

/** Untertitel aus dem Text eines Mediums (`src`) auf eine Spur legen, die dort frei ist */
export function layCues(d: Project, cues: readonly TextCue[], trackId: string, src: string, group?: string): string[] {
  return cues.map((q) => {
    const c = ops.createCaptionClip(trackId, d.fps, q.text, q.endFrame - q.startFrame);
    c.start = q.startFrame;
    if (group) c.group = group;
    c.caption.src = src;
    c.caption.words = q.words;
    if (q.speaker) c.caption.speaker = q.speaker;
    d.clips[c.id] = c;
    return c.id;
  });
}

/** Nur Gültiges übernehmen (Projektdateien und Übergaben kommen von aussen). */
export function cleanTranscript(v: unknown): Transcript | undefined {
  const o = v as Partial<Transcript> | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.words)) return undefined;
  const n = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  const words = o.words.filter((w) => w && n(w.a) && n(w.b) && w.b > w.a && typeof w.t === 'string' && w.t.trim())
    .map((w) => ({ a: w.a, b: w.b, t: w.t.trim(), ...(Number.isInteger(w.s) && (w.s as number) >= 0 ? { s: w.s } : {}), ...(n(w.p) ? { p: w.p } : {}) }))
    .sort((x, y) => x.a - y.a);
  if (!words.length) return undefined;
  const who = Array.isArray(o.who) ? o.who.map((x) => (typeof x === 'string' ? x.slice(0, 80) : '')) : undefined;
  return { lang: typeof o.lang === 'string' ? o.lang.slice(0, 12) : '', words, ...(who?.length ? { who } : {}) };
}
