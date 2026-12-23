/**
 * Pegelmessung (Peak + RMS in dBFS) für Spuren und Master. Liest die AnalyserNodes aus engine/dsp.ts.
 * Keine React-Zustände: die UI ruft `sample()` aus ihrer eigenen rAF-Schleife und schreibt direkt in DOM-Refs.
 */
import { type MeterState, newMeterState, peakRms, stepMeter } from '../model/audioMix';
import { audioGraph } from './audio';

export interface ChannelMeter {
  l: MeterState;
  r: MeterState;
  /** Pegelminderung des Kompressors in dB (≤ 0); null = greift nicht ein */
  reduction: number | null;
}

class MeterBank {
  private states = new Map<string, ChannelMeter>();
  private bufL = new Float32Array(1024);
  private bufR = new Float32Array(1024);
  private last = 0;

  get(id: string): ChannelMeter {
    let s = this.states.get(id);
    if (!s) this.states.set(id, (s = { l: newMeterState(), r: newMeterState(), reduction: null }));
    return s;
  }

  /** Liest alle genannten Kanäle (ein Aufruf pro Anzeige-Frame). Gibt zurück, ob irgendwo noch etwas zu sehen ist. */
  sample(ids: string[], now = performance.now()): boolean {
    const dt = this.last ? Math.min(250, now - this.last) : 16;
    this.last = now;
    let active = false;
    for (const id of ids) {
      const m = this.get(id);
      const tap = audioGraph.meterTap(id);
      let pl = 0;
      let rl = 0;
      let pr = 0;
      let rr = 0;
      if (tap) {
        tap.analyserL.getFloatTimeDomainData(this.bufL);
        tap.analyserR.getFloatTimeDomainData(this.bufR);
        ({ peak: pl, rms: rl } = peakRms(this.bufL));
        ({ peak: pr, rms: rr } = peakRms(this.bufR));
      }
      stepMeter(m.l, pl, rl, dt);
      stepMeter(m.r, pr, rr, dt);
      // Bei Stille rechnet der Browser den Kompressor bald nicht mehr weiter, sein Messwert bliebe knapp unter 0 stehen: selbst ausklingen lassen
      const red = audioGraph.reduction(id);
      m.reduction = red === null || pl || pr ? red : Math.min(0, Math.max(red, (m.reduction ?? 0) + (24 * dt) / 1000));
      if (m.reduction !== null && m.reduction < -0.05) active = true;
      if (m.l.holdDb > -90 || m.r.holdDb > -90 || m.l.peakDb > -90 || m.r.peakDb > -90) active = true;
    }
    return active;
  }

  resetClip(id?: string) {
    for (const [k, m] of this.states) {
      if (id && k !== id) continue;
      m.l.clipped = m.r.clipped = false;
      m.l.holdDb = m.r.holdDb = -Infinity;
    }
  }
  resetAll() {
    this.states.clear();
  }
  /** Beim Start einer neuen Messung keine alte Zeitdifferenz mitnehmen */
  restart() {
    this.last = 0;
  }
}

export const meters = new MeterBank();
