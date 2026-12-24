/**
 * Laufzeit-Registry der Medien (File/Blob-URLs, Thumbnails, Wellenform-Peaks).
 * Das Projektmodell enthält nur Asset-Metadaten; die echten Dateien leben hier und sind nach dem
 * Laden einer Projektdatei zunächst "offline", bis sie per Relink wieder verknüpft werden.
 */
import { create } from 'zustand';
import type { ImageSource } from './compositor';
import type { Asset, AssetKind } from '../model/types';
import { newId } from '../model/ids';
import { computePeaks, type Peaks } from './waveform';

export interface AssetRuntime {
  file: File;
  url: string;
  thumb?: string;
  image?: HTMLImageElement;
  peaks?: Peaks;
  peaksState?: 'pending' | 'done' | 'failed';
}

const runtime = new Map<string, AssetRuntime>();

/** Zähler, der sich bei Registry-Änderungen erhöht -> UI/Engine reagieren darauf. */
export const useRuntimeVersion = create<{ v: number; bump: () => void }>()((set, get) => ({
  v: 0,
  bump: () => set({ v: get().v + 1 }),
}));

export const getRuntime = (assetId: string) => runtime.get(assetId);
export const isOnline = (assetId: string) => runtime.has(assetId);

const EXT: Record<string, AssetKind> = {
  mp4: 'video', m4v: 'video', mov: 'video', webm: 'video', mkv: 'video', ogv: 'video',
  mp3: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', ogg: 'audio', oga: 'audio', flac: 'audio', opus: 'audio',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', svg: 'image', gif: 'image', avif: 'image',
};

export function detectKind(file: File): AssetKind | null {
  if (file.type.startsWith('video/')) return 'video';
  if (file.type.startsWith('audio/')) return 'audio';
  if (file.type.startsWith('image/')) return 'image';
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXT[ext] ?? null;
}

function loadMedia(kind: 'video' | 'audio', url: string): Promise<HTMLVideoElement | HTMLAudioElement> {
  return new Promise((resolve, reject) => {
    const el = document.createElement(kind === 'video' ? 'video' : 'audio');
    el.preload = 'metadata';
    el.muted = true;
    const timer = setTimeout(() => reject(new Error('Zeitüberschreitung beim Lesen der Metadaten')), 12000);
    el.onloadedmetadata = () => {
      clearTimeout(timer);
      resolve(el);
    };
    el.onerror = () => {
      clearTimeout(timer);
      reject(new Error('Format wird vom Browser nicht unterstützt'));
    };
    el.src = url;
  });
}

function seekTo(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => resolve();
    v.addEventListener('seeked', done, { once: true });
    setTimeout(done, 3000);
    v.currentTime = t;
  });
}

async function videoThumb(v: HTMLVideoElement): Promise<string | undefined> {
  try {
    await seekTo(v, Math.min(0.1, (v.duration || 0) / 2));
    const w = 160;
    const h = Math.max(1, Math.round((w * v.videoHeight) / v.videoWidth));
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    cv.getContext('2d')!.drawImage(v, 0, 0, w, h);
    return cv.toDataURL('image/jpeg', 0.7);
  } catch {
    return undefined;
  }
}

const isSvg = (f: File) => f.type === 'image/svg+xml' || /\.svg$/i.test(f.name);

async function loadImage(url: string, file: File): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error('Bild konnte nicht gelesen werden'));
    });
  }
  if (isSvg(file)) {
    // Ein SVG ohne width/height nimmt WebGL nicht an, die Ebene bliebe schwarz
    img.width = img.naturalWidth || 1280;
    img.height = img.naturalHeight || 720;
  }
  return img;
}

/** Bild eines Mediums für den Compositor (Vorschau und Export) */
export function imageSource(asset: Asset | undefined, assetId: string): ImageSource | null {
  const rt = getRuntime(assetId);
  if (!rt?.image) return null;
  return { src: rt.image, w: asset?.width || rt.image.naturalWidth || 1280, h: asset?.height || rt.image.naturalHeight || 720, vector: isSvg(rt.file) };
}

/** Hat das Video eine Tonspur? undefined, wenn nicht feststellbar. */
async function probeHasAudio(file: File): Promise<boolean | undefined> {
  try {
    const mb = await import('mediabunny');
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    try {
      const work = input.getPrimaryAudioTrack().then((t) => t !== null);
      return await Promise.race([work, new Promise<undefined>((r) => setTimeout(() => r(undefined), 4000))]);
    } finally {
      input.dispose();
    }
  } catch {
    return undefined;
  }
}

/** Nachträglich feststellen, ob ein (verknüpftes) Medium Ton hat; undefined, wenn unbekannt */
export const probeAudio = async (assetId: string): Promise<boolean | undefined> => {
  const rt = runtime.get(assetId);
  return rt ? probeHasAudio(rt.file) : undefined;
};

/** Bildrate eines Videos über die Paketzeiten (mediabunny); undefined, wenn nicht lesbar oder zu langsam. */
async function probeFps(file: File): Promise<number | undefined> {
  try {
    const mb = await import('mediabunny');
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    try {
      const work = (async () => {
        const track = await input.getPrimaryVideoTrack();
        if (!track) return undefined;
        const st = await track.computePacketStats(150);
        return Number.isFinite(st.averagePacketRate) && st.averagePacketRate > 0 ? st.averagePacketRate : undefined;
      })();
      return await Promise.race([work, new Promise<undefined>((r) => setTimeout(() => r(undefined), 4000))]);
    } finally {
      input.dispose();
    }
  } catch {
    return undefined;
  }
}

export async function importFile(file: File): Promise<Asset | null> {
  const kind = detectKind(file);
  if (!kind) return null;
  const url = URL.createObjectURL(file);
  try {
    const asset: Asset = { id: newId('asset'), name: file.name, kind, size: file.size, lastModified: file.lastModified };
    const rt: AssetRuntime = { file, url };
    if (kind === 'image') {
      const img = await loadImage(url, file);
      asset.width = img.naturalWidth || 1280; // SVG ohne intrinsische Grösse
      asset.height = img.naturalHeight || 720;
      rt.image = img;
      rt.thumb = url;
    } else {
      const el = await loadMedia(kind, url);
      asset.duration = Number.isFinite(el.duration) ? el.duration : 0;
      if (el instanceof HTMLVideoElement) {
        asset.width = el.videoWidth;
        asset.height = el.videoHeight;
        rt.thumb = await videoThumb(el);
        [asset.fps, asset.audio] = await Promise.all([probeFps(file), probeHasAudio(file)]);
      }
      el.removeAttribute('src');
      el.load();
    }
    runtime.set(asset.id, rt);
    useRuntimeVersion.getState().bump();
    return asset;
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

/** Berechnet Wellenform-Peaks im Hintergrund (nur Audio/Video, begrenzt auf handhabbare Dateigrössen). */
export async function ensurePeaks(assetId: string) {
  const rt = runtime.get(assetId);
  if (!rt || rt.peaks || rt.peaksState === 'pending') return;
  rt.peaksState = 'pending';
  try {
    rt.peaks = await computePeaks(assetId, rt.file);
    rt.peaksState = 'done';
  } catch {
    rt.peaksState = 'failed';
  }
  useRuntimeVersion.getState().bump();
}

/** Verknüpft fehlende Assets anhand von Name + Grösse neu. Gibt die wiederhergestellten Asset-IDs zurück. */
export async function relinkAssets(assets: Asset[], files: File[]): Promise<string[]> {
  const restored: string[] = [];
  for (const a of assets) {
    const f = files.find((x) => x.name === a.name && x.size === a.size) ?? files.find((x) => x.name === a.name);
    if (!f) continue;
    const url = URL.createObjectURL(f);
    const rt: AssetRuntime = { file: f, url };
    if (a.kind === 'image') {
      try {
        rt.image = await loadImage(url, f);
        rt.thumb = url;
      } catch {
        URL.revokeObjectURL(url);
        continue;
      }
    } else if (a.kind === 'video') {
      try {
        const el = (await loadMedia('video', url)) as HTMLVideoElement;
        rt.thumb = await videoThumb(el);
        el.removeAttribute('src');
        el.load();
      } catch {
        /* Thumbnail ist optional */
      }
    }
    runtime.set(a.id, rt);
    restored.push(a.id);
  }
  if (restored.length) useRuntimeVersion.getState().bump();
  for (const id of restored) if (runtime.get(id)!.file.type !== 'image') void ensurePeaks(id);
  return restored;
}

export function clearRuntime() {
  for (const rt of runtime.values()) URL.revokeObjectURL(rt.url);
  runtime.clear();
  useRuntimeVersion.getState().bump();
}
