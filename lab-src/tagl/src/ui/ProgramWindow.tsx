/**
 * Inhalt des eigenen Programmfensters (store/programWindow.ts): nur das Bild, bei Mausbewegung eine Leiste mit Wiedergabe,
 * Timecode und Vollbild. Gehört zum selben React-Baum, sein DOM liegt im Dokument des anderen Fensters.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { engine } from '../engine/playback';
import { titleOf } from '../model/tabs';
import { framesToTimecode } from '../model/timecode';
import { toggleProgramFullscreen, useProgramWindow } from '../store/programWindow';
import { useProject } from '../store/projectStore';
import { bindShortcuts } from '../store/shortcuts';
import { useTransport } from '../store/transportStore';
import { Icon } from './Icon';

const CSS = `
html, body { margin: 0; height: 100%; overflow: hidden; background: #000; color: #fff; font: 14px/1.3 system-ui, sans-serif; user-select: none; }
canvas { position: absolute; inset: 0; margin: auto; display: block; }
.idle { cursor: none; }
.view { position: absolute; inset: 0; }
.bar { position: absolute; inset: auto 0 0; display: flex; gap: 14px; align-items: center; justify-content: center; padding: 34px 16px 14px; background: linear-gradient(transparent, rgba(0,0,0,.7)); transition: opacity .2s; }
.view.quiet .bar, .view.quiet .note { opacity: 0; pointer-events: none; }
.bar button { display: inline-flex; border: 0; border-radius: 8px; padding: 9px; background: rgba(255,255,255,.14); color: #fff; cursor: pointer; }
.bar button:hover { background: rgba(255,255,255,.28); }
.bar span { font: 16px ui-monospace, monospace; min-width: 118px; text-align: center; }
.note { position: absolute; top: 18px; left: 50%; transform: translateX(-50%); max-width: 90%; padding: 8px 14px; border-radius: 8px; background: rgba(20,22,30,.86); text-align: center; transition: opacity .3s; }
`;

export function ProgramWindow() {
  const win = useProgramWindow((s) => s.win);
  return win && createPortal(<Screen win={win} />, win.document.body);
}

function Timecode() {
  const frame = useTransport((s) => s.frame);
  const fps = useProject((s) => s.project.fps);
  return <span>{framesToTimecode(frame, fps)}</span>;
}

function Screen({ win }: { win: Window }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const playing = useTransport((s) => s.playing);
  const full = useProgramWindow((s) => s.full);
  const name = useProject((s) => titleOf(s.project));
  const [quiet, setQuiet] = useState(false);

  useEffect(() => void (win.document.title = `Programm: ${name}`), [win, name]);
  useEffect(() => bindShortcuts(win), [win]);

  // Bild: nach jedem Zeichnen der Vorschau in Gerätepixeln dieses Fensters übernehmen
  useEffect(() => {
    const el = canvas.current!;
    const g = el.getContext('2d', { alpha: false })!;
    let last: HTMLCanvasElement | null = null;
    const size = () => {
      const p = useProject.getState().project;
      const r = win.devicePixelRatio || 1;
      const k = Math.min(win.innerWidth / p.width, win.innerHeight / p.height) * r;
      return { w: Math.max(1, Math.round(p.width * k)), h: Math.max(1, Math.round(p.height * k)), r };
    };
    const draw = (src: HTMLCanvasElement) => {
      last = src;
      const { w, h, r } = size();
      if (el.width !== w || el.height !== h) {
        el.width = w;
        el.height = h;
        el.style.width = `${w / r}px`;
        el.style.height = `${h / r}px`;
      }
      g.imageSmoothingQuality = useTransport.getState().playing ? 'low' : 'high';
      g.drawImage(src, 0, 0, w, h);
    };
    const remove = engine.addMirror({ width: () => size().w, draw });
    const redraw = () => last && draw(last);
    win.addEventListener('resize', redraw);
    return () => {
      remove();
      win.removeEventListener('resize', redraw);
    };
  }, [win]);

  // Leiste und Mauszeiger verschwinden nach kurzer Ruhe
  useEffect(() => {
    let t = 0;
    const wake = (ms = 2200) => {
      setQuiet(false);
      window.clearTimeout(t);
      t = window.setTimeout(() => setQuiet(true), ms);
    };
    const move = () => wake();
    wake(7000); // nach dem Öffnen länger, damit der Hinweis gelesen werden kann
    win.addEventListener('pointermove', move);
    return () => {
      window.clearTimeout(t);
      win.removeEventListener('pointermove', move);
    };
  }, [win]);

  // Während der Wiedergabe soll der Bildschirm nicht abdunkeln
  useEffect(() => {
    if (!playing) return;
    let lock: WakeLockSentinel | null = null;
    let off = false;
    win.navigator.wakeLock?.request('screen').then((l) => (off ? void l.release() : (lock = l)), () => {});
    return () => {
      off = true;
      void lock?.release();
    };
  }, [win, playing]);

  return (
    <div className={`view${quiet ? ' quiet' : ''}${quiet && full ? ' idle' : ''}`} onDoubleClick={(e) => !(e.target as HTMLElement).closest('button') && toggleProgramFullscreen()}>
      <style>{CSS}</style>
      <canvas ref={canvas} />
      {!full && <div className="note">Fenster auf den gewünschten Monitor ziehen<br />Vollbild: Doppelklick oder F</div>}
      <div className="bar">
        <button title="Wiedergabe/Stopp (Leertaste)" onClick={() => engine.toggle()}><Icon name={playing ? 'pause' : 'play'} size={20} /></button>
        {!quiet && <Timecode />}
        <button title={full ? 'Vollbild verlassen (Esc)' : 'Vollbild (F oder Doppelklick)'} onClick={() => toggleProgramFullscreen()}><Icon name="fit" size={20} /></button>
      </div>
    </div>
  );
}
