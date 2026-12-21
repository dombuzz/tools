import { describe, expect, it } from 'vitest';
import { nearestFps, settingsForFirstVideo } from '../defaults';

describe('Projekt nach erstem Video', () => {
  it('rundet Bildraten auf unterstützte Werte', () => {
    expect(nearestFps(29.97)).toBe(30);
    expect(nearestFps(23.976)).toBe(24);
    expect(nearestFps(59.94)).toBe(60);
    expect(nearestFps(25)).toBe(25);
    expect(nearestFps(50.0)).toBe(50);
    expect(nearestFps(12)).toBeNull();
    expect(nearestFps(NaN)).toBeNull();
  });
  it('wählt Hochformat, Quadrat, UHD und HD', () => {
    expect(settingsForFirstVideo({ fps: 30, width: 1080, height: 1920 })).toEqual({ fps: 30, width: 1080, height: 1920 });
    expect(settingsForFirstVideo({ width: 1000, height: 1000 })).toEqual({ width: 1080, height: 1080 });
    expect(settingsForFirstVideo({ width: 3840, height: 2160, fps: 25 })).toEqual({ fps: 25, width: 3840, height: 2160 });
    // 720p-Material bleibt im 1080p-Projekt (Ausgabeformat nicht heimlich verkleinern)
    expect(settingsForFirstVideo({ width: 1280, height: 720 })).toEqual({});
    expect(settingsForFirstVideo({ width: 1920, height: 1080, fps: 25 })).toEqual({ fps: 25 });
  });
});
