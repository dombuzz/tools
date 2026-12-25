/**
 * Mehrere Sequenzen in einem Projekt (Tabs über der Timeline), rein rechnerisch und für Immer-Entwürfe.
 *
 * Der Inhalt der offenen Sequenz steht dort, wo er immer stand: direkt im Projekt. Schnitt, Auswertung, Mixer, Wiedergabe und Export
 * lesen nur ihn und können deshalb gar nichts aus einer anderen Sequenz erwischen. Die übrigen liegen in `Sequence.content`; beim
 * Wechsel tauschen die beiden ihren Platz. Medien und LUTs gelten für alle.
 *
 * Projekte ohne `sequences` (ältere Dateien) haben eine einzige; ihren Eintrag legt `ensureSequences` an, am Inhalt ändert sich nichts.
 */
import { createProject } from './defaults';
import { newId } from './ids';
import type { Clip, Project, Sequence, SequenceContent } from './types';

const CONTENT: Record<keyof SequenceContent, true> = { width: true, height: true, fps: true, colorSpace: true, tracks: true, clips: true, master: true, buses: true, ducking: true, groups: true, markers: true, inPoint: true, outPoint: true };
const KEYS = Object.keys(CONTENT) as (keyof SequenceContent)[];

/** Inhalt der offenen Sequenz herauslösen */
const contentOf = (p: SequenceContent): SequenceContent => Object.fromEntries(KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) as unknown as SequenceContent;
function setContent(p: Project, c: SequenceContent) {
  for (const k of KEYS) delete (p as Partial<Project>)[k];
  Object.assign(p, c);
}

/* ---------------------------------------------------------------- Lesen */

/** Einträge aller Sequenzen; ein Projekt ohne Liste hat eine einzige */
export const sequencesOf = (p: Pick<Project, 'sequences'>): readonly Sequence[] => (p.sequences?.length ? p.sequences : ONLY);
const ONLY: readonly Sequence[] = [{ id: '', name: 'Sequenz 1' }];
/** Kennung der offenen Sequenz ('' = Projekt ohne Liste) */
export const activeSequence = (p: Pick<Project, 'sequences' | 'activeSequenceId'>): Sequence => sequencesOf(p).find((s) => s.id === p.activeSequenceId) ?? sequencesOf(p)[0];
/** Name zur Anzeige und für Dateien: bei mehreren Sequenzen gehört der Name der offenen dazu */
export const titleOf = (p: Pick<Project, 'name' | 'sequences' | 'activeSequenceId'>): string => (sequencesOf(p).length > 1 ? `${p.name} - ${activeSequence(p).name}` : p.name);
/** Clips aller Sequenzen */
export const allClips = (p: Project): Clip[] => [p, ...sequencesOf(p).map((s) => s.content)].flatMap((c) => Object.values(c?.clips ?? {}));
/** Noch nichts gemacht: kein Medium, kein Clip, keine zweite Sequenz */
export const isBlank = (p: Project): boolean => !allClips(p).length && !Object.keys(p.assets).length && sequencesOf(p).length < 2;

/** Projekt zum Ablegen: Jede Sequenz trägt ihren Inhalt in der Liste, auch die offene. Ein Tabwechsel ändert so nur eine Kennung. */
export type Stowed = Omit<Project, keyof SequenceContent>;
export function stow(p: Project): Stowed {
  const rest: Partial<Project> = { ...p };
  for (const k of KEYS) delete rest[k];
  const now = activeSequence(p);
  return { ...(rest as Stowed), sequences: sequencesOf(p).map((s) => (s === now ? { ...s, content: contentOf(p) } : s)) };
}
/** Umkehrung von `stow` */
export function unstow(s: Stowed): Project {
  const { content, ...now } = activeSequence(s);
  return { ...s, ...content!, sequences: sequencesOf(s).map((x) => (x.id === now.id ? now : x)) };
}
/** Das Projekt, als wäre diese Sequenz offen (zum Auswerten, nicht zum Bearbeiten); null, wenn es sie nicht gibt */
export function viewOf(p: Project, id: string): Project | null {
  if (id === activeSequence(p).id) return p;
  return p.sequences?.some((s) => s.id === id && s.content) ? unstow({ ...stow(p), activeSequenceId: id }) : null;
}
/** Clips einer Sequenz, auch der offenen; undefined, wenn es sie nicht gibt */
export const clipsIn = (p: Project, id: string): Record<string, Clip> | undefined => (id === activeSequence(p).id ? p.clips : p.sequences?.find((s) => s.id === id)?.content?.clips);

/* ------------------------------------------------- Bearbeiten (Immer-Entwürfe) */

/** Liste anlegen, falls es noch keine gibt: Der jetzige Inhalt wird zur Startsequenz. */
export function ensureSequences(p: Project): Sequence[] {
  if (!p.sequences?.length) {
    const id = newId('seq');
    p.sequences = [{ id, name: 'Sequenz 1' }];
    p.activeSequenceId = id;
  }
  return p.sequences;
}

/** Sequenz öffnen; die bisher offene ruht mit ihrem Inhalt in der Liste. Unbekannte Kennung: nichts */
export function activate(p: Project, id: string): void {
  const now = activeSequence(p);
  const next = p.sequences?.find((s) => s.id === id);
  if (!next?.content || next.id === now.id) return;
  now.content = contentOf(p);
  setContent(p, next.content);
  delete next.content;
  delete next.closed;
  p.activeSequenceId = id;
}
/** Etwas in einer Sequenz tun, als wäre sie offen; danach ist wieder dieselbe offen wie vorher, und ihr Tab bleibt offen oder zu */
export function inSequence<T>(p: Project, id: string, run: () => T): T {
  const first = activeSequence(p).id;
  const { closed } = sequencesOf(p).find((s) => s.id === id) ?? {};
  activate(p, id);
  const result = run();
  if (closed) p.sequences!.find((s) => s.id === id)!.closed = true;
  activate(p, first);
  return result;
}
/** Dasselbe in jeder Sequenz, die offene zuerst */
export function inEachSequence(p: Project, run: (p: Project) => void): void {
  const first = activeSequence(p).id;
  const ids = sequencesOf(p).map((s) => s.id);
  for (const id of [first, ...ids.filter((x) => x !== first)]) inSequence(p, id, () => run(p));
}

const free = (p: Project, name: (n: number) => string): string => {
  const used = new Set(sequencesOf(p).map((s) => s.name));
  for (let n = 1; ; n++) if (!used.has(name(n))) return name(n);
};
/** Neuen Eintrag hinter die offene Sequenz setzen und öffnen */
function insert(p: Project, name: string, content: SequenceContent): string {
  const list = ensureSequences(p);
  const id = newId('seq');
  list.splice(list.findIndex((s) => s.id === p.activeSequenceId) + 1, 0, { id, name, content });
  activate(p, id);
  return id;
}
/** Leere Sequenz im Format der offenen */
export function addSequence(p: Project, name?: string): string {
  ensureSequences(p);
  const { width, height, fps, colorSpace } = p;
  return insert(p, name?.trim() || free(p, (n) => `Sequenz ${n}`), contentOf({ ...createProject({ width, height, fps }), colorSpace }));
}
/** Kopie einer Sequenz. Alles darin bekommt eigene Kennungen, damit sich Original und Kopie nirgends in die Quere kommen. */
export function duplicateSequence(p: Project, id: string): string | null {
  const src = ensureSequences(p).find((s) => s.id === id);
  if (!src) return null;
  const base = src.name.replace(/ Kopie( \d+)?$/, '');
  return insert(p, free(p, (n) => `${base} Kopie${n > 1 ? ` ${n}` : ''}`), withNewIds(src.content ?? contentOf(p)));
}
/** Umbenennen; Clips, die die Sequenz in anderen zeigen, heissen danach auch so (ausser sie tragen einen eigenen Namen) */
export function renameSequence(p: Project, id: string, name: string): void {
  const list = ensureSequences(p);
  const s = list.find((x) => x.id === id);
  if (!s || !name.trim()) return;
  for (const x of list) for (const c of Object.values(clipsIn(p, x.id) ?? {})) if (c.kind === 'sequence' && c.sequenceId === id && c.name === s.name) c.name = name.trim();
  s.name = name.trim();
}
/** Nächster offener Tab neben `id` (rechts, sonst links); null = es gibt keinen */
function neighbour(p: Project, id: string): string | null {
  const list = sequencesOf(p);
  const i = list.findIndex((s) => s.id === id);
  return (list.slice(i + 1).find((s) => !s.closed) ?? list.slice(0, i).findLast((s) => !s.closed))?.id ?? null;
}
/** Tab schliessen; die Sequenz bleibt im Projekt. Der letzte offene Tab bleibt. */
export function closeSequence(p: Project, id: string): void {
  const s = p.sequences?.find((x) => x.id === id);
  const next = neighbour(p, id);
  if (!s || !next) return;
  if (id === p.activeSequenceId) activate(p, next);
  s.closed = true;
}
/** Sequenz samt Inhalt löschen; die letzte bleibt. Clips, die sie in anderen zeigen, entfernt `deleteSequence` (ops.ts) mit */
export function removeSequence(p: Project, id: string): void {
  const list = p.sequences;
  if (!list || list.length < 2 || !list.some((s) => s.id === id)) return;
  if (id === p.activeSequenceId) activate(p, neighbour(p, id) ?? list.find((s) => s.id !== id)!.id);
  p.sequences = list.filter((s) => s.id !== id);
}

function withNewIds(content: SequenceContent): SequenceContent {
  const c: SequenceContent = JSON.parse(JSON.stringify(content));
  const ids = new Map<string, string>();
  /** gleiche alte Kennung = gleiche neue */
  const fresh = (old: string) => ids.get(old) ?? ids.set(old, newId(old.split('_')[0] || 'id')).get(old)!;
  c.tracks = c.tracks.map((t) => ({ ...t, id: fresh(t.id), ...(t.groupId ? { groupId: fresh(t.groupId) } : {}) }));
  c.clips = Object.fromEntries(Object.values(c.clips).map((x) => {
    const n = { ...x, id: fresh(x.id), trackId: fresh(x.trackId), ...(x.link ? { link: fresh(x.link) } : {}), ...(x.group ? { group: fresh(x.group) } : {}) };
    return [n.id, n];
  }));
  if (c.groups) c.groups = Object.fromEntries(Object.values(c.groups).map((g) => [fresh(g.id), { ...g, id: fresh(g.id), ...(g.parentGroupId ? { parentGroupId: fresh(g.parentGroupId) } : {}) }]));
  if (c.markers) c.markers = c.markers.map((m) => ({ ...m, id: fresh(m.id) }));
  return c;
}

/* ---------------------------------------------------------------- Laden */

/**
 * Liste einer geladenen Datei prüfen: eindeutige Kennungen, brauchbare Inhalte, genau eine offene Sequenz ohne eigenen Inhalt. Ältere
 * Projekte erhalten hier ihre Startsequenz. Die Inhalte selbst bereinigt serialize.ts.
 */
export function normalizeSequences(p: Project): void {
  const seen = new Set<string>();
  const list = (Array.isArray(p.sequences) ? p.sequences : []).filter((s) => {
    const ok = !!s && typeof s.id === 'string' && !!s.id && !seen.has(s.id) && (s.id === p.activeSequenceId || (Array.isArray(s.content?.tracks) && !!s.content.clips && typeof s.content.clips === 'object'));
    if (ok) seen.add(s.id);
    return ok;
  });
  p.sequences = list.map((s, i) => ({
    id: s.id,
    name: typeof s.name === 'string' && s.name.trim() ? s.name : `Sequenz ${i + 1}`,
    ...(s.closed === true && s.id !== p.activeSequenceId ? { closed: true } : {}),
    ...(s.id !== p.activeSequenceId ? { content: s.content } : {}),
  }));
  if (seen.has(p.activeSequenceId!)) return;
  if (!list.length) return void ensureSequences(p);
  // Der Inhalt im Projekt gehört zu keinem Eintrag
  const id = (p.activeSequenceId = newId('seq'));
  p.sequences.unshift({ id, name: free(p, (n) => `Sequenz ${n}`) });
}

/* ----------------------------------------------------- Clips zwischen Bildraten */

/** Clip in eine Sequenz mit anderer Bildrate übertragen: gleiche Zeiten in Sekunden, auf ganze Frames gerundet. Aneinanderliegende bleiben es. */
export function clipAtFps(clip: Clip, from: number, to: number): Clip {
  if (from === to) return clip;
  const f = (n: number) => Math.round((n * to) / from);
  const c: Clip = { ...clip, start: f(clip.start), srcIn: f(clip.srcIn), fadeIn: f(clip.fadeIn), fadeOut: f(clip.fadeOut) };
  c.duration = Math.max(1, f(clip.start + clip.duration) - c.start);
  for (const k of ['transitionIn', 'transitionOut'] as const) if (clip[k]) c[k] = { ...clip[k], duration: Math.max(1, f(clip[k].duration)) };
  if (c.kind === 'lowerThird') c.lowerThird = { ...c.lowerThird, animIn: f(c.lowerThird.animIn), animOut: f(c.lowerThird.animOut) };
  c.keyframes = Object.fromEntries(Object.entries(clip.keyframes).map(([prop, list]) => [prop, list.map((k) => ({ ...k, t: f(k.t) })).filter((k, i, a) => k.t !== a[i + 1]?.t)]));
  return c;
}
