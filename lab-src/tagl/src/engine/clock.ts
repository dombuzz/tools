/**
 * Master-Uhr der Wiedergabe (rein, ohne Browser-Zugriff → testbar).
 *
 * Vorrang hat die Uhr der Audioausgabe (`AudioContext.currentTime`): Das Bild folgt dem, was gehört wird,
 * und läuft nicht über die Systemuhr davon. Die Uhr arbeitet mit Zuwächsen pro Tick, nicht mit Absolutwerten:
 *  - Audio-Zuwachs plausibel (nicht negativ, nicht weit von der Systemuhr) → er zählt.
 *  - Audio steht länger still, während die Systemuhr läuft (Kontext suspendiert, Gerät weg) → bis zum
 *    nächsten `rebase` Systemuhr.
 *  - Ein einzelner Ausreisser (Sprung) wird durch den Zuwachs der Systemuhr ersetzt.
 * `latency` (Sekunden, `outputLatency`) wird abgezogen: angezeigt wird, was gerade zu hören ist.
 */
export interface ClockSample {
  /** `AudioContext.currentTime` in Sekunden; null = Audio nicht verfügbar / nicht laufend */
  audio: number | null;
  /** Systemzeit in Sekunden (performance.now()/1000) */
  wall: number;
}

export type ClockSource = 'audio' | 'wall';

/** Ab dieser Zeit ohne Audio-Fortschritt (bei laufender Systemuhr) gilt die Audiouhr als ausgefallen. */
export const STALL_SECONDS = 0.3;
/** Grösster plausibler Unterschied von Audio- und Systemzuwachs je Tick. */
export const MAX_TICK_DIVERGENCE = 0.1;
/** Obergrenze für die Latenzkorrektur (Ausgabelatenz des Geräts plus Vorlauf beim Start). */
export const MAX_LATENCY = 0.4;

export class MasterClock {
  private offset = 0;
  private lastAudio: number | null = null;
  private lastWall = 0;
  private stall = 0;
  private fallback = false;
  private _source: ClockSource = 'wall';
  latency = 0;

  get source(): ClockSource {
    return this._source;
  }

  /** Zeit 0 festlegen (bei Start, Seek, Tempowechsel). */
  rebase(s: ClockSample, latency = 0) {
    this.offset = 0;
    this.lastAudio = s.audio;
    this.lastWall = s.wall;
    this.stall = 0;
    this.fallback = false;
    this._source = s.audio === null ? 'wall' : 'audio';
    this.latency = Math.max(0, Math.min(latency, MAX_LATENCY));
  }

  /** Neue Messung einrechnen; Rückgabe: vergangene Sekunden seit `rebase` (nach Latenzabzug, nie negativ). */
  tick(s: ClockSample): number {
    const dWall = Math.max(0, s.wall - this.lastWall);
    const dAudio = s.audio !== null && this.lastAudio !== null ? s.audio - this.lastAudio : null;
    let d = dWall;
    if (!this.fallback && dAudio !== null) {
      if (dAudio > 0) this.stall = 0;
      else this.stall += dWall;
      if (this.stall > STALL_SECONDS) {
        this.fallback = true; // Audiouhr steht: Systemuhr bis zum nächsten rebase
      } else if (dAudio >= 0 && Math.abs(dAudio - dWall) <= MAX_TICK_DIVERGENCE) {
        d = dAudio;
      } else if (dAudio >= 0 && dAudio <= dWall) {
        d = dAudio; // Audio hinkt kurz hinterher (z. B. grosse Puffer): nicht überspringen
      } // sonst Systemzuwachs
    }
    this._source = this.fallback || dAudio === null ? 'wall' : 'audio';
    this.offset += d;
    this.lastAudio = s.audio;
    this.lastWall = s.wall;
    return Math.max(0, this.offset - this.latency);
  }
}

/** Frame nach `seconds` bei `rate` (negativ = rückwärts), ausgehend von `startFrame`. */
export function frameAt(startFrame: number, seconds: number, fps: number, rate: number): number {
  return startFrame + Math.trunc(seconds * fps * rate);
}
