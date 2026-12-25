import { normalizeGroup, normalizeGroups } from './groups';
import { normalizeMarks } from './markers';
import { cleanCaptionOverride, normalizeCaptionStyle } from './captions';
import { normalizeKeyframes } from './keyframes';
import { normalizeClipLook, normalizeLuts } from './color';
import { normalizeSpeed } from './clipTime';
import type { Project } from './types';
import { DEFAULT_TRANSFORM } from './defaults';
import { newId } from './ids';
import { normalizeLowerThird } from './lowerThird';
import { isTimed } from './clipKinds';
import { cleanNested } from './nesting';
import { inEachSequence, normalizeSequences } from './tabs';
import { TRANSITION_KINDS, pruneTransitions } from './transitions';
import { clampTrackGain, hasAudio, normalizeBuses, normalizeSends, normalizeTrackMix } from './audioMix';
import { compactCompressor } from './compressor';
import { cleanGainKeyframes } from './automation';
import { compactDucking } from './ducking';
import { cleanRole } from './sound';
import { cleanTranscript } from './transcript';
import { cleanHandoff } from './handoff';

const cleanTransition = (t: any) =>
  t && TRANSITION_KINDS.includes(t.kind) && Number.isFinite(t.duration) && t.duration >= 1
    ? { kind: t.kind, duration: Math.round(t.duration) }
    : undefined;

export const PROJECT_FORMAT = 'nle-project';
export const PROJECT_VERSION = 1;

/**
 * Projektdatei = reines JSON. Medien werden NICHT eingebettet, sondern nur über Asset-Metadaten
 * (Name, Grösse, Dauer) referenziert; beim Laden werden sie per Relink-Dialog wieder verknüpft.
 * (Ausbau: FileSystemFileHandles in IndexedDB für automatisches Wiederverknüpfen.)
 */
export function serializeProject(p: Project): string {
  return JSON.stringify({ format: PROJECT_FORMAT, version: PROJECT_VERSION, savedAt: new Date().toISOString(), project: p }, null, 2);
}

export const parseProject = (text: string): Project => parseFile(text).project;
/** Projektdatei lesen; `savedAt` = Zeitpunkt des Speicherns in ms (0 = unbekannt) */
export function parseFile(text: string): { project: Project; savedAt: number } {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('Datei ist kein gültiges JSON');
  }
  if (raw?.format !== PROJECT_FORMAT) throw new Error('Keine NLE-Projektdatei');
  if (typeof raw.version !== 'number' || raw.version > PROJECT_VERSION) throw new Error('Projektversion wird nicht unterstützt');
  const p = raw.project as Project;
  if (!p || !Array.isArray(p.tracks) || typeof p.clips !== 'object' || p.clips === null) throw new Error('Projektdatei ist beschädigt');
  p.assets ??= {};
  p.name ??= 'Projekt';
  if (typeof p.id !== 'string' || !p.id) p.id = newId('prj');
  for (const a of Object.values(p.assets)) {
    const text = cleanTranscript(a.transcript);
    if (text) a.transcript = text;
    else delete a.transcript;
    if (a.kept !== true) delete a.kept;
    const from = cleanHandoff(a.handoff);
    if (from) a.handoff = from;
    else delete a.handoff;
  }
  normalizeLuts(p);
  normalizeSequences(p);
  cleanNested(p);
  inEachSequence(p, normalizeContent);
  return { project: p, savedAt: Date.parse(raw.savedAt) || 0 };
}

/** Inhalt der offenen Sequenz ergänzen und bereinigen (ältere Dateien kennen viele Felder nicht) */
function normalizeContent(p: Project) {
  p.width ||= 1920;
  p.height ||= 1080;
  p.fps ||= 25;
  if (p.colorSpace !== 'linear') delete p.colorSpace;
  for (const t of p.tracks) {
    t.muted ??= false;
    t.locked ??= false;
    t.solo ??= false;
    t.gain ??= 1;
    if (typeof t.target !== 'boolean') delete t.target;
    if (t.syncLock !== false) delete t.syncLock;
    Object.assign(t, normalizeTrackMix(t));
    const auto = hasAudio(t) ? cleanGainKeyframes(t.gainKeyframes) : undefined;
    if (auto) t.gainKeyframes = auto;
    else delete t.gainKeyframes;
    const comp = hasAudio(t) ? compactCompressor(t.compressor) : undefined;
    if (comp) t.compressor = comp;
    else delete t.compressor;
    const sends = hasAudio(t) ? normalizeSends(t.sends) : undefined;
    if (sends) t.sends = sends;
    else delete t.sends;
    const role = hasAudio(t) ? cleanRole(t.role) : undefined;
    if (role) t.role = role;
    else delete t.role;
    if (t.kind === 'caption') t.caption = normalizeCaptionStyle(t.caption);
    else delete t.caption;
  }
  for (const c of Object.values(p.clips)) {
    normalizeClipLook(c, p.luts);
    c.transform = { ...DEFAULT_TRANSFORM, ...c.transform };
    c.keyframes ??= {};
    normalizeKeyframes(c.keyframes);
    if (typeof c.link !== 'string' || !c.link) delete c.link;
    if (typeof c.group !== 'string' || !c.group) delete c.group;
    if (c.disabled !== true) delete c.disabled;
    c.srcIn ??= 0;
    if (c.kind === 'sequence' && c.sound !== true) delete c.sound;
    if (isTimed(c)) {
      c.speed = normalizeSpeed(c.speed);
      c.reverse = c.reverse === true;
      if (c.holdPitch !== true) delete c.holdPitch;
      const role = cleanRole(c.role);
      if (role) c.role = role;
      else delete c.role;
    } else {
      delete c.speed;
      delete c.reverse;
      delete c.holdPitch;
      delete c.role;
    }
    c.fadeIn ??= 0;
    c.fadeOut ??= 0;
    c.gain ??= 1;
    if (c.kind === 'caption') {
      const { text, speaker, style, src, words } = (c.caption ?? {}) as Partial<typeof c.caption>;
      const own = cleanCaptionOverride(style);
      const from = typeof src === 'string' && p.assets[src] ? { src, ...(Array.isArray(words) && words.length === 2 && words.every((n) => Number.isInteger(n) && n >= 0) ? { words } : {}) } : {};
      c.caption = { text: typeof text === 'string' ? text : '', ...(typeof speaker === 'string' && speaker ? { speaker } : {}), ...(own ? { style: own } : {}), ...from };
    }
    if (c.kind === 'lowerThird') c.lowerThird = normalizeLowerThird(c.lowerThird);
    // ältere Dateien kennen keine Übergänge; ungültige Einträge verwerfen
    const ti = cleanTransition((c as any).transitionIn);
    const to = cleanTransition((c as any).transitionOut);
    if (ti) c.transitionIn = ti as any;
    else delete c.transitionIn;
    if (to) c.transitionOut = to as any;
    else delete c.transitionOut;
  }
  if (p.groups && typeof p.groups === 'object') for (const [id, g] of Object.entries(p.groups)) p.groups[id] = normalizeGroup({ ...(g as any), id });
  else delete p.groups;
  normalizeGroups(p);
  normalizeMarks(p);
  p.master = { gain: clampTrackGain((p.master as any)?.gain ?? 1) };
  const buses = normalizeBuses(p.buses);
  if (buses) p.buses = buses;
  else delete p.buses;
  const ducking = compactDucking(p.ducking);
  if (ducking) p.ducking = ducking;
  else delete p.ducking;
  pruneTransitions(p);
}
