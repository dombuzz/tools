import { describe, expect, it } from 'vitest';
import { captionIssues } from '../captions';

describe('captionIssues', () => {
  it('meldet nichts bei unauffälligem Untertitel', () => {
    expect(captionIssues('Guten Tag\nzusammen', 75, 25)).toEqual([]);
  });
  it('erkennt zu schnell, zu lang, zu viele Zeilen, zu kurz', () => {
    const k = (t: string, f: number) => captionIssues(t, f, 25).map((i) => i.kind);
    expect(k('x'.repeat(40), 25)).toContain('cps');
    expect(k('a'.repeat(50), 250)).toEqual(['lineLength']);
    expect(k('a\nb\nc', 250)).toEqual(['lines']);
    expect(k('Hallo', 10)).toEqual(['short']);
  });
  it('ignoriert leeren Text', () => {
    expect(captionIssues('  \n ', 1, 25)).toEqual([]);
  });
});
