/**
 * Pegelanzeigen (Mixer und Summe neben der Timeline). Eine gemeinsame rAF-Schleife schreibt direkt in die DOM-Elemente
 * (kein React-Rendering pro Frame); sie ruht, solange nichts spielt und alles ausgeklungen ist.
 */
import { useCallback, useEffect } from 'react';
import { meters } from '../engine/meters';
import { meterPos } from '../model/audioMix';
import { useTransport } from '../store/transportStore';

interface MeterEls {
  id: string;
  fill: [HTMLElement, HTMLElement];
  peak: [HTMLElement, HTMLElement];
  clip: HTMLElement;
  val: HTMLElement;
  cache: { fl: string; fr: string; pl: string; pr: string; clip: boolean; val: string };
}
const registry = new Set<MeterEls>();
/** Anzeigen der Pegelminderung */
const reductions = new Set<{ id: string; bar: HTMLElement; val: HTMLElement; text: string }>();
/** Vollausschlag der Pegelminderung (dB) */
const REDUCTION_MAX = 20;

/** Wie viel der Kompressor einer Spur gerade wegnimmt: Zahl und Balken von rechts */
export function ReductionView({ id }: { id: string }) {
  const ref = useCallback(
    (root: HTMLSpanElement | null) => {
      if (!root) return;
      const els = { id, bar: root.querySelector<HTMLElement>('i')!, val: root.querySelector<HTMLElement>('b')!, text: '' };
      reductions.add(els);
      return () => void reductions.delete(els);
    },
    [id],
  );
  return <span className="gr" ref={ref}><b /><i /></span>;
}

export function MeterView({ id }: { id: string }) {
  const ref = useCallback(
    (root: HTMLDivElement | null) => {
      if (!root) return;
      const q = (s: string) => root.querySelector<HTMLElement>(s)!;
      const els: MeterEls = {
        id,
        fill: [q('.mf-l'), q('.mf-r')],
        peak: [q('.mp-l'), q('.mp-r')],
        clip: q('.mclip'),
        val: q('.mval'),
        cache: { fl: '', fr: '', pl: '', pr: '', clip: false, val: '' },
      };
      registry.add(els);
      return () => void registry.delete(els);
    },
    [id],
  );
  return (
    <div className="meter-wrap" ref={ref}>
      <button className="mclip" title="Übersteuerung (0 dBFS) – Klick zum Zurücksetzen" onClick={() => { meters.resetClip(id); paint(); }} />
      <div className="meter">
        <div className="mbar"><div className="mfill mf-l" /><div className="mpeak mp-l" /></div>
        <div className="mbar"><div className="mfill mf-r" /><div className="mpeak mp-r" /></div>
      </div>
      <span className="mval" title="Spitzen-Haltewert (dBFS)">-∞</span>
    </div>
  );
}

function paint() {
  for (const els of reductions) {
    const r = meters.get(els.id).reduction;
    const text = r === null ? '' : r < -0.05 ? `−${(-r).toFixed(1)}` : '0.0';
    if (text === els.text) continue;
    els.val.textContent = els.text = text;
    els.bar.style.transform = `scaleX(${Math.min(1, -(r ?? 0) / REDUCTION_MAX)})`;
  }
  for (const els of registry) {
    const m = meters.get(els.id);
    const c = els.cache;
    const fl = `inset(${(1 - meterPos(m.l.rmsDb)) * 100}% 0 0 0)`;
    const fr = `inset(${(1 - meterPos(m.r.rmsDb)) * 100}% 0 0 0)`;
    const pl = `${meterPos(m.l.holdDb) * 100}%`;
    const pr = `${meterPos(m.r.holdDb) * 100}%`;
    if (fl !== c.fl) els.fill[0].style.clipPath = c.fl = fl;
    if (fr !== c.fr) els.fill[1].style.clipPath = c.fr = fr;
    if (pl !== c.pl) els.peak[0].style.bottom = c.pl = pl;
    if (pr !== c.pr) els.peak[1].style.bottom = c.pr = pr;
    const clip = m.l.clipped || m.r.clipped;
    if (clip !== c.clip) els.clip.classList.toggle('on', (c.clip = clip));
    const hold = Math.max(m.l.holdDb, m.r.holdDb);
    const val = hold > -90 ? hold.toFixed(1) : '-∞';
    if (val !== c.val) els.val.textContent = c.val = val;
  }
}

/* Angemeldete Kanäle; mehrere Anzeigen desselben Kanals werden nur einmal gemessen */
const wanted = new Map<symbol, string[]>();
let raf = 0;
let active = true;
function tick() {
  raf = requestAnimationFrame(tick);
  const t = useTransport.getState();
  if (document.hidden || !(t.playing || t.scrubbing || active)) return;
  const was = active;
  active = meters.sample([...new Set([...wanted.values()].flat())]);
  if (active || was) paint();
}

/** Kanäle messen, solange die Komponente sichtbar ist */
export function useMeters(ids: string[]) {
  const key = ids.join();
  useEffect(() => {
    const me = Symbol();
    wanted.set(me, key.split(','));
    active = true;
    if (!raf) {
      meters.restart();
      raf = requestAnimationFrame(tick);
    }
    return () => {
      wanted.delete(me);
      if (wanted.size) return;
      cancelAnimationFrame(raf);
      raf = 0;
    };
  }, [key]);
}

const MASTER = ['master'];
const SCALE = [0, -6, -12, -18, -24, -36, -48];

/** Summenpegel rechts neben der Timeline, wie das Bedienfeld «Audiopegel» */
export function LevelMeter() {
  useMeters(MASTER);
  return (
    <div className="level-meter" aria-label="Summenpegel" title="Summenpegel vor dem Limiter (dBFS). Klick auf das oberste Feld setzt die Übersteuerungsanzeige zurück.">
      <MeterView id="master" />
      <div className="lm-scale" aria-hidden>
        {SCALE.map((db) => <span key={db} style={{ bottom: `${meterPos(db) * 100}%` }}>{db === 0 ? '0' : `−${-db}`}</span>)}
      </div>
    </div>
  );
}
