/**
 * Mixer-Logik ohne WebAudio: Einheiten, Wertebereiche, Mute/Solo-Routing, Fader-Kennlinie, Pegelmathematik.
 * Wird von der Live-Engine, dem Offline-Export (identische Werte!), der UI und den Tests genutzt.
 *
 * Signalweg pro Spur (siehe engine/dsp.ts):
 *   Clip-Gain (inkl. Fades/Equal-Power-Crossfade, aus evaluateFrame) → EQ → Pan → Automation → Kompressor → Spur-Gain → Master-Bus
 *                                                                                                       └→ Sends → Aux-Busse (Pegel → Effekte) ↗
 * Trägt die Spur Pegel-Keyframes, liegt ihr Verlauf auf dem Knoten «Automation» und der Spur-Gain regelt nur noch Mute/Solo.
 *
 * MUTE / SOLO
 *  - `muted`: Die Spur ist stumm (bei Video-Spuren: ausgeblendet, inkl. Ton).
 *  - `solo`: Sobald MINDESTENS EINE Spur mit Ton (Audio- oder Video-Spur) `solo === true` hat, sind nur noch
 *    Solo-Spuren hörbar; alle anderen werden stummgeschaltet. Mehrere Solo-Spuren sind gleichzeitig hörbar.
 *  - Mute schlägt Solo: eine stumme Solo-Spur bleibt stumm.
 *  - Grafik-Spuren haben keinen Ton und zählen für Solo nicht.
 *  - Sends greifen nach dem Spur-Gain ab: Eine stumme oder von Solo ausgeschlossene Spur speist auch keinen Bus, die Sends einer
 *    Solo-Spur bleiben hörbar. Die Busse selbst haben nur Pegel und Mute, kein Solo.
 *  - Pegel und Mute eines Busses liegen VOR seinen Effekten: Was schon im Echo oder Hall steckt, klingt nach dem Stummschalten aus.
 */
import { evalKeyframes } from './keyframes';
import { busFxTail, compactBusFx } from './busFx';
import { compactCompressor } from './compressor';
import { EQ_RANGE_DB } from './params';
import type { AuxBus, BusId, Project, Track, TrackCompressor, TrackEq } from './types';

export { EQ_RANGE_DB };
export const TRACK_GAIN_MAX = 2; // ≈ +6 dB
export const FADER_MIN_DB = -60;
export const FADER_MAX_DB = 6;
/** Unterhalb davon gilt ein Pegel als «aus» (-∞) */
export const SILENCE_DB = -100;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/* ---------------------------------------------------------------- Einheiten */

export function dbToLin(db: number): number {
  return db <= SILENCE_DB ? 0 : 10 ** (db / 20);
}
export function linToDb(g: number): number {
  return g <= 1e-5 ? -Infinity : 20 * Math.log10(g);
}
export function formatDb(db: number, digits = 1): string {
  return db <= SILENCE_DB || !Number.isFinite(db) ? '-∞' : `${db > 0 ? '+' : ''}${db.toFixed(digits)}`;
}

/* ------------------------------------------------------------------ Clamping */

export const clampPan = (v: number) => clamp(num(v, 0), -1, 1);
export const clampEqDb = (v: number) => clamp(num(v, 0), -EQ_RANGE_DB, EQ_RANGE_DB);
export const clampTrackGain = (v: number) => clamp(num(v, 1), 0, TRACK_GAIN_MAX);

export function normalizeEq(eq: Partial<TrackEq> | undefined | null): TrackEq {
  return { lowGainDb: clampEqDb(eq?.lowGainDb as number), midGainDb: clampEqDb(eq?.midGainDb as number), highGainDb: clampEqDb(eq?.highGainDb as number) };
}

/** Ergänzt/klemmt die Mixer-Felder einer (evtl. alten) Spur. */
export function normalizeTrackMix(t: Partial<Track>): Pick<Track, 'pan' | 'eq' | 'gain'> {
  return { pan: clampPan(t.pan as number), eq: normalizeEq(t.eq), gain: clampTrackGain(t.gain as number) };
}

/* ------------------------------------------------------------- Sends und Busse */

export const BUS_IDS: readonly BusId[] = ['A', 'B'];
const NEUTRAL_BUS: Readonly<AuxBus> = { gain: 1, muted: false };

/** Sends bekannter Busse, geklemmt; aus oder ungültig fällt weg, bleibt keiner übrig → undefined */
export function normalizeSends(raw: Track['sends'] | null): Track['sends'] {
  const out: NonNullable<Track['sends']> = {};
  for (const id of BUS_IDS) {
    const g = num(raw?.[id], 0);
    if (g > 0) out[id] = clampTrackGain(g);
  }
  return Object.keys(out).length ? out : undefined;
}
export const sendGainOf = (t: Pick<Track, 'sends'>, id: BusId): number => t.sends?.[id] ?? 0;

/** Verstellte Busse, geklemmt; neutrale fallen weg, bleibt keiner übrig → undefined */
export function normalizeBuses(raw: Project['buses'] | null): Project['buses'] {
  const out: NonNullable<Project['buses']> = {};
  for (const id of BUS_IDS) {
    const bus: AuxBus = { gain: clampTrackGain(raw?.[id]?.gain as number), muted: raw?.[id]?.muted === true };
    const fx = compactBusFx(raw?.[id]?.fx);
    if (fx) bus.fx = fx;
    if (bus.gain !== NEUTRAL_BUS.gain || bus.muted || fx) out[id] = bus;
  }
  return Object.keys(out).length ? out : undefined;
}
export const busOf = (p: Pick<Project, 'buses'>, id: BusId): AuxBus => p.buses?.[id] ?? NEUTRAL_BUS;
/** Linearer Gain des Bus-Knotens (0 = stumm) */
export const effectiveBusGain = (p: Pick<Project, 'buses'>, id: BusId): number => (busOf(p, id).muted ? 0 : clampTrackGain(busOf(p, id).gain));
/** Kommt durch den Bus überhaupt Ton? (offen, und eine hörbare Spur speist ihn) */
export const busAudible = (p: Pick<Project, 'buses' | 'tracks'>, id: BusId): boolean => effectiveBusGain(p, id) > 0 && p.tracks.some((t) => sendGainOf(t, id) > 0 && trackAudible(p, t));
/** So lange (s) klingen Echo und Hall der Busse nach dem letzten Ton nach */
export const mixTail = (p: Pick<Project, 'buses' | 'tracks'>): number => Math.max(...BUS_IDS.map((id) => (busAudible(p, id) ? busFxTail(busOf(p, id).fx) : 0)));
/** Wird der Bus gebraucht (Send einer Spur mit Ton) oder ist er verstellt? */
export const busInUse = (p: Pick<Project, 'buses' | 'tracks'>, id: BusId): boolean => !!p.buses?.[id] || p.tracks.some((t) => hasAudio(t) && sendGainOf(t, id) > 0);

/* ---------------------------------------------------------------- Mute / Solo */

/** Hat die Spur überhaupt Ton? (Grafik-Spuren nicht) */
export const hasAudio = (t: Track) => t.kind === 'audio' || t.kind === 'video';

export function anySolo(p: Pick<Project, 'tracks'>): boolean {
  return p.tracks.some((t) => hasAudio(t) && t.solo);
}

export function trackAudible(p: Pick<Project, 'tracks'>, t: Track): boolean {
  if (!hasAudio(t) || t.muted) return false;
  return !anySolo(p) || t.solo;
}

/** Trägt die Spur eine Pegelautomation? */
export const isAutomated = (t: Pick<Track, 'gainKeyframes'>): boolean => !!t.gainKeyframes?.length;

/** Pegel der Spur an einem Frame der Sequenz: Automation, sonst der feste Spur-Gain (ohne Mute/Solo) */
export function trackGainAt(t: Pick<Track, 'gain' | 'gainKeyframes'>, frame: number): number {
  return clampTrackGain(evalKeyframes(t.gainKeyframes, frame, t.gain));
}

/** Linearer Gain des Spur-Gain-Knotens inkl. Mute/Solo (0 = stumm). Bei Automation nur Mute/Solo: den Verlauf trägt ein eigener Knoten. */
export function effectiveTrackGain(p: Pick<Project, 'tracks'>, t: Track): number {
  return trackAudible(p, t) ? (isAutomated(t) ? 1 : clampTrackGain(t.gain)) : 0;
}

export const masterGainOf = (p: Pick<Project, 'master'>) => clampTrackGain(p.master?.gain ?? 1);

/** Alle Werte, die ein Kanalzug der DSP-Kette braucht – für Live und Offline gleich. */
export interface ChannelMix {
  pan: number;
  eq: TrackEq;
  /** Spur-Gain inkl. Mute/Solo */
  gain: number;
  /** fehlt = neutral */
  compressor?: TrackCompressor;
  /** fehlt = keine */
  sends?: Track['sends'];
}
export function channelMixOf(p: Pick<Project, 'tracks'>, t: Track): ChannelMix {
  return { pan: clampPan(t.pan), eq: normalizeEq(t.eq), gain: effectiveTrackGain(p, t), compressor: compactCompressor(t.compressor), sends: normalizeSends(t.sends) };
}

/* ------------------------------------------------------------------- Fader */

// Stützpunkte (Position 0..1 → dB), dazwischen linear: feine Auflösung im Arbeitsbereich um 0 dB
const FADER_POINTS: [number, number][] = [
  [0.04, -60],
  [0.2, -30],
  [0.45, -12],
  [0.7, 0],
  [1, FADER_MAX_DB],
];

export function faderToDb(pos: number): number {
  const p = clamp(pos, 0, 1);
  if (p <= 0.005) return -Infinity;
  if (p < FADER_POINTS[0][0]) return -60 - ((FADER_POINTS[0][0] - p) / FADER_POINTS[0][0]) * 40;
  for (let i = 1; i < FADER_POINTS.length; i++) {
    const [p1, d1] = FADER_POINTS[i];
    const [p0, d0] = FADER_POINTS[i - 1];
    if (p <= p1) return d0 + ((p - p0) / (p1 - p0)) * (d1 - d0);
  }
  return FADER_MAX_DB;
}

export function dbToFader(db: number): number {
  if (!Number.isFinite(db) || db <= SILENCE_DB) return 0;
  if (db < -60) return Math.max(0, FADER_POINTS[0][0] * (1 - (-60 - db) / 40));
  for (let i = 1; i < FADER_POINTS.length; i++) {
    const [p1, d1] = FADER_POINTS[i];
    const [p0, d0] = FADER_POINTS[i - 1];
    if (db <= d1) return p0 + ((db - d0) / (d1 - d0)) * (p1 - p0);
  }
  return 1;
}

/* ----------------------------------------------------------------- Metering */

/** Spitzen- und RMS-Pegel (linear) eines Zeitbereichs-Blocks. */
export function peakRms(buf: ArrayLike<number>): { peak: number; rms: number } {
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i];
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
    sum += v * v;
  }
  return { peak, rms: buf.length ? Math.sqrt(sum / buf.length) : 0 };
}

/** Ab diesem Spitzenpegel gilt das Signal als übersteuert (≈ 0 dBFS). */
export const CLIP_LEVEL = 0.999;
export const METER_MIN_DB = -60;
/** dBFS → Anzeigeposition 0..1 (linear in dB von -60 bis 0) */
export const meterPos = (db: number) => (Number.isFinite(db) ? clamp((db - METER_MIN_DB) / -METER_MIN_DB, 0, 1) : 0);

/** Anzeige-Ballistik: Spitze steigt sofort, fällt mit `fallDbPerS`; Hold-Marke bleibt `holdMs`. */
export interface MeterState {
  peakDb: number;
  rmsDb: number;
  holdDb: number;
  holdAge: number;
  clipped: boolean;
}
export const newMeterState = (): MeterState => ({ peakDb: -Infinity, rmsDb: -Infinity, holdDb: -Infinity, holdAge: 0, clipped: false });

export function stepMeter(s: MeterState, peakLin: number, rmsLin: number, dtMs: number, fallDbPerS = 24, holdMs = 1500): MeterState {
  const pk = linToDb(peakLin);
  const rm = linToDb(rmsLin);
  const fall = (fallDbPerS * dtMs) / 1000;
  s.peakDb = pk >= s.peakDb ? pk : Math.max(pk, s.peakDb - fall);
  s.rmsDb = rm >= s.rmsDb ? rm : Math.max(rm, s.rmsDb - fall);
  if (pk >= s.holdDb) {
    s.holdDb = pk;
    s.holdAge = 0;
  } else {
    s.holdAge += dtMs;
    if (s.holdAge > holdMs) s.holdDb = Math.max(pk, s.holdDb - fall);
  }
  if (peakLin >= CLIP_LEVEL) s.clipped = true; // bleibt bis zum Reset stehen (Clip-Hold)
  return s;
}
