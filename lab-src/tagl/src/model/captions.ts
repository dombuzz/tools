/**
 * Untertitel: Cues, Stil (Spur und einzelner Cue), SRT/WebVTT-Parser und -Exporter (rein, ohne DOM).
 * Zeiten im Projekt sind ganzzahlige Frames; in den Dateien Millisekunden.
 *
 * Konventionen: `endFrame` ist EXKLUSIV (wie Clip-Ende). SRT/VTT-Endzeit in ms wird auf Frames gerundet.
 * Beim Import werden Cues mindestens 1 Frame lang und überlappungsfrei gemacht (Ende wird auf den Beginn
 * des nächsten Cues gekürzt) – eine Spur kann keine Überlappung halten.
 */
import type { TextContent } from './types';

export interface CaptionCue {
  id: string;
  startFrame: number;
  endFrame: number;
  text: string;
  speaker?: string;
}

export type CaptionPosition = 'bottom' | 'middle' | 'top';
export type CaptionAlign = 'left' | 'center' | 'right';

export interface CaptionStyle {
  fontFamily: string;
  fontSize: number;
  bold: boolean;
  color: string;
  position: CaptionPosition;
  /** Bildseite, an der der Block steht und seine Zeilen ausrichtet (wie `align` in WebVTT ohne `position`) */
  align: CaptionAlign;
  /** Hex-Farbe der Box oder null */
  background: string | null;
  bgOpacity: number;
  /** Abstand zum Bildrand in % der Bildhöhe */
  margin: number;
  /** Sprecher als erste Zeile anzeigen */
  showSpeaker: boolean;
}

/** Abweichungen eines einzelnen Untertitels vom Spurstil: nur gesetzte Felder zählen, alles andere kommt von der Spur. */
export type CaptionOverride = Partial<CaptionStyle>;

export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  fontFamily: 'Inter, system-ui, sans-serif',
  fontSize: 48,
  bold: true,
  color: '#ffffff',
  position: 'bottom',
  align: 'center',
  background: '#000000',
  bgOpacity: 0.6,
  margin: 6,
  showSpeaker: false,
};

type Check<T> = (v: unknown) => T | undefined;
const num = (lo: number, hi: number): Check<number> => (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined);
const flag: Check<boolean> = (v) => (typeof v === 'boolean' ? v : undefined);
const hex: Check<string> = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined);
const oneOf = <T extends string>(...list: T[]): Check<T> => (v) => (list.includes(v as T) ? (v as T) : undefined);

/** Gültiger Wert je Feld (Zahlen geklemmt), sonst undefined – gemeinsame Regeln für Spurstil und Abweichungen */
const FIELDS: { [K in keyof CaptionStyle]: Check<CaptionStyle[K]> } = {
  fontFamily: (v) => (typeof v === 'string' && v ? v : undefined),
  fontSize: num(8, 300),
  bold: flag,
  color: hex,
  position: oneOf<CaptionPosition>('bottom', 'middle', 'top'),
  align: oneOf<CaptionAlign>('left', 'center', 'right'),
  background: (v) => (v === null ? null : hex(v)),
  bgOpacity: num(0, 1),
  margin: num(0, 40),
  showSpeaker: flag,
};

/** Nur gültige Felder übernehmen; bleibt keines übrig, gibt es keine Abweichung (undefined). */
export function cleanCaptionOverride(raw: unknown): CaptionOverride | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(FIELDS) as (keyof CaptionStyle)[]) {
    const v = FIELDS[k]((raw as Record<string, unknown>)[k]);
    if (v !== undefined) out[k] = v;
  }
  return Object.keys(out).length ? (out as CaptionOverride) : undefined;
}

/** Vollständiger Spurstil; fehlende oder ungültige Felder bekommen den Standard. */
export const normalizeCaptionStyle = (s: Partial<CaptionStyle> | undefined | null): CaptionStyle => ({ ...DEFAULT_CAPTION_STYLE, ...cleanCaptionOverride(s) });

/** Geltender Stil eines Untertitels: Spurstil, überschrieben mit seinen eigenen Werten. */
export const mergeCaptionStyle = (track: Partial<CaptionStyle> | undefined | null, own: CaptionOverride | undefined | null): CaptionStyle => ({
  ...normalizeCaptionStyle(track),
  ...cleanCaptionOverride(own),
});

export type CaptionPatch = { [K in keyof CaptionStyle]?: CaptionStyle[K] | undefined };
/**
 * Eigene Werte ändern. `undefined` gibt ein Feld an die Spur zurück; ein Wert, der dem Spurstil entspricht, ist keine
 * Abweichung und wird ebenfalls nicht gespeichert.
 */
export function patchCaptionOverride(own: CaptionOverride | undefined, patch: CaptionPatch, track?: Partial<CaptionStyle> | null): CaptionOverride | undefined {
  const base = normalizeCaptionStyle(track);
  const next: Record<string, unknown> = { ...own };
  for (const [k, v] of Object.entries(patch)) next[k] = v === base[k as keyof CaptionStyle] ? undefined : v;
  return cleanCaptionOverride(next);
}

const NAMES: Record<keyof CaptionStyle, string> = {
  position: 'Position', align: 'Ausrichtung', fontSize: 'Grösse', margin: 'Abstand', color: 'Farbe', background: 'Box', bgOpacity: 'Deckkraft', showSpeaker: 'Sprecher', fontFamily: 'Schrift', bold: 'Fett',
};
/** «Eigener Stil: Position, Farbe» für Hinweise in Liste und Timeline */
export const captionOverrideLabel = (own: CaptionOverride): string =>
  `Eigener Stil: ${(Object.keys(NAMES) as (keyof CaptionStyle)[]).filter((k) => own[k] !== undefined).map((k) => NAMES[k]).join(', ')}`;

/* ---------------------------------------------------------------- Zeit */

export const msToFrames = (ms: number, fps: number) => Math.round((ms * fps) / 1000);
export const framesToMs = (f: number, fps: number) => Math.round((f * 1000) / fps);

const pad = (n: number, w: number) => String(n).padStart(w, '0');
function fmtTime(ms: number, sep: ',' | '.'): string {
  const t = Math.max(0, Math.round(ms));
  const h = Math.floor(t / 3_600_000);
  const m = Math.floor((t % 3_600_000) / 60_000);
  const s = Math.floor((t % 60_000) / 1000);
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}${sep}${pad(t % 1000, 3)}`;
}

const TIME = String.raw`(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})`;
const TIMING = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}(?:\s+.*)?$`);

function toMs(h: string | undefined, m: string, s: string, frac: string): number {
  return (Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s)) * 1000 + Number(frac.padEnd(3, '0').slice(0, 3));
}

let seq = 0;
const cueId = () => `cue_${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Entfernt Formatierungs-Tags (<i>, <b>, <c.x>, <00:01.000>, {\an8}) und dekodiert die wichtigsten Entities. */
function cleanText(t: string): string {
  return t
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"')
    .trim();
}

interface RawCue { startMs: number; endMs: number; text: string; speaker?: string }

function finish(raw: RawCue[], fps: number): CaptionCue[] {
  const cues: CaptionCue[] = [];
  for (const r of raw) {
    if (!r.text) continue;
    const start = Math.max(0, msToFrames(r.startMs, fps));
    let end = Math.max(start + 1, msToFrames(r.endMs, fps));
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    cues.push({ id: cueId(), startFrame: start, endFrame: end, text: r.text, ...(r.speaker ? { speaker: r.speaker } : {}) });
  }
  cues.sort((a, b) => a.startFrame - b.startFrame || a.endFrame - b.endFrame);
  for (let i = 0; i < cues.length - 1; i++) {
    const n = cues[i + 1];
    if (cues[i].endFrame > n.startFrame) cues[i].endFrame = Math.max(cues[i].startFrame + 1, n.startFrame);
    // gleicher Beginn: nach hinten schieben, damit nichts verschwindet
    if (n.startFrame < cues[i].endFrame) {
      const len = n.endFrame - n.startFrame;
      n.startFrame = cues[i].endFrame;
      n.endFrame = n.startFrame + Math.max(1, len);
    }
  }
  return cues;
}

const blocks = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);

/** SRT lesen. Ungültige Blöcke werden übersprungen. */
export function parseSrt(text: string, fps: number): CaptionCue[] {
  const raw: RawCue[] = [];
  for (const b of blocks(text)) {
    const lines = b.split('\n').filter((l, i, a) => !(i === a.length - 1 && l === ''));
    const ti = lines.findIndex((l) => TIMING.test(l));
    if (ti < 0 || ti > 1) continue;
    const m = TIMING.exec(lines[ti])!;
    raw.push({ startMs: toMs(m[1], m[2], m[3], m[4]), endMs: toMs(m[5], m[6], m[7], m[8]), text: cleanText(lines.slice(ti + 1).join('\n')) });
  }
  return finish(raw, fps);
}

/** WebVTT lesen (NOTE/STYLE/REGION-Blöcke, Cue-IDs, Cue-Einstellungen, `<v Sprecher>`). */
export function parseVtt(text: string, fps: number): CaptionCue[] {
  const raw: RawCue[] = [];
  for (const b of blocks(text)) {
    const lines = b.split('\n');
    if (/^\s*(WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const ti = lines.findIndex((l) => TIMING.test(l));
    if (ti < 0 || ti > 1) continue;
    const m = TIMING.exec(lines[ti])!;
    const body = lines.slice(ti + 1).join('\n');
    const v = /<v(?:\.[^\s>]+)?\s+([^>]+)>/.exec(body);
    raw.push({ startMs: toMs(m[1], m[2], m[3], m[4]), endMs: toMs(m[5], m[6], m[7], m[8]), text: cleanText(body), speaker: v ? v[1].trim() : undefined });
  }
  return finish(raw, fps);
}

/** Erkennt das Format am Inhalt/Dateinamen und liest es. */
export function parseCaptions(text: string, fps: number, fileName = ''): CaptionCue[] {
  const isVtt = /\.vtt$/i.test(fileName) || /^\uFEFF?\s*WEBVTT/.test(text);
  return isVtt ? parseVtt(text, fps) : parseSrt(text, fps);
}

const sorted = (cues: CaptionCue[]) => [...cues].sort((a, b) => a.startFrame - b.startFrame);

export function exportSrt(cues: CaptionCue[], fps: number): string {
  return (
    sorted(cues)
      .map((c, i) => `${i + 1}\n${fmtTime(framesToMs(c.startFrame, fps), ',')} --> ${fmtTime(framesToMs(c.endFrame, fps), ',')}\n${c.text}\n`)
      .join('\n')
  );
}

export function exportVtt(cues: CaptionCue[], fps: number): string {
  const body = sorted(cues)
    .map((c) => {
      const t = c.speaker ? `<v ${c.speaker}>${c.text}` : c.text;
      return `${fmtTime(framesToMs(c.startFrame, fps), '.')} --> ${fmtTime(framesToMs(c.endFrame, fps), '.')}\n${t}\n`;
    })
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

/* ---------------------------------------------------------------- Darstellung */

/** Zeilenumbruch nach Näherung der Zeichenbreite (0.55·Schriftgrösse), maximal `maxWidth` Pixel. */
export function wrapCaption(text: string, fontSize: number, maxWidth: number): string {
  const maxChars = Math.max(8, Math.floor(maxWidth / (fontSize * 0.55)));
  return text
    .split('\n')
    .map((line) => {
      const out: string[] = [];
      let cur = '';
      for (const w of line.split(/\s+/).filter(Boolean)) {
        if (cur && (cur + ' ' + w).length > maxChars) {
          out.push(cur);
          cur = w;
        } else cur = cur ? cur + ' ' + w : w;
      }
      out.push(cur);
      return out.join('\n');
    })
    .join('\n');
}

/** Grösste Textbreite als Anteil der Bildbreite; links und rechts bleibt je die Hälfte des Rests frei. */
const CAPTION_WIDTH = 0.9;

/**
 * Text-Ebene und Lage (Pixel gegenüber der Bildmitte) für einen Cue. Bei `align` links/rechts gilt `x` für diese Kante des
 * Blocks (`anchor`), weil seine Breite erst beim Zeichnen feststeht – sonst für die Mitte.
 */
export function captionLayer(style: CaptionStyle, cue: { text: string; speaker?: string }, W: number, H: number): { text: TextContent; x: number; y: number; anchor?: 'left' | 'right' } {
  const body = wrapCaption(cue.text, style.fontSize, W * CAPTION_WIDTH);
  const text = style.showSpeaker && cue.speaker ? `${cue.speaker}:\n${body}` : body;
  const padding = style.background ? Math.round(style.fontSize * 0.3) : 0;
  const lines = text.split('\n').length;
  const blockH = lines * style.fontSize * 1.25 + padding * 2;
  const m = (style.margin / 100) * H;
  const y = style.position === 'bottom' ? H / 2 - m - blockH / 2 : style.position === 'top' ? -H / 2 + m + blockH / 2 : 0;
  const side = (W * CAPTION_WIDTH) / 2;
  return {
    x: style.align === 'left' ? -side : style.align === 'right' ? side : 0,
    y,
    ...(style.align === 'center' ? {} : { anchor: style.align }),
    text: {
      text,
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      color: style.color,
      bold: style.bold,
      align: style.align,
      background: style.background,
      bgOpacity: style.bgOpacity,
      padding,
    },
  };
}

/** Richtwerte für die Untertitel-Prüfung (gängige Praxis: 2 Zeilen, ca. 42 Zeichen, ca. 17 Zeichen/s, mind. 1 s). */
export const CAPTION_LIMITS = { maxLines: 2, maxLineChars: 42, maxCps: 17, minSeconds: 1 } as const;

export interface CaptionIssue {
  kind: 'cps' | 'lines' | 'lineLength' | 'short';
  text: string;
}

/** Prüft einen Untertitel gegen die Richtwerte; reine Funktion (Frames + fps). Leerer Text liefert keine Meldungen. */
export function captionIssues(text: string, durationFrames: number, fps: number, limits = CAPTION_LIMITS): CaptionIssue[] {
  const out: CaptionIssue[] = [];
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return out;
  const secs = durationFrames / fps;
  const chars = lines.join(' ').length;
  const cps = chars / Math.max(secs, 1e-6);
  if (cps > limits.maxCps) out.push({ kind: 'cps', text: `Zu schnell: ${cps.toFixed(1)} Zeichen/s (Richtwert ${limits.maxCps})` });
  if (lines.length > limits.maxLines) out.push({ kind: 'lines', text: `${lines.length} Zeilen (Richtwert höchstens ${limits.maxLines})` });
  const longest = Math.max(...lines.map((l) => [...l].length));
  if (longest > limits.maxLineChars) out.push({ kind: 'lineLength', text: `Zeile mit ${longest} Zeichen (Richtwert höchstens ${limits.maxLineChars})` });
  if (secs < limits.minSeconds) out.push({ kind: 'short', text: `Nur ${secs.toFixed(2)} s sichtbar (Richtwert mindestens ${limits.minSeconds} s)` });
  return out;
}
