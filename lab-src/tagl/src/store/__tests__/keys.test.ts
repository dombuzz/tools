import { describe, expect, it } from 'vitest';
import { commands } from '../commands';
import { keyCandidates, keyLabel, type KeyLike } from '../keys';
import { normalizeKey } from '../commandCore';
import { TOOLS } from '../tools';

const ev = (key: string, code = '', mods = ''): KeyLike => ({ key, code, ctrlKey: mods.includes('c'), metaKey: false, altKey: mods.includes('a'), shiftKey: mods.includes('s') });
/** Welcher Befehl reagiert auf den Tastendruck? */
const hit = (key: string, code = '', mods = '') => keyCandidates(ev(key, code, mods)).map((k) => commands.byKey(k)?.id).find(Boolean) ?? null;

describe('Tastenbelegung', () => {
  it('kein Kürzel ist doppelt vergeben', () => {
    const seen = new Map<string, string>();
    for (const c of commands.list()) for (const k of [c.key, ...c.alias]) {
      if (!k) continue;
      const n = normalizeKey(k);
      expect(seen.has(n), `${k}: ${c.id} und ${seen.get(n)}`).toBe(false);
      seen.set(n, c.id);
    }
    expect(seen.size).toBeGreaterThan(110);
  });
  it('Standardbelegung von Premiere Pro (Windows)', () => {
    const want: [string, string, string, string][] = [
      ['v', 'KeyV', '', 'tool.select'], ['a', 'KeyA', '', 'tool.trackFwd'], ['A', 'KeyA', 's', 'tool.trackBack'], ['b', 'KeyB', '', 'tool.ripple'], ['n', 'KeyN', '', 'tool.roll'],
      ['r', 'KeyR', '', 'tool.stretch'], ['c', 'KeyC', '', 'tool.razor'], ['y', 'KeyY', '', 'tool.slip'], ['u', 'KeyU', '', 'tool.slide'], ['p', 'KeyP', '', 'tool.pen'],
      ['h', 'KeyH', '', 'tool.hand'], ['z', 'KeyZ', '', 'tool.zoom'], ['t', 'KeyT', '', 'tool.text'],
      ['i', 'KeyI', '', 'mark.in'], ['o', 'KeyO', '', 'mark.out'], ['x', 'KeyX', '', 'mark.clip'], ['/', 'Slash', '', 'mark.selection'], ['m', 'KeyM', '', 'marker.add'],
      ['q', 'KeyQ', '', 'seq.rippleTrimPrev'], ['w', 'KeyW', '', 'seq.rippleTrimNext'], ['Q', 'KeyQ', 's', 'seq.extendPrev'], ['e', 'KeyE', '', 'trim.extend'],
      ['k', 'KeyK', 'c', 'seq.addEdit'], ['K', 'KeyK', 'cs', 'seq.addEditAll'], ['d', 'KeyD', 'c', 'seq.videoTransition'], ['D', 'KeyD', 'cs', 'seq.audioTransition'], ['D', 'KeyD', 's', 'seq.transitions'],
      [',', 'Comma', '', 'source.insert'], ['.', 'Period', '', 'source.overwrite'], [';', 'Semicolon', '', 'seq.lift'], ["'", 'Quote', '', 'seq.extract'],
      ['v', 'KeyV', 'c', 'edit.paste'], ['V', 'KeyV', 'cs', 'edit.pasteInsert'], ['Delete', 'Delete', 's', 'edit.rippleDelete'], ['r', 'KeyR', 'c', 'clip.speed'], ['g', 'KeyG', '', 'clip.gain'],
      ['E', 'KeyE', 's', 'clip.enable'], ['l', 'KeyL', 'c', 'clip.link'], ['f', 'KeyF', '', 'seq.matchFrame'], ['s', 'KeyS', '', 'view.snapping'], ['m', 'KeyM', 'c', 'project.export'],
      ['ArrowLeft', 'ArrowLeft', 's', 'transport.back5'], ['ArrowRight', 'ArrowRight', 'c', 'trim.fwd'], ['ArrowLeft', 'ArrowLeft', 'a', 'nudge.left'],
      ['=', 'Equal', '', 'view.zoomIn'], ['-', 'Minus', '', 'view.zoomOut'], ['\\', 'Backslash', '', 'view.zoomFit'], ['+', 'Equal', 's', 'view.tracksExpand'], ['_', 'Minus', 's', 'view.tracksCollapse'],
      [' ', 'Space', '', 'transport.toggle'], [' ', 'Space', 'c', 'transport.toOut'], [' ', 'Space', 'cs', 'transport.inOut'], ['`', 'Backquote', '', 'panel.maximize'],
    ];
    for (const [key, code, mods, id] of want) expect(hit(key, code, mods), `${mods} ${key}`).toBe(id);
    for (const t of TOOLS) expect(commands.get(`tool.${t.id}`)?.key).toBe(t.key);
  });
  it('Pfeil auf heisst vorwärts, Pfeil ab zurück: anders als in Premiere, gleich wie in Tun', () => {
    const want: [string, string, string][] = [['', 'transport.nextEdit', 'transport.prevEdit'], ['s', 'transport.nextEditAny', 'transport.prevEditAny'], ['c', 'select.next', 'select.prev'], ['ca', 'seq.nextCaption', 'seq.prevCaption']];
    for (const [mods, up, down] of want) expect([hit('ArrowUp', 'ArrowUp', mods), hit('ArrowDown', 'ArrowDown', mods)], mods).toEqual([up, down]);
    expect([hit('ArrowUp', 'ArrowUp', 'a'), hit('ArrowDown', 'ArrowDown', 'a')]).toEqual(['nudge.up', 'nudge.down']); // Alt bewegt über die Spuren: bleibt
  });
  it('Schweizer und deutsche Tastatur: Umlaute, tote Tasten, AltGr', () => {
    expect(hit('ö', 'Semicolon')).toBe('seq.lift');
    expect(hit('ä', 'Quote')).toBe('seq.extract');
    expect(hit('$', 'Backslash')).toBe('view.zoomFit'); // Schweiz
    expect(hit('#', 'Backslash')).toBe('view.zoomFit'); // Deutschland
    expect(hit('Dead', 'Equal')).toBe('view.zoomIn'); // ^
    expect(hit('+', 'Digit1', 's')).toBe('view.zoomIn'); // Schweiz: Umschalt+1
    expect(hit('+', 'BracketRight')).toBe('view.zoomIn'); // Deutschland
    expect(hit('-', 'Slash')).toBe('view.zoomOut');
    expect(hit('§', 'Backquote')).toBe('panel.maximize');
    expect(hit('!', 'Digit1', 's')).toBe('panel.bin'); // Deutschland
    expect(hit('"', 'Digit2', 's')).toBe('panel.source');
    expect(hit('z', 'KeyY')).toBe('tool.zoom'); // QWERTZ: es zählt der aufgedruckte Buchstabe
    expect(hit('z', 'KeyY', 'c')).toBe('edit.undo');
    expect(hit('@', 'KeyQ', 'ca')).toBe('seq.trimPrev'); // AltGr
    expect(hit('?', 'Minus', 'cs')).toBe('edit.duplicate');
  });
  it('Anzeige der Kürzel', () => {
    expect(keyLabel('Strg+Umschalt+k')).toBe('Strg+Umschalt+K');
    expect(keyLabel('Umschalt+Delete')).toBe('Umschalt+Entf');
    expect(keyLabel('Alt+ArrowLeft')).toBe('Alt+←');
    expect(keyLabel('+')).toBe('+');
    expect(keyLabel('Alt++')).toBe('Alt++');
    expect(keyLabel(undefined)).toBe('');
  });
});
