import type { ExportBackend } from './types';
import { engine } from '../engine/playback';
import { audioGraph } from '../engine/audio';
import { audioPlayer } from '../engine/audioPlayer';
import { projectDuration } from '../model/ops';
import { titleOf } from '../model/tabs';
import { useTransport } from '../store/transportStore';

const MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
];

const pickMime = () => MIME_CANDIDATES.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m));

/**
 * Echtzeit-Export: das Preview-Canvas wird per captureStream aufgezeichnet, der Ton kommt aus dem
 * Master-Bus (MediaStreamDestination). Dauer des Exports = Dauer der Timeline.
 * Grenzen: Qualität/Frame-Pacing hängen von der Rechenleistung ab (verpasste Frames sind möglich),
 * der Tab muss im Vordergrund bleiben, Ausgabe ist WebM (bzw. MP4 in neueren Chromium-Versionen).
 */
export const mediaRecorderBackend: ExportBackend = {
  id: 'mediarecorder',
  label: 'Echtzeit-Aufnahme (MediaRecorder)',
  description: 'Funktioniert sofort in Chromium/Firefox. Dauer = Länge der Timeline; Tab im Vordergrund lassen.',
  implemented: true,
  isSupported: () => typeof MediaRecorder !== 'undefined' && !!pickMime() && 'captureStream' in HTMLCanvasElement.prototype,

  async run({ project, options, onProgress, signal }) {
    const from = options.range?.a ?? 0;
    const to = options.range?.b ?? projectDuration(project);
    const duration = to - from;
    if (duration <= 0) throw new Error('Die Timeline ist leer');
    const mime = pickMime()!;
    const transport = useTransport.getState();
    const wasLoop = transport.loop;
    if (wasLoop) transport.toggleLoop();
    engine.pause();
    engine.seek(from);
    engine.renderNow();
    await audioPlayer.cue(project, [from]); // erster Ton liegt bereit, die Aufnahme beginnt ohne Leerlauf

    const video = engine.captureCanvasStream(project.fps).getVideoTracks();
    const audio = audioGraph.exportStream.getAudioTracks();
    const rec = new MediaRecorder(new MediaStream([...video, ...audio]), {
      mimeType: mime,
      videoBitsPerSecond: options.videoBitsPerSecond,
    });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise<void>((res) => (rec.onstop = () => res()));

    audioGraph.setMonitor(false); // kein Mithören während der Aufnahme
    rec.start(250);
    engine.play(1, { from, to });

    try {
      await new Promise<void>((resolve, reject) => {
        const unsub = useTransport.subscribe((s) => {
          onProgress(Math.max(0, Math.min(1, (s.frame - from) / duration)));
          if (!s.playing) {
            unsub();
            signal.removeEventListener('abort', onAbort);
            resolve();
          }
        });
        const onAbort = () => {
          unsub();
          engine.pause();
          reject(new DOMException('Export abgebrochen', 'AbortError'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
      await new Promise((r) => setTimeout(r, 400)); // letzte Frames/Audio auslaufen lassen
    } finally {
      if (rec.state !== 'inactive') rec.stop();
      await stopped;
      engine.endCapture();
      audioGraph.setMonitor(true);
      if (wasLoop) useTransport.getState().toggleLoop();
    }
    onProgress(1);
    const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
    const base = (titleOf(project) || 'export').replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'export';
    return { blob: new Blob(chunks, { type: mime.split(';')[0] }), filename: `${base}.${ext}` };
  },
};
