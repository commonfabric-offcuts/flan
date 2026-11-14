import { SpanKind, Style } from '@this/output';

import { LinePart } from '#p/LinePart';
import { PartCursor } from '#p/PartCursor';

const part   = (text) => new LinePart(SpanKind.STRING, Style.EMPTY, text);
const textOf = (parts) => parts.map((p) => p.text);

describe('PartCursor', () => {
  test('takes one cell when none fits the room, so that wrapping progresses', () => {
    const parts  = [part('字字'), part('ab')];
    const cursor = new PartCursor(parts, 6);

    expect(textOf(cursor.take(1))).toStrictEqual(['字']);
    expect(cursor.columns).toBe(4);
    expect(textOf(cursor.take(0))).toStrictEqual(['字']);
    expect(cursor.columns).toBe(2);
    expect(textOf(cursor.takeAll()).join('')).toBe('ab');
    expect(cursor.columns).toBe(0);
  });
});
