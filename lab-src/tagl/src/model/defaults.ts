import { DEFAULT_CAPTION_STYLE } from './captions';
import type {
  LowerThirdContent,
  LowerThirdTemplateId,
  Project,
  TextContent,
  Track,
  TrackKind,
  Transform,
} from './types';
import { normalizeLowerThird } from './lowerThird';
import { newId } from './ids';

export const FPS_OPTIONS = [24, 25, 30, 50, 60];
export const RESOLUTIONS = [
  { label: '1920 × 1080 (16:9)', width: 1920, height: 1080 },
  { label: '1280 × 720 (16:9)', width: 1280, height: 720 },
  { label: '3840 × 2160 (16:9, UHD)', width: 3840, height: 2160 },
  { label: '1080 × 1920 (9:16, vertikal)', width: 1080, height: 1920 },
  { label: '1080 × 1080 (1:1)', width: 1080, height: 1080 },
];

export const DEFAULT_TRANSFORM: Transform = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
export const IMAGE_DEFAULT_SECONDS = 5;
export const GENERATOR_DEFAULT_SECONDS = 4;

export const FONT_FAMILIES = [
  { label: 'System', value: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
  { label: 'Arial', value: 'Arial, Helvetica, sans-serif' },
  { label: 'Georgia (Serif)', value: 'Georgia, "Times New Roman", serif' },
  { label: 'Impact', value: 'Impact, "Arial Black", sans-serif' },
  { label: 'Monospace', value: '"Courier New", monospace' },
];

export function makeTrack(kind: TrackKind, name: string): Track {
  const t: Track = { id: newId('trk'), kind, name, muted: false, locked: false, solo: false, gain: 1, pan: 0, eq: { lowGainDb: 0, midGainDb: 0, highGainDb: 0 } };
  if (kind === 'caption') t.caption = { ...DEFAULT_CAPTION_STYLE };
  return t;
}

export function createProject(opts: { name?: string; width?: number; height?: number; fps?: number } = {}): Project {
  const id = newId('seq');
  return {
    version: 1,
    id: newId('prj'),
    name: opts.name ?? 'Unbenanntes Projekt',
    width: opts.width ?? 1920,
    height: opts.height ?? 1080,
    fps: opts.fps ?? 25,
    assets: {},
    tracks: [
      makeTrack('graphic', 'Grafik 1'),
      makeTrack('video', 'Video 1'),
      makeTrack('audio', 'Audio 1'),
      makeTrack('audio', 'Audio 2'),
    ],
    clips: {},
    sequences: [{ id, name: 'Sequenz 1' }],
    activeSequenceId: id,
  };
}

export function makeTextContent(): TextContent {
  return {
    text: 'Titel',
    fontFamily: FONT_FAMILIES[0].value,
    fontSize: 96,
    color: '#ffffff',
    bold: true,
    align: 'center',
    background: null,
    bgOpacity: 0.6,
    padding: 24,
  };
}

export const LOWER_THIRD_PRESETS: Record<
  LowerThirdTemplateId,
  { label: string; description: string; content: LowerThirdContent }
> = {
  bar: {
    label: 'Klassisch',
    description: 'Balken mit Akzentkante, Wisch-Einblendung',
    content: normalizeLowerThird({ template: 'bar', title: 'Name Nachname', subtitle: 'Funktion / Ort', accent: '#ff4d4f', bgColor: '#0f1116', bgOpacity: 0.88, titleSize: 54 }),
  },
  minimal: {
    label: 'Minimal',
    description: 'Text mit wachsender Linie, ohne Fläche',
    content: normalizeLowerThird({ template: 'minimal', title: 'Name Nachname', subtitle: 'Funktion / Ort', accent: '#ffffff', bgColor: '#000000', bgOpacity: 0, titleSize: 56 }),
  },
  box: {
    label: 'Box',
    description: 'Farbige Titelbox über dunkler Untertitelbox',
    content: normalizeLowerThird({ template: 'box', title: 'Name Nachname', subtitle: 'Funktion / Ort', accent: '#2f6df6', bgColor: '#101827', bgOpacity: 0.92, titleSize: 52 }),
  },
  callout: {
    label: 'Callout',
    description: 'Sprechblase mit Zeiger, Pop-Einblendung',
    content: normalizeLowerThird({ template: 'callout', title: 'Wichtiger Hinweis', subtitle: '', accent: '#ffcc00', bgColor: '#ffffff', bgOpacity: 1, titleSize: 44, textColor: '#111111' }),
  },
};

export const makeLowerThird = (t: LowerThirdTemplateId): LowerThirdContent => ({ ...LOWER_THIRD_PRESETS[t].content });

/** Nächstliegende unterstützte Bildrate (z. B. 29.97 → 30, 23.976 → 24); null, wenn nichts passt (Toleranz 4 %). */
export function nearestFps(fps: number): number | null {
  if (!Number.isFinite(fps) || fps <= 0) return null;
  let best: number | null = null;
  for (const f of FPS_OPTIONS) if (Math.abs(f - fps) / f <= 0.04 && (best === null || Math.abs(f - fps) < Math.abs(best - fps))) best = f;
  return best;
}

/** Projekteinstellungen passend zum ersten Video: Bildrate, bei Hochformat/Quadrat die Auflösung. Pure Funktion. */
export function settingsForFirstVideo(info: { fps?: number; width?: number; height?: number }): { fps?: number; width?: number; height?: number } {
  const out: { fps?: number; width?: number; height?: number } = {};
  const f = info.fps ? nearestFps(info.fps) : null;
  if (f) out.fps = f;
  const { width: w, height: h } = info;
  if (w && h) {
    const ar = w / h;
    if (ar < 0.8) Object.assign(out, { width: 1080, height: 1920 });
    else if (ar >= 0.9 && ar <= 1.1) Object.assign(out, { width: 1080, height: 1080 });
    else if (w >= 3000) Object.assign(out, { width: 3840, height: 2160 });
  }
  return out;
}
