import { create } from 'zustand';

/** Hochfrequenter Zustand (Playhead) getrennt vom Projektzustand, damit nicht jede Frame-Änderung die Timeline neu rendert. */
interface TransportState {
  frame: number;
  playing: boolean;
  loop: boolean;
  masterVolume: number;
  /** Wiedergabegeschwindigkeit (J/K/L): -4, -2, -1 rückwärts · 1, 2, 4 vorwärts. Nur relevant, solange `playing`. */
  rate: number;
  /** Timeline folgt dem Playhead während der Wiedergabe */
  follow: boolean;
  /** Playhead wird gerade mit der Maus gezogen (Scrubbing) */
  scrubbing: boolean;
  /** Beim Scrubben kurze Tonschnipsel abspielen (sonst stumm) */
  scrubAudio: boolean;
  setFrame: (f: number) => void;
  setPlaying: (p: boolean) => void;
  setRate: (r: number) => void;
  toggleLoop: () => void;
  toggleFollow: () => void;
  toggleScrubAudio: () => void;
  setScrubbing: (s: boolean) => void;
  setMasterVolume: (v: number) => void;
}

export const SHUTTLE_RATES = [1, 2, 4];

export const useTransport = create<TransportState>()((set, get) => ({
  frame: 0,
  playing: false,
  loop: false,
  masterVolume: 1,
  rate: 1,
  follow: true,
  scrubbing: false,
  scrubAudio: false,
  setFrame: (frame) => set({ frame }),
  setPlaying: (playing) => set(playing ? { playing } : { playing, rate: 1 }),
  setRate: (rate) => set({ rate }),
  toggleLoop: () => set({ loop: !get().loop }),
  toggleFollow: () => set({ follow: !get().follow }),
  toggleScrubAudio: () => set({ scrubAudio: !get().scrubAudio }),
  setScrubbing: (scrubbing) => set({ scrubbing }),
  setMasterVolume: (masterVolume) => set({ masterVolume }),
}));
