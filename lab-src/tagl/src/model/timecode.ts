/** Timecode-Mathematik. Es werden nur ganzzahlige fps unterstützt (kein Drop-Frame). */

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export const secondsToFrames = (s: number, fps: number) => Math.round(s * fps);
export const framesToSeconds = (f: number, fps: number) => f / fps;

export function framesToTimecode(frames: number, fps: number): string {
  const sign = frames < 0 ? '-' : '';
  const f = Math.abs(Math.round(frames));
  const nf = Math.round(fps);
  const ff = f % nf;
  let s = Math.floor(f / nf);
  const ss = s % 60;
  s = Math.floor(s / 60);
  const mm = s % 60;
  const hh = Math.floor(s / 60);
  return `${sign}${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

/**
 * Akzeptiert "HH:MM:SS:FF", "MM:SS:FF", "SS:FF" (Trenner : ; .) oder eine blanke Zahl (= Frames).
 * Gibt null zurück, wenn nicht lesbar.
 */
export function parseTimecode(input: string, fps: number): number | null {
  const str = input.trim();
  if (!str) return null;
  if (/^\d+$/.test(str)) return parseInt(str, 10);
  const parts = str.split(/[:;.]/).map((p) => p.trim());
  if (parts.length > 4 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const nums = parts.map((p) => parseInt(p, 10)).reverse(); // ff, ss, mm, hh
  const nf = Math.round(fps);
  const [ff = 0, ss = 0, mm = 0, hh = 0] = nums;
  return ((hh * 60 + mm) * 60 + ss) * nf + ff;
}

/**
 * Eingabe wie in Premiere: ohne Trenner zählen die Ziffern von rechts als FF, SS, MM, HH (1205 = 12 s 5 Frames; bis zwei
 * Ziffern = Frames, dürfen grösser als die Bildrate sein). «+12» / «-100» gilt ab `from`. null = nicht lesbar.
 */
export function parseTimecodeInput(input: string, fps: number, from = 0): number | null {
  const str = input.trim().replace(/^−/, '-');
  const rel = /^[+-]/.test(str);
  const body = rel ? str.slice(1).trim() : str;
  let f: number | null;
  if (/^\d{3,8}$/.test(body)) f = parseTimecode(body.padStart(8, '0').match(/../g)!.join(':'), fps);
  else f = parseTimecode(body, fps);
  if (f === null) return null;
  return rel ? Math.max(0, from + (str[0] === '-' ? -f : f)) : f;
}
