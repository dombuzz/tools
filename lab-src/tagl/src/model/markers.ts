/** Marken und Sequenz-In/Out (rein). */
import { newId } from './ids';
import type { Marker, MarkerColor, Project } from './types';

export const MARKER_COLORS: { id: MarkerColor; label: string; hex: string }[] = [
  { id: 'green', label: 'Grün', hex: '#4fae5a' },
  { id: 'red', label: 'Rot', hex: '#d9534f' },
  { id: 'purple', label: 'Violett', hex: '#9a6bd6' },
  { id: 'orange', label: 'Orange', hex: '#e08a3c' },
  { id: 'yellow', label: 'Gelb', hex: '#d8c23a' },
  { id: 'white', label: 'Weiss', hex: '#e8e8ee' },
  { id: 'blue', label: 'Blau', hex: '#4f8cff' },
  { id: 'cyan', label: 'Türkis', hex: '#35b8c9' },
];
export const markerHex = (m: Pick<Marker, 'color'>) => MARKER_COLORS.find((c) => c.id === m.color)?.hex ?? MARKER_COLORS[0].hex;

const sort = (p: Project) => p.markers?.sort((a, b) => a.frame - b.frame);

/** Marke setzen; liegt dort schon eine, wird deren Kennung zurückgegeben (keine doppelten Marken auf einem Frame). */
export function addMarker(p: Project, frame: number, name = ''): { id: string; created: boolean } {
  const f = Math.max(0, Math.round(frame));
  const old = p.markers?.find((m) => m.frame === f);
  if (old) return { id: old.id, created: false };
  const m: Marker = { id: newId('mk'), frame: f, name };
  p.markers = [...(p.markers ?? []), m];
  sort(p);
  return { id: m.id, created: true };
}
/** Marke aus einer Übergabe; `src` = Medium und ihre Kennung darin. Liegt dort schon eine andere, bleiben beide */
export function linkMarker(p: Project, frame: number, name: string, src: Marker['src']) {
  p.markers = [...(p.markers ?? []), { id: newId('mk'), frame, name, src }];
  sort(p);
}
export function updateMarker(p: Project, id: string, patch: Partial<Omit<Marker, 'id'>>) {
  const m = p.markers?.find((x) => x.id === id);
  if (!m) return;
  Object.assign(m, patch);
  m.frame = Math.max(0, Math.round(m.frame));
  if (!m.note) delete m.note;
  if (!m.color || m.color === 'green') delete m.color;
  sort(p);
}
export function removeMarker(p: Project, id: string) {
  if (!p.markers) return;
  p.markers = p.markers.filter((m) => m.id !== id);
  if (!p.markers.length) delete p.markers;
}
export const markerAfter = (p: Project, frame: number) => p.markers?.find((m) => m.frame > frame);
export const markerBefore = (p: Project, frame: number) => [...(p.markers ?? [])].reverse().find((m) => m.frame < frame);

/** Marken ab `from` mitrücken (Ripple); beim Schliessen einer Lücke fallen Marken darin auf deren Anfang. */
export function shiftMarkers(p: Project, from: number, delta: number) {
  if (!p.markers?.length || !delta) return;
  for (const m of p.markers) {
    if (m.frame >= from) m.frame = Math.max(0, m.frame + delta);
    else if (delta < 0 && m.frame > from + delta) m.frame = Math.max(0, from + delta);
  }
  sort(p);
}

/* ---- In/Out der Sequenz (Out exklusiv) ---- */

export function setIn(p: Project, frame: number) {
  const f = Math.max(0, Math.round(frame));
  p.inPoint = f;
  if (p.outPoint !== undefined && p.outPoint <= f) delete p.outPoint;
}
/** Der Frame unter dem Playhead gehört dazu (wie in Premiere): Out = Frame + 1. */
export function setOut(p: Project, frame: number) {
  const f = Math.max(0, Math.round(frame)) + 1;
  p.outPoint = f;
  if (p.inPoint !== undefined && p.inPoint >= f) delete p.inPoint;
}
export function setRange(p: Project, a: number, b: number) {
  if (b <= a) return;
  p.inPoint = Math.max(0, Math.round(a));
  p.outPoint = Math.round(b);
}
export function clearInOut(p: Project, which: 'in' | 'out' | 'both' = 'both') {
  if (which !== 'out') delete p.inPoint;
  if (which !== 'in') delete p.outPoint;
}
/** Wirksamer Bereich; fehlt ein Punkt, gelten Anfang bzw. Ende der Sequenz. null = nichts gesetzt oder leer. */
export function rangeOf(p: Project, duration: number): { a: number; b: number } | null {
  if (p.inPoint === undefined && p.outPoint === undefined) return null;
  const a = p.inPoint ?? 0;
  const b = p.outPoint ?? duration;
  return b > a ? { a, b } : null;
}

/** Aus Projektdateien: nur gültige Marken/Punkte übernehmen. */
export function normalizeMarks(p: Project) {
  const ok = (Array.isArray(p.markers) ? p.markers : []).filter((m) => m && typeof m.id === 'string' && Number.isFinite(m.frame) && m.frame >= 0);
  if (ok.length) {
    p.markers = ok.map((m) => ({
      id: m.id, frame: Math.round(m.frame), name: typeof m.name === 'string' ? m.name : '',
      ...(typeof m.note === 'string' && m.note ? { note: m.note } : {}),
      ...(MARKER_COLORS.some((c) => c.id === m.color) && m.color !== 'green' ? { color: m.color } : {}),
      ...(Array.isArray(m.src) && typeof m.src[1] === 'string' && p.assets[m.src[0]] ? { src: [m.src[0], m.src[1]] as Marker['src'] } : {}),
    }));
    sort(p);
  } else delete p.markers;
  for (const k of ['inPoint', 'outPoint'] as const) {
    const v = p[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) delete p[k];
    else p[k] = Math.round(v);
  }
  if (p.inPoint !== undefined && p.outPoint !== undefined && p.outPoint <= p.inPoint) delete p.outPoint;
}
