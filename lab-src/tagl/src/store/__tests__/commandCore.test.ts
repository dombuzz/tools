import { describe, expect, it } from 'vitest';
import { CommandError, CommandRegistry, keyString, normalizeKey, validateParams } from '../commandCore';

const ev = (key: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });

describe('validateParams', () => {
  const schema = { delta: { type: 'integer', min: -100, max: 100 }, mode: { type: 'string', oneOf: ['a', 'b'], optional: true }, on: { type: 'boolean', optional: true } } as const;
  it('akzeptiert gültige Eingaben und lässt Optionales weg', () => {
    expect(validateParams(schema, { delta: 5 })).toEqual({ delta: 5 });
    expect(validateParams(schema, { delta: -3, mode: 'b', on: false })).toEqual({ delta: -3, mode: 'b', on: false });
  });
  it('lehnt fehlende, falsche, ausserhalb liegende und unbekannte Parameter ab', () => {
    const bad = (v: unknown) => () => validateParams(schema, v);
    expect(bad({})).toThrow(/fehlt/);
    expect(bad({ delta: 1.5 })).toThrow(/ganzzahlig/);
    expect(bad({ delta: '1' })).toThrow(/Zahl/);
    expect(bad({ delta: NaN })).toThrow(/Zahl/);
    expect(bad({ delta: 999 })).toThrow(/grösser/);
    expect(bad({ delta: 1, mode: 'z' })).toThrow(/eines von/);
    expect(bad({ delta: 1, extra: 1 })).toThrow(/Unbekannter/);
    expect(bad([1])).toThrow(/Objekt/);
  });
  it('ohne Schema: nur leere Parameter', () => {
    expect(validateParams(undefined, undefined)).toEqual({});
    expect(() => validateParams(undefined, { x: 1 })).toThrow(CommandError);
  });
});

describe('CommandRegistry', () => {
  const make = () => {
    const calls: unknown[] = [];
    const r = new CommandRegistry();
    r.register({ id: 'test.add', label: 'Add', group: 'T', params: { n: { type: 'integer' } }, key: 'Alt+→', run: (p: { n: number }) => (calls.push(p.n), p.n + 1) });
    let on = false;
    r.register({ id: 'test.gated', label: 'Gated', group: 'T', enabled: () => on, run: () => 'ran' });
    return { r, calls, enable: () => (on = true) };
  };
  it('führt aus, validiert und meldet unbekannte/gesperrte Befehle', () => {
    const { r, calls, enable } = make();
    expect(r.run('test.add', { n: 2 })).toBe(3);
    expect(calls).toEqual([2]);
    expect(() => r.run('nix')).toThrow(/Unbekannter/);
    expect(() => r.run('test.add', { n: 'x' })).toThrow(CommandError);
    expect(() => r.run('test.gated')).toThrow(/nicht verfügbar/);
    enable();
    expect(r.run('test.gated')).toBe('ran');
  });
  it('exec liefert JSON-Ergebnisse statt Ausnahmen', () => {
    const { r } = make();
    expect(r.exec('test.add', { n: 1 })).toEqual({ ok: true, result: 2 });
    expect(r.exec('nix')).toMatchObject({ ok: false, code: 'unknown' });
    expect(r.exec('test.add', {})).toMatchObject({ ok: false, code: 'invalid' });
    expect(r.exec('test.gated')).toMatchObject({ ok: false, code: 'disabled' });
  });
  it('doppelte ID wird abgelehnt; list beschreibt alles', () => {
    const { r } = make();
    expect(() => r.register({ id: 'test.add', label: '', group: '', run: () => 0 })).toThrow(/bereits/);
    expect(r.list().map((c) => c.id)).toEqual(['test.add', 'test.gated']);
    expect(r.list()[0]).toMatchObject({ key: 'Alt+→', params: { n: { type: 'integer' } }, enabled: true });
  });
  it('Kürzel-Zuordnung: normalisiert und eindeutig', () => {
    const { r } = make();
    expect(normalizeKey('Alt+→')).toBe('alt+→');
    expect(normalizeKey('Strg+Umschalt+Z')).toBe('strg+umschalt+z');
    expect(normalizeKey('Cmd+z')).toBe('strg+z');
    expect(r.byKey(keyString(ev('ArrowRight', { altKey: true })))).toBeUndefined();
    expect(r.byKey(keyString(ev('→', { altKey: true })))?.id).toBe('test.add');
  });
  it('keyString: Strg/Cmd gleich, Umschalt bei Buchstaben, Leertaste, +/_ ohne Umschalt', () => {
    expect(keyString(ev('z', { ctrlKey: true, shiftKey: true }))).toBe('strg+umschalt+z');
    expect(keyString(ev('Z', { metaKey: true, shiftKey: true }))).toBe('strg+umschalt+z');
    expect(keyString(ev(' '))).toBe('Leertaste');
    expect(keyString(ev('+', { shiftKey: true }))).toBe('+');
    expect(keyString(ev('ArrowLeft', { shiftKey: true }))).toBe('umschalt+ArrowLeft');
  });
});
