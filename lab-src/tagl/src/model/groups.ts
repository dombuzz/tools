/** Spurgruppen: Anlegen, Auflösen, Bereinigen (rein). */
import { newId } from './ids';
import { normalizeBlend } from './color';
import type { Project, TrackGroup } from './types';

const clamp01 = (v: unknown, def: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : def);

export function normalizeGroup(g: Partial<TrackGroup> & { id: string }): TrackGroup {
  const out: TrackGroup = { id: g.id, name: typeof g.name === 'string' && g.name ? g.name : 'Gruppe', isolated: g.isolated !== false };
  const b = normalizeBlend(g.blend);
  if (b !== 'normal') out.blend = b;
  const o = clamp01(g.opacity, 1);
  if (o !== 1) out.opacity = o;
  return out;
}

/**
 * Räumt auf: unbekannte groupIds entfernen, nur eine zusammenhängende Spurreihe je Gruppe behalten (spätere
 * Läufe werden aus der Gruppe genommen), leere Gruppen löschen. Idempotent; läuft bei jedem commit und beim Laden.
 */
export function normalizeGroups(p: Project) {
  const groups = p.groups ?? {};
  const seenRun = new Map<string, number>(); // groupId → Index der letzten Spur des ersten Laufs
  p.tracks.forEach((t, i) => {
    if (!t.groupId) return;
    if (!groups[t.groupId]) {
      delete t.groupId;
      return;
    }
    const last = seenRun.get(t.groupId);
    if (last === undefined) seenRun.set(t.groupId, i);
    else if (last === i - 1) seenRun.set(t.groupId, i);
    else delete t.groupId; // Lücke → nicht mehr Teil der Gruppe
  });
  if (!p.groups) return;
  for (const id of Object.keys(p.groups)) {
    if (!p.tracks.some((t) => t.groupId === id)) delete p.groups[id];
    else p.groups[id] = normalizeGroup(p.groups[id]);
  }
  if (!Object.keys(p.groups).length) delete p.groups;
}

/** Fasst Spuren zu einer Gruppe zusammen; sie werden an der Position der obersten Spur nebeneinander gelegt. */
export function groupTracks(p: Project, trackIds: string[], name = 'Gruppe'): string | null {
  const members = p.tracks.filter((t) => trackIds.includes(t.id));
  if (!members.length) return null;
  const first = p.tracks.findIndex((t) => t.id === members[0].id);
  const id = newId('grp');
  const rest = p.tracks.filter((t) => !trackIds.includes(t.id));
  const at = Math.min(first, rest.length);
  p.tracks = [...rest.slice(0, at), ...members, ...rest.slice(at)];
  p.groups = { ...(p.groups ?? {}), [id]: normalizeGroup({ id, name, isolated: true }) };
  for (const t of members) t.groupId = id;
  normalizeGroups(p);
  return id;
}

export function ungroup(p: Project, groupId: string) {
  for (const t of p.tracks) if (t.groupId === groupId) delete t.groupId;
  normalizeGroups(p);
}

export function setGroup(p: Project, groupId: string, patch: Partial<Omit<TrackGroup, 'id'>>) {
  const g = p.groups?.[groupId];
  if (!g) return;
  p.groups![groupId] = normalizeGroup({ ...g, ...patch, id: groupId });
}

/** Spur einer Gruppe zuweisen (oder mit null lösen); die Spur wird neben die Gruppe gelegt. */
export function assignTrackGroup(p: Project, trackId: string, groupId: string | null) {
  const t = p.tracks.find((x) => x.id === trackId);
  if (!t) return;
  if (!groupId) {
    delete t.groupId;
  } else if (p.groups?.[groupId]) {
    const from = p.tracks.indexOf(t);
    p.tracks.splice(from, 1);
    const idxs = p.tracks.map((x, i) => (x.groupId === groupId ? i : -1)).filter((i) => i >= 0);
    const at = idxs.length ? Math.max(...idxs) + 1 : Math.min(from, p.tracks.length);
    p.tracks.splice(at, 0, t);
    t.groupId = groupId;
  }
  normalizeGroups(p);
}
