/** Flüchtiger Zustand der Timeline während eines Mauszugs (Vorschau, Einrastlinie, Rahmen …). Kein Teil des Projekts. */
import { create } from 'zustand';
import type { Project } from '../../model/types';
import type { DropPlan } from '../../store/editing';

export interface TlView {
  /** Projekt, wie es nach dem Loslassen aussähe */
  sim: Project | null;
  /** gerade bewegte Clips */
  moving: ReadonlySet<string>;
  /** Einrastlinie (Frame) */
  snap: number | null;
  /** Einfügestelle bei gedrückter Strg-Taste (Frame) */
  insert: number | null;
  /** Rahmenauswahl in Inhalts-Pixeln (x ab Timeline-Anfang, y ab erster Spur) */
  marquee: { x0: number; y0: number; x1: number; y1: number; zoom?: boolean } | null;
  drop: DropPlan | null;
  /** Clip, dessen Inhalt beim Ablegen ersetzt wird (Alt) */
  replace: string | null;
  /** Ablegen erzeugt eine neue Spur: oben (Bild) oder unten */
  newTrack: 'top' | 'bottom' | null;
  /** Hinweis neben dem Mauszeiger */
  tip: { x: number; y: number; text: string } | null;
  /** Position des Rasiermessers (Frame) */
  razor: number | null;
}

export const EMPTY: ReadonlySet<string> = new Set();
export const IDLE: TlView = { sim: null, moving: EMPTY, snap: null, insert: null, marquee: null, drop: null, replace: null, newTrack: null, tip: null, razor: null };
export const useTlView = create<TlView>()(() => ({ ...IDLE }));
export const setView = (p: Partial<TlView>) => useTlView.setState(p);
export const resetView = () => useTlView.setState(IDLE);
