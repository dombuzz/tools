/**
 * Regler des Spur-Pegels, gemeinsam für Mixer und Spurkopf. Ohne Automation ändert er den festen Pegel. Mit Automation zeigt er den
 * Pegel am Playhead: im Stillstand setzt er dort einen Keyframe, während der Wiedergabe schreibt er den Verlauf mit, solange man
 * ihn hält (ein Undo-Schritt).
 */
import { useEffect, useRef, useState } from 'react';
import { audioPlayer } from '../engine/audioPlayer';
import { engine } from '../engine/playback';
import { isAutomated, trackGainAt } from '../model/audioMix';
import type { RidePoint } from '../model/automation';
import type { Track } from '../model/types';
import { setTrackGain, writeTrackRide } from '../store/actions';
import { useTransport } from '../store/transportStore';
import { useUI } from '../store/uiStore';

const now = () => useTransport.getState().frame;

export function useTrackLevel(track: Track) {
  const auto = isAutomated(track);
  const live = useTransport((s) => (auto ? trackGainAt(track, s.frame) : track.gain));
  /** Wert des gehaltenen Reglers beim Mitschreiben */
  const [held, setHeld] = useState<number | null>(null);
  const ride = useRef<RidePoint[] | null>(null);

  const release = useRef(() => {
    const r = ride.current;
    ride.current = null;
    if (!r) return;
    setHeld(null);
    audioPlayer.hold(track.id, null);
    if (!r.length) return;
    writeTrackRide(track.id, [...r, { t: Math.max(now(), r[r.length - 1].t), v: r[r.length - 1].v }]);
  });
  useEffect(() => release.current, []); // Bedienfeld mitten im Zug geschlossen

  return {
    auto,
    gain: held ?? live,
    grab: () => {
      if (auto && !track.locked && engine.playing) ride.current ??= [];
    },
    change: (g: number) => {
      const r = ride.current;
      if (!r) return setTrackGain(track.id, g);
      const f = now();
      // Schleife: der Playhead ist zurückgesprungen, den bisherigen Durchgang festhalten
      if (r.length && f < r[r.length - 1].t) {
        writeTrackRide(track.id, r);
        r.length = 0;
      }
      r.push({ t: f, v: g });
      setHeld(g);
      audioPlayer.hold(track.id, g);
    },
    release: () => release.current(),
  };
}

/** Zeigt die Timeline die Automation dieser Spur? */
export const useAutoLine = (track: Track): boolean => useUI((s) => s.autoLines[track.id] ?? isAutomated(track));
export const showAutoLine = (track: Track, on: boolean) => useUI.setState({ autoLines: { ...useUI.getState().autoLines, [track.id]: on } });
