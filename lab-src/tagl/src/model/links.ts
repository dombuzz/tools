/**
 * Verknüpfte Clips (Bild + Ton desselben Videos: gemeinsame `link`-Kennung) und gruppierte Clips (`group`).
 * Reine Funktionen, kein DOM.
 */
import { newId } from './ids';
import { addTrack, clipEnd, isFree, moveTrack } from './ops';
import type { Asset, Clip, Project } from './types';

/** Hat das Medium (vermutlich) Ton? Unbekannt (ältere Projekte) gilt als ja. */
export function assetHasAudio(a: Asset | undefined): boolean {
  return !!a && a.kind === 'video' && a.audio !== false;
}

/** Trägt der Video-Clip noch eigenen Ton (ältere Projekte)? Neue Videos liegen als Paar aus Bild- und Ton-Clip vor. */
export const hasEmbeddedAudio = (c: Clip): boolean => c.kind === 'video' && (c.gain > 0 || !!c.keyframes.gain?.length);

/** Alle Clips mit derselben Verknüpfung (ohne den Clip selbst). */
export function linkedPartners(p: Project, id: string): Clip[] {
  const c = p.clips[id];
  if (!c?.link) return [];
  return Object.values(p.clips).filter((o) => o.id !== id && o.link === c.link);
}

/**
 * Auswahl um Gruppenmitglieder und (mit `links`) verknüpfte Clips erweitern. Reihenfolge: zuerst die Auswahl.
 * Gruppen gelten immer, die Verknüpfung nur bei eingeschalteter «Verknüpfter Auswahl».
 */
export function expandSelection(p: Project, ids: readonly string[], links = true): string[] {
  const byKey = new Map<string, string[]>();
  for (const c of Object.values(p.clips)) {
    for (const k of [c.group && `g${c.group}`, links && c.link && `l${c.link}`]) if (k) (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(c.id);
  }
  const out = [...ids];
  const have = new Set(ids);
  // Die Liste wächst beim Durchlaufen: ein Gruppenmitglied kann seinerseits einen verknüpften Ton haben
  for (let i = 0; i < out.length; i++) {
    const c = p.clips[out[i]];
    if (!c) continue;
    for (const k of [c.group && `g${c.group}`, links && c.link && `l${c.link}`]) {
      for (const id of (k && byKey.get(k)) || []) if (!have.has(id)) {
        have.add(id);
        out.push(id);
      }
    }
  }
  return out;
}
/** Auswahl um alle verknüpften Clips erweitern. */
export const expandLinks = (p: Project, ids: readonly string[]): string[] => expandSelection(p, ids, true);

/** Verknüpfungen und Gruppen mit nur einem Mitglied entfernen (nach Löschen/Kopieren). */
export function pruneLinks(p: Project) {
  for (const key of ['link', 'group'] as const) {
    const count = new Map<string, number>();
    for (const c of Object.values(p.clips)) if (c[key]) count.set(c[key]!, (count.get(c[key]!) ?? 0) + 1);
    for (const c of Object.values(p.clips)) if (c[key] && (count.get(c[key]!) ?? 0) < 2) delete c[key];
  }
}

/** Kopien bekommen je Original-Verknüpfung bzw. -Gruppe eine neue gemeinsame Kennung. */
export function relinkCopies(p: Project, pairs: ReadonlyArray<readonly [string, string]>) {
  for (const key of ['link', 'group'] as const) {
    const map = new Map<string, string>();
    for (const [orig, copy] of pairs) {
      const l = p.clips[orig]?.[key];
      const c = p.clips[copy];
      if (!l || !c) continue;
      if (!map.has(l)) map.set(l, newId(key));
      c[key] = map.get(l);
    }
  }
}

/**
 * Nach dem Teilen bei `frame`: die rechten Hälften (und Mitglieder, die ganz rechts liegen) bilden eine eigene
 * Verknüpfung. Überspannt ein Mitglied den Schnitt ungeteilt (nur Bild geschnitten, Ton läuft durch), bleiben alle zusammen.
 */
export function relinkAfterSplit(p: Project, frame: number, pairs: ReadonlyArray<readonly [string, string]>) {
  const links = new Set(pairs.map(([o]) => p.clips[o]?.link).filter((l): l is string => !!l));
  if (!links.size) return;
  const members = new Map<string, Clip[]>();
  for (const c of Object.values(p.clips)) if (c.link && links.has(c.link)) (members.get(c.link) ?? members.set(c.link, []).get(c.link)!).push(c);
  for (const list of members.values()) {
    if (list.some((c) => c.start < frame && clipEnd(c) > frame)) continue;
    const right = list.filter((c) => c.start >= frame);
    if (!right.length || right.length === list.length) continue;
    const id = newId('link');
    for (const c of right) c.link = id;
  }
}

/** Audiospur unterhalb der Videospur: erste freie darunter, sonst neue direkt unter der Videospur. */
export function audioTrackBelow(p: Project, videoTrackId: string, start: number, dur: number, needFree: boolean): string {
  const vi = p.tracks.findIndex((t) => t.id === videoTrackId);
  for (let i = vi + 1; i < p.tracks.length; i++) {
    const t = p.tracks[i];
    if (t.kind === 'audio' && !t.locked && (!needFree || isFree(p, t.id, start, dur))) return t.id;
  }
  const id = addTrack(p, 'audio');
  moveTrack(p, id, vi + 1);
  return id;
}

/**
 * Ton älterer Projekte aus Video-Clips herauslösen: je Clip entsteht ein verknüpfter Ton-Clip gleicher Länge samt Pegel,
 * Fades, Übergängen, Tempo und Richtung; der Video-Clip wird stumm. Die Clips einer Videospur landen zusammen auf einer
 * Tonspur (gleiche Nummer, sonst nächste freie, sonst neue), damit Überblendungen erhalten bleiben. Gibt die Anzahl zurück.
 */
export function detachEmbeddedAudio(p: Project, ids?: readonly string[]): number {
  const want = ids ? new Set(ids) : null;
  const byTrack = new Map<string, Clip[]>();
  for (const c of Object.values(p.clips)) {
    if (c.kind !== 'video' || !hasEmbeddedAudio(c) || (want && !want.has(c.id)) || !assetHasAudio(p.assets[c.assetId])) continue;
    if (p.tracks.find((t) => t.id === c.trackId)?.locked) continue;
    (byTrack.get(c.trackId) ?? byTrack.set(c.trackId, []).get(c.trackId)!).push(c);
  }
  let n = 0;
  // unterste Bildspur zuerst, damit V1 → A1, V2 → A2 …
  const order = p.tracks.map((t) => t.id).reverse().filter((id) => byTrack.has(id));
  const visual = p.tracks.filter((t) => t.kind === 'video' || t.kind === 'graphic').map((t) => t.id).reverse();
  for (const vt of order) {
    const clips = byTrack.get(vt)!;
    const audio = p.tracks.filter((t) => t.kind === 'audio');
    const first = Math.min(visual.indexOf(vt), Math.max(0, audio.length - 1));
    const candidates = [...audio.slice(first), ...audio.slice(0, first)];
    const fits = candidates.find((t) => !t.locked && clips.every((c) => isFree(p, t.id, c.start, c.duration)));
    const target = fits?.id ?? addTrack(p, 'audio');
    for (const c of clips) {
      const a: Clip = JSON.parse(JSON.stringify(c));
      a.id = newId('clip');
      a.kind = 'audio' as Clip['kind'] & 'audio';
      a.trackId = target;
      const gainKf = c.keyframes.gain;
      a.keyframes = gainKf ? { gain: JSON.parse(JSON.stringify(gainKf)) } : {};
      delete a.blend;
      delete a.fx;
      // «Über Schwarz» gibt es im Ton nicht – dort wird daraus eine Überblendung
      if (a.transitionIn?.kind === 'dipToBlack') a.transitionIn.kind = 'dissolve';
      if (a.transitionOut?.kind === 'dipToBlack') a.transitionOut.kind = 'dissolve';
      const link = c.link ?? newId('link');
      a.link = link;
      c.link = link;
      c.gain = 0;
      delete c.keyframes.gain;
      p.clips[a.id] = a;
      n++;
    }
  }
  return n;
}

/** Lage des Quellmaterials in der Timeline: gleicher Wert bei Bild und Ton = synchron */
function phase(c: Clip): number {
  const s = c.speed ?? 1;
  return c.reverse ? clipEnd(c) + c.srcIn / s : c.start - c.srcIn / s;
}
/** Versatz von `c` gegen den am meisten überlappenden Partner der anderen Gattung (gleiches Medium, gleiches Tempo) */
function offsetIn(c: Clip, group: readonly Clip[]): number {
  if (c.kind !== 'video' && c.kind !== 'audio') return 0;
  let best: { o: Clip; overlap: number } | null = null;
  for (const o of group) {
    if (o.id === c.id || o.kind === c.kind || (o.kind !== 'video' && o.kind !== 'audio') || o.assetId !== c.assetId || (o.speed ?? 1) !== (c.speed ?? 1) || !!o.reverse !== !!c.reverse) continue;
    const overlap = Math.min(clipEnd(c), clipEnd(o)) - Math.max(c.start, o.start);
    if (!best || overlap > best.overlap) best = { o, overlap };
  }
  return best ? Math.round(phase(c) - phase(best.o)) || 0 : 0;
}
/**
 * Versatz eines Clips gegen seinen verknüpften Partner in Frames (0 = synchron oder nicht vergleichbar). Positiv: der Clip
 * liegt zu spät.
 */
export const syncOffset = (p: Project, id: string): number => (p.clips[id]?.link ? offsetIn(p.clips[id], linkedPartners(p, id)) : 0);

/** Alle Clips, die gegen ihren Partner versetzt sind (für die Anzeige; ein Durchlauf statt einer Suche je Clip) */
export function syncOffsets(p: Project): Map<string, number> {
  const groups = new Map<string, Clip[]>();
  for (const c of Object.values(p.clips)) if (c.link) (groups.get(c.link) ?? groups.set(c.link, []).get(c.link)!).push(c);
  const out = new Map<string, number>();
  for (const g of groups.values()) for (const c of g) {
    const o = offsetIn(c, g);
    if (o) out.set(c.id, o);
  }
  return out;
}
