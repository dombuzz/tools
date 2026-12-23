/**
 * Essential Sound im Store: Rollen vergeben, Lautheit messen und angleichen, Ducking erzeugen. Gerechnet wird im Hintergrund
 * (export/soundRun.ts), jedes Ergebnis landet als ein Undo-Schritt im Projekt.
 */
import { create } from 'zustand';
import { measureProjectLoudness, type LoudnessReport } from '../export/loudnessRun';
import { dialogueKey, dialogueLevels, matchProject } from '../export/soundRun';
import { applyDucking, duckTargets, isDucked, normalizeDucking, patchDucking, removeDucking } from '../model/ducking';
import { audibleClips, roleOf, setClipRole, setTrackRole, takeLevels } from '../model/sound';
import { trackLabel } from '../model/tracks';
import type { AudioRole, Ducking, Project } from '../model/types';
import { useProject } from './projectStore';
import { useUI } from './uiStore';

const project = () => useProject.getState().project;
const commit = (label: string, recipe: (d: Project) => void, opts?: { coalesce?: string; amend?: Project }) => useProject.getState().commit(label, recipe, opts);
const toast = (text: string, kind?: 'info' | 'error') => useUI.getState().toast(text, kind);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/* ------------------------------------------------------------------ Rollen */

export const chooseTrackRole = (id: string, role?: AudioRole) => commit('Rolle der Spur', (d) => setTrackRole(d, id, role));
/** Rolle der genannten Clips; ohne = die der Spur */
export const chooseClipRole = (ids: readonly string[], role?: AudioRole) => commit('Rolle des Clips', (d) => setClipRole(d, ids, role));

/* --------------------------------------------------------------- Rechnungen */

type Task = 'measure' | 'match' | 'duck';
interface SoundState {
  /** laufende Rechnung */
  busy: Task | null;
  progress: number;
  /** letzte Messung des ganzen Mixes; null = keine */
  report: LoudnessReport | null;
  /** Meldung unter der letzten Rechnung */
  note: string;
}
export const useSound = create<SoundState>()(() => ({ busy: null, progress: 0, report: null, note: '' }));

/** Ergebnis zeigen: im Mixer, ist er zu (Befehlssuche), als Meldung */
function say(out: Partial<SoundState>, kind?: 'error') {
  useSound.setState(out);
  if (out.note && useUI.getState().side !== 'mixer') toast(out.note, kind);
}
let job: AbortController | null = null;
/** Eine Rechnung nach der anderen: Eine neue bricht die laufende ab */
async function run(busy: Task, work: (signal: AbortSignal, onProgress: (f: number) => void) => Promise<Partial<SoundState>>): Promise<void> {
  job?.abort();
  const mine = (job = new AbortController());
  useSound.setState({ busy, progress: 0, note: '' });
  try {
    const out = await work(mine.signal, (progress) => void (job === mine && useSound.setState({ progress })));
    if (job === mine) say(out);
  } catch (e) {
    if (!mine.signal.aborted) say({ note: e instanceof Error ? e.message : String(e) }, 'error');
  } finally {
    if (job === mine) {
      job = null;
      useSound.setState({ busy: null });
    }
  }
}
export function cancelSound(): void {
  job?.abort();
  job = null;
  useSound.setState({ busy: null });
}
/** Ergebnis gehört zu einem Projekt, das es so nicht mehr gibt */
const sameAs = (p: Project) => {
  if (project() !== p) throw new Error('Das Projekt wurde während der Rechnung geändert. Bitte nochmals.');
};

export const measureSound = () =>
  run('measure', async (signal, onProgress) => {
    useSound.setState({ report: null });
    const report = await measureProjectLoudness(project(), signal, onProgress);
    return { report, note: report ? '' : 'Nichts Hörbares im Projekt.' };
  });

/** Clips nach ihrer Rolle und den Master auf −23 LUFS bringen */
export const matchSound = () =>
  run('match', async (signal, onProgress) => {
    const p = project();
    const r = await matchProject(p, signal, onProgress);
    signal.throwIfAborted();
    sameAs(p);
    if (!r.mix) return { report: null, note: 'Nichts Hörbares im Projekt.' };
    commit('Lautheit angleichen', (d) => takeLevels(d, r.project));
    const roles = audibleClips(p).some((c) => roleOf(p, c));
    const parts = [roles ? `${plural(r.changed, 'Clip', 'Clips')} angeglichen` : 'Keine Rollen vergeben, nur der Master ist angepasst'];
    if (r.limited.length) parts.push(`am Anschlag (+15 dB): ${r.limited.slice(0, 3).join(', ')}${r.limited.length > 3 ? ' …' : ''}`);
    return { report: r.mix, note: [...parts, ...r.warnings].join(' · ') };
  });

/* ----------------------------------------------------------------- Ducking */

/** Zuletzt gemessener Dialog; gilt, solange sich an den Dialogen nichts ändert */
let dialogue: { key: string; levels: Float32Array } | null = null;
const known = (p: Project) => (dialogue && dialogue.key === dialogueKey(p) ? dialogue.levels : null);

/** Absenkungen auf Musik- und SFX-Spuren erzeugen. `amend` = ergänzt den Undo-Schritt, der zu diesem Projekt geführt hat */
export const duck = (amend?: Project) =>
  run('duck', async (signal, onProgress) => {
    const p = project();
    const { targets, mixed } = duckTargets(p);
    const own = mixed.length ? ` ${mixed.map((t) => trackLabel(p, t.id)).join(', ')} trägt selbst Dialog und bleibt unverändert.` : '';
    if (!audibleClips(p, 'dialogue').length) throw new Error('Kein hörbarer Dialog. Zuerst einer Spur oder einem Clip die Rolle «Dialog» geben.');
    if (!targets.length) throw new Error(`Keine Spur mit der Rolle «Musik» oder «SFX».${own}`);
    let levels = known(p);
    if (!levels) {
      const m = await dialogueLevels(p, signal, onProgress);
      signal.throwIfAborted();
      if (m.warnings.length) throw new Error(m.warnings.join(' '));
      // Nur der Dialog muss derselbe geblieben sein: Am Rest darf inzwischen gearbeitet worden sein
      if (dialogueKey(project()) !== dialogueKey(p)) throw new Error('Der Dialog wurde während der Rechnung geändert. Bitte nochmals.');
      dialogue = { key: dialogueKey(p), levels: (levels = m.levels) };
    }
    let r = { dips: 0, tracks: 0 };
    commit('Ducking', (d) => void (r = applyDucking(d, levels)), { amend });
    return { note: r.dips ? `${plural(r.dips, 'Absenkung', 'Absenkungen')} auf ${targets.map((t) => trackLabel(p, t.id)).join(', ')}.${own}` : `Kein Dialog über ${normalizeDucking(p.ducking).threshold.toFixed(0)} dB gefunden.` };
  });
export const unduck = () => {
  commit('Ducking entfernen', removeDucking);
  useSound.setState({ note: '' });
};

let later: ReturnType<typeof setTimeout> | undefined;
/** Werte des Duckings ändern. Sind schon Absenkungen da, ziehen sie im selben Undo-Schritt mit. */
export function setDucking(change: Partial<Ducking>, coalesce = true): void {
  const p = project();
  const levels = p.tracks.some(isDucked) ? known(p) : null;
  commit('Ducking', (d) => {
    const v = patchDucking(d.ducking, change);
    if (v) d.ducking = v;
    else delete d.ducking;
    if (levels) applyDucking(d, levels);
  }, coalesce ? { coalesce: `duck:${Object.keys(change).join('')}` } : undefined);
  clearTimeout(later);
  // Der Dialog wurde seit der letzten Messung geändert (oder das Projekt neu geladen): kurz nach dem Zug nachholen
  const after = project();
  if (!levels && p.tracks.some(isDucked)) later = setTimeout(() => void duck(after), 350);
}
/** Passen die Absenkungen noch zum Dialog? null = unbekannt (seit dem Laden nicht gemessen) */
export const duckingFresh = (p: Project): boolean | null => (dialogue && p.tracks.some(isDucked) ? !!known(p) : null);
