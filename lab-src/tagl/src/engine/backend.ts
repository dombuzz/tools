/**
 * Backend-Wahl des Compositors (rein, ohne DOM → testbar).
 *
 *  - 'auto' (Standard): WebGL nur, wenn eine sichtbare Ebene es braucht (Mischmodus ≠ normal, wirksame
 *    Farbe/Effekte oder ein GPU-Übergang am Clip). Ein Projekt ohne diese Funktionen läuft unverändert über Canvas 2D. Mit Linear-Light laufen alle
 *    Bilder über WebGL: Schon ein weicher Textrand mischt dort anders, das Bild würde sonst beim Wechsel springen.
 *  - 'gl'  : immer WebGL, solange verfügbar (Tests/Diagnose)
 *  - '2d'  : nie WebGL
 * Scheitert WebGL (nicht verfügbar, Kontextverlust, Fehler beim Zeichnen), wird still auf Canvas 2D
 * zurückgefallen; `BackendHealth` merkt sich das, damit nicht jeder Frame neu scheitert.
 */
import { fxIsNeutral } from '../model/color';
import { groupPath } from '../model/groups';
import type { FrameState } from './evaluate';

export type CompositorMode = 'auto' | 'gl' | '2d';
export type Backend = 'gl' | '2d';

export function layerNeedsGl(L: FrameState['visual'][number], luts: FrameState['luts']): boolean {
  if (L.transform.opacity <= 0.001) return false;
  // Einstellungsebene ohne wirksame Effekte tut nichts
  if (L.kind === 'adjustment' && L.blend === 'normal') return !fxIsNeutral(L.fx, !!(L.fx.lutId && luts?.[L.fx.lutId]));
  if (L.blend !== 'normal') return true;
  return !fxIsNeutral(L.fx, !!(L.fx.lutId && luts?.[L.fx.lutId]));
}

/**
 * Isolierte Gruppen sind nur dann ein Fall für WebGL, wenn sie etwas bewirken: Mischmodus/Deckkraft der Gruppe oder einer Gruppe
 * darum oder Inhalt, der selbst WebGL braucht (Mischmodus im Inneren würde sonst gegen das ganze Bild rechnen). Für eine
 * verschachtelte Sequenz zählt ebenso, was in ihr zu sehen ist.
 */
export function stateNeedsGl(state: FrameState): boolean {
  return state.visual.some((L) => {
    if (L.transform.opacity <= 0.001) return false;
    if (state.linear || L.gpu || layerNeedsGl(L, state.luts) || (L.nested && stateNeedsGl(L.nested.state))) return true;
    return groupPath(state.groups, L.group).some((g) => state.groups![g].blend !== 'normal' || state.groups![g].opacity < 1);
  });
}

export const MAX_CONSECUTIVE_FAILURES = 3;

export class BackendHealth {
  /** null = noch nicht geprüft */
  available: boolean | null = null;
  lost = false;
  failures = 0;
  disabled = false;

  get usable(): boolean {
    return this.available !== false && !this.lost && !this.disabled;
  }
  /** Fällt WebGL jetzt aus, ist es vermutlich nur vorübergehend */
  get recoverable(): boolean {
    return this.available !== false && !this.disabled;
  }
  markUnavailable() { this.available = false; }
  markAvailable() { this.available = true; }
  onContextLost() { this.lost = true; }
  onContextRestored() { this.lost = false; this.failures = 0; }
  recordSuccess() { this.failures = 0; }
  /** Rückgabe: true, wenn WebGL damit dauerhaft abgeschaltet wurde */
  recordFailure(): boolean {
    this.failures++;
    if (this.failures >= MAX_CONSECUTIVE_FAILURES) this.disabled = true;
    return this.disabled;
  }
}

export function chooseBackend(mode: CompositorMode, needsGl: boolean, health: Pick<BackendHealth, 'usable'>): Backend {
  if (mode === '2d') return '2d';
  if (!health.usable) return '2d';
  if (mode === 'gl') return 'gl';
  return needsGl ? 'gl' : '2d';
}
