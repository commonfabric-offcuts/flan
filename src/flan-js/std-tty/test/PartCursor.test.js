import { SpanKind } from '@this/output';
import { Style } from '@this/std-tty';

import { LinePart } from '#p/LinePart';
import { PartCursor } from '#p/PartCursor';

const part   = (text) => new LinePart(SpanKind.STRING, Style.EMPTY, text);
const textOf = (parts) => parts.map((p) => p.text);

describe('PartCursor', () => {
  test('takes at least one cell from a room of two columns', () => {
    const parts  = [part('字字'), part('ab')];
    const cursor = new PartCursor(parts, 6);

    expect(textOf(cursor.take(2))).toStrictEqual(['字']);
    expect(cursor.columns).toBe(4);
    expect(textOf(cursor.take(3))).toStrictEqual(['字', 'a']);
    expect(cursor.columns).toBe(1);
    expect(textOf(cursor.takeAll()).join('')).toBe('b');
    expect(cursor.columns).toBe(0);
  });

  test.each`
    name               | text
    ${'mixed'}         | ${'a字é\u{1F1FA}\u{1F1F8}b'.repeat(5_000)}
    ${'printable ASCII'} | ${'abc def~'.repeat(5_000)}
  `('walks a long $name part a piece at a time, keeping no cells', ({ text }) => {
    // A part keeps its text and column count, not a cell per grapheme
    // cluster, so a long part costs memory in proportion to its text. The
    // cursor walks the cells as it cuts, a room's worth at a time (and cuts
    // printable ASCII by count).
    const long   = part(text);
    const cursor = new PartCursor([long], long.columns);
    const pieces = [];

    expect(long).not.toHaveProperty('cells');

    while (cursor.columns > 0) {
      const taken = cursor.take(9);
      const cols  = taken.reduce((sum, p) => sum + p.columns, 0);

      expect(cols).toBeLessThanOrEqual(9);
      expect(cols).toBeGreaterThan(0);
      pieces.push(...textOf(taken));
    }

    expect(pieces.join('')).toBe(text);
  });
});
