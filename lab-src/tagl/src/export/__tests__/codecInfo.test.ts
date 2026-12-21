import { describe, expect, it } from 'vitest';
import { describeCodecs, exportHint, pickAudioCodec } from '../codecInfo';

describe('Audio-Codec-Wahl', () => {
  it('MP4: AAC bevorzugt, sonst Opus, sonst nichts', () => {
    expect(pickAudioCodec('mp4', { aac: true, opus: true })).toBe('aac');
    expect(pickAudioCodec('mp4', { aac: false, opus: true })).toBe('opus');
    expect(pickAudioCodec('mp4', { aac: false, opus: false })).toBeNull();
  });
  it('WebM: nur Opus', () => {
    expect(pickAudioCodec('webm', { aac: true, opus: false })).toBeNull();
    expect(pickAudioCodec('webm', { aac: true, opus: true })).toBe('opus');
  });
});

describe('Hinweistext', () => {
  it('MP4 mit AAC: kein Hinweis', () => {
    expect(exportHint('mp4', { aac: true, opus: true })).toBeNull();
  });
  it('MP4 + Opus: deutscher Hinweis und WebM-Angebot', () => {
    const h = exportHint('mp4', { aac: false, opus: true })!;
    expect(h.kind).toBe('opusInMp4');
    expect(h.suggestWebm).toBe(true);
    expect(h.text).toMatch(/Opus/);
    expect(h.text).toMatch(/Player/);
  });
  it('WebM mit Opus: kein Hinweis; ohne Encoder: Hinweis ohne WebM-Angebot', () => {
    expect(exportHint('webm', { aac: false, opus: true })).toBeNull();
    const h = exportHint('webm', { aac: false, opus: false })!;
    expect(h.kind).toBe('noAudioCodec');
    expect(h.suggestWebm).toBe(false);
  });
});

describe('Codec-Anzeige', () => {
  it('beschreibt geschriebene Codecs', () => {
    const base = { videoCodecString: 'avc1.640028', audioCodecString: 'opus' };
    expect(describeCodecs({ container: 'mp4', video: 'avc', audio: 'opus', ...base })).toBe('MP4 · H.264 + Opus');
    expect(describeCodecs({ container: 'webm', video: 'vp9', audio: null, ...base, audioCodecString: null })).toBe('WebM · VP9 + kein Ton');
  });
});
