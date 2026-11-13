import { FabrivalArgumentError } from '@this/error';
import { SpanKind } from '@this/output';

describe('SpanKind', () => {
  test('has the eighteen kinds, each named, frozen, and unique', () => {
    const names = SpanKind.ALL.map((k) => k.name);

    expect(names).toStrictEqual([
      'punctuation', 'delimiter', 'key', 'string', 'integer', 'float',
      'boolean', 'null', 'keyword', 'type', 'bytes', 'symbol', 'whitespace',
      'indent', 'rightMargin', 'border', 'prefix', 'continuation'
    ]);
    expect(new Set(SpanKind.ALL).size).toBe(18);
    expect(SpanKind.ALL.every((k) => Object.isFrozen(k))).toBe(true);
    expect(Object.isFrozen(SpanKind.ALL)).toBe(true);
  });

  test('finds a kind by name, and throws an argument error for an unknown one', () => {
    expect(SpanKind.forName('string')).toBe(SpanKind.STRING);
    expect(SpanKind.forName('whitespace')).toBe(SpanKind.WHITESPACE);
    expect(() => SpanKind.forName('florp')).toThrow(FabrivalArgumentError);
    expect(() => SpanKind.forName('florp'))
      .toThrow('Unknown span kind: `florp`.');
  });

  test('cannot be constructed outside the class', () => {
    expect(() => new SpanKind('extra')).toThrow(FabrivalArgumentError);
  });
});
