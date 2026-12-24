/**
 * Spurgruppen, auch ineinander (rein): anlegen, verschachteln, auflösen, bereinigen.
 *
 * Eine Spur kennt nur ihre innerste Gruppe (`Track.groupId`), eine Gruppe die nächste äussere (`parentGroupId`). Es gilt immer: Die Spuren
 * einer Gruppe liegen samt ihren Untergruppen nebeneinander, kein Ring, höchstens `MAX_GROUP_DEPTH` Ebenen.
 */
import { newId } from './ids';
import { normalizeBlend } from './color';
import type { Project, Track, TrackGroup } from './types';

/** So viele Gruppen dürfen ineinander liegen */
export const MAX_GROUP_DEPTH = 4;

const clamp01 = (v: unknown, def: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : def);

/** Gruppen von der äussersten bis zu `id` selbst; leer, wenn es sie nicht gibt. Endet auch bei einem Ring. */
export function groupPath(groups: Record<string, { parentGroupId?: string }> | undefined, id: string | undefined): string[] {
  const path: string[] = [];
  for (let g = id; g && groups?.[g] && !path.includes(g); g = groups[g].parentGroupId) path.unshift(g);
  return path;
}
/** Alle Gruppen in der Reihenfolge der Spuren, äussere vor ihren Untergruppen */
export const groupList = (p: Pick<Project, 'tracks' | 'groups'>): string[] => [...new Set(p.tracks.flatMap((t) => groupPath(p.groups, t.groupId)))];
/** Name samt den Gruppen darum */
export const groupLabel = (groups: Record<string, TrackGroup> | undefined, id: string): string => groupPath(groups, id).map((g) => groups![g].name).join(' › ');
/** was zwei Wege von aussen her gemeinsam haben */
function shared(a: string[], b: string[]): string[] {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return a.slice(0, n);
}
/** Ebenen, die eine Gruppe mit ihren Untergruppen braucht */
const levels = (groups: Record<string, TrackGroup>, id: string) => Math.max(...Object.keys(groups).map((g) => {
  const path = groupPath(groups, g);
  return path.includes(id) ? path.length - path.indexOf(id) : 0;
}));
const setTrackGroup = (t: Track, id: string | undefined) => {
  if (id) t.groupId = id;
  else delete t.groupId;
};

export function normalizeGroup(g: Partial<TrackGroup> & { id: string }): TrackGroup {
  const out: TrackGroup = { id: g.id, name: typeof g.name === 'string' && g.name ? g.name : 'Gruppe', isolated: g.isolated !== false };
  const b = normalizeBlend(g.blend);
  if (b !== 'normal') out.blend = b;
  const o = clamp01(g.opacity, 1);
  if (o !== 1) out.opacity = o;
  if (typeof g.parentGroupId === 'string' && g.parentGroupId) out.parentGroupId = g.parentGroupId;
  return out;
}

/** Verweise ins Leere lösen, von einem Ring die Stelle, an der er sich schliesst */
function cutLinks(groups: Record<string, TrackGroup>) {
  for (const g of Object.values(groups)) {
    const seen = new Set<string>();
    for (let x = g; x.parentGroupId; x = groups[x.parentGroupId]) {
      seen.add(x.id);
      if (!groups[x.parentGroupId] || seen.has(x.parentGroupId)) {
        delete x.parentGroupId;
        break;
      }
    }
  }
}

/**
 * Räumt auf: unbekannte Verweise und Ringe lösen, zu tief liegende Spuren in die tiefste erlaubte Gruppe nehmen, je Gruppe nur eine
 * zusammenhängende Spurreihe behalten (spätere Läufe fallen in die Gruppe darum zurück), leere Gruppen löschen. Idempotent; läuft bei
 * jedem commit und beim Laden.
 */
export function normalizeGroups(p: Project) {
  const { groups } = p;
  if (groups) cutLinks(groups);
  const ended = new Set<string>();
  let open: string[] = [];
  for (const t of p.tracks) {
    if (!t.groupId && !open.length) continue;
    let path = groupPath(groups, t.groupId).slice(0, MAX_GROUP_DEPTH);
    const gap = path.findIndex((g) => ended.has(g));
    if (gap >= 0) path = path.slice(0, gap);
    for (const g of open) if (!path.includes(g)) ended.add(g);
    open = path;
    if (path.at(-1) !== t.groupId) setTrackGroup(t, path.at(-1));
  }
  if (!groups) return;
  const used = new Set(p.tracks.flatMap((t) => groupPath(groups, t.groupId)));
  for (const [id, g] of Object.entries(groups)) {
    const clean = normalizeGroup(g);
    if (!used.has(id)) delete groups[id];
    else if (JSON.stringify(clean) !== JSON.stringify(g)) groups[id] = clean;
  }
  if (!used.size) delete p.groups;
}

/**
 * Stelle in `rest`, an der Spuren mit den Gruppen `outer` stehen dürfen, ohne eine Reihe zu unterbrechen: möglichst nahe bei `from`,
 * im Zweifel weiter oben.
 */
function slot(p: Project, rest: Track[], outer: string[], from: number): number {
  const paths = rest.map((t) => groupPath(p.groups, t.groupId));
  const home = outer.findLast((g) => paths.some((x) => x.includes(g)));
  let best = -1;
  for (let at = 0; at <= rest.length; at++) {
    const near = [paths[at - 1] ?? [], paths[at] ?? []];
    const inside = shared(near[0], near[1]);
    if (shared(inside, outer).length < inside.length || (home && !near.some((x) => x.includes(home)))) continue;
    if (best < 0 || Math.abs(at - from) < Math.abs(best - from)) best = at;
  }
  return best;
}
/** Spuren herausnehmen und an der nächsten Stelle einsetzen, an der sie in den Gruppen `outer` liegen */
function place(p: Project, ids: Set<string>, outer: string[]) {
  const moved = p.tracks.filter((t) => ids.has(t.id));
  const rest = p.tracks.filter((t) => !ids.has(t.id));
  const at = slot(p, rest, outer, p.tracks.findIndex((t) => ids.has(t.id)));
  p.tracks = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}

/**
 * Fasst Spuren zu einer neuen Gruppe zusammen; sie werden bei der obersten nebeneinander gelegt. Liegen alle schon in einer Gruppe,
 * entsteht darin eine Untergruppe. null, wenn das zu tief wäre.
 */
export function groupTracks(p: Project, trackIds: string[], name = 'Gruppe'): string | null {
  const members = p.tracks.filter((t) => trackIds.includes(t.id));
  if (!members.length) return null;
  const outer = members.map((t) => groupPath(p.groups, t.groupId)).reduce(shared);
  if (outer.length >= MAX_GROUP_DEPTH) return null;
  const id = newId('grp');
  place(p, new Set(members.map((t) => t.id)), outer);
  p.groups = { ...(p.groups ?? {}), [id]: normalizeGroup({ id, name, isolated: true, parentGroupId: outer.at(-1) }) };
  for (const t of p.tracks) if (trackIds.includes(t.id)) t.groupId = id;
  normalizeGroups(p);
  return id;
}

/** Gruppe auflösen; was darin liegt, gehört danach zur Gruppe darum */
export function ungroup(p: Project, groupId: string) {
  const outer = p.groups?.[groupId]?.parentGroupId;
  for (const t of p.tracks) if (t.groupId === groupId) setTrackGroup(t, outer);
  for (const g of Object.values(p.groups ?? {})) if (g.parentGroupId === groupId) {
    if (outer) g.parentGroupId = outer;
    else delete g.parentGroupId;
  }
  normalizeGroups(p);
}

export function setGroup(p: Project, groupId: string, patch: Partial<Omit<TrackGroup, 'id' | 'parentGroupId'>>) {
  const g = p.groups?.[groupId];
  if (!g) return;
  p.groups![groupId] = normalizeGroup({ ...g, ...patch, id: groupId, parentGroupId: g.parentGroupId });
}

/** Darf `id` in `parent` liegen (null = in keiner)? Nicht in sich selbst, nicht in einer eigenen Untergruppe, nicht zu tief. */
export function canNest(p: Pick<Project, 'groups'>, id: string, parent: string | null): boolean {
  if (!p.groups?.[id] || (parent && !p.groups[parent])) return false;
  const outer = groupPath(p.groups, parent ?? undefined);
  return !outer.includes(id) && outer.length + levels(p.groups, id) <= MAX_GROUP_DEPTH;
}
/** Gruppe samt Inhalt in eine andere legen (null = ganz nach aussen). false, wenn das nicht geht (`canNest`). */
export function nestGroup(p: Project, id: string, parent: string | null): boolean {
  if (!canNest(p, id, parent)) return false;
  place(p, new Set(p.tracks.filter((t) => groupPath(p.groups, t.groupId).includes(id)).map((t) => t.id)), groupPath(p.groups, parent ?? undefined));
  if (parent) p.groups![id].parentGroupId = parent;
  else delete p.groups![id].parentGroupId;
  normalizeGroups(p);
  return true;
}

/** Spur einer Gruppe zuweisen: Sie wird ans Ende der Gruppe gelegt. null = aus allen Gruppen lösen (sie liegt danach am näheren Rand). */
export function assignTrackGroup(p: Project, trackId: string, groupId: string | null) {
  const t = p.tracks.find((x) => x.id === trackId);
  if (!t) return;
  if (!groupId) {
    place(p, new Set([trackId]), []);
    setTrackGroup(p.tracks.find((x) => x.id === trackId)!, undefined);
  } else if (p.groups?.[groupId]) {
    const from = p.tracks.indexOf(t);
    p.tracks.splice(from, 1);
    const last = p.tracks.findLastIndex((x) => groupPath(p.groups, x.groupId).includes(groupId));
    p.tracks.splice(last < 0 ? from : last + 1, 0, t);
    t.groupId = groupId;
  }
  normalizeGroups(p);
}
/** Spur aus ihrer innersten Gruppe lösen: Sie gehört danach zur Gruppe darum und liegt am näheren Rand der verlassenen. */
export function leaveGroup(p: Project, trackId: string) {
  const outer = groupPath(p.groups, p.tracks.find((x) => x.id === trackId)?.groupId).slice(0, -1);
  place(p, new Set([trackId]), outer);
  const t = p.tracks.find((x) => x.id === trackId);
  if (t) setTrackGroup(t, outer.at(-1));
  normalizeGroups(p);
}

/**
 * Gruppe einer Spur nach ihrer neuen Lage `at` richten: Mitten in einer Gruppe gehört sie dazu. Sonst behält sie von ihren bisherigen,
 * was an einen Nachbarn grenzt, und solche, in denen sie die einzige Spur ist (die ziehen mit).
 */
export function settleTrack(p: Project, at: number) {
  const path = (t?: Track) => groupPath(p.groups, t?.groupId);
  const t = p.tracks[at];
  const own = path(t);
  const [above, below] = [path(p.tracks[at - 1]), path(p.tracks[at + 1])];
  const inside = shared(above, below);
  const kept = [shared(own, above), shared(own, below)].reduce((a, b) => (b.length > a.length ? b : a));
  if (kept.length < inside.length) return setTrackGroup(t, inside.at(-1));
  const alone = own[kept.length];
  if (alone && p.tracks.some((x) => x.id !== t.id && path(x).includes(alone))) setTrackGroup(t, kept.at(-1));
}
