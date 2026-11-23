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
});
