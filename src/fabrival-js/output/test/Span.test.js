import { FabrivalArgumentError } from '@this/error';
import { Span, SpanKind } from '@this/output';

describe('Span', () => {
  test('holds its kind and text, frozen', () => {
    const span = new Span(SpanKind.STRING, '"x"');

    expect(span.kind).toBe(SpanKind.STRING);
    expect(span.text).toBe('"x"');
    expect(Object.isFrozen(span)).toBe(true);
  });

  test('allows a newline only as a whitespace span of its own', () => {
    expect(new Span(SpanKind.WHITESPACE, '\n').text).toBe('\n');
    expect(() => new Span(SpanKind.STRING, '"a\nb"'))
      .toThrow('A span of kind `string` cannot hold a newline.');
    expect(() => new Span(SpanKind.WHITESPACE, '\n  '))
      .toThrow('A newline must be a whitespace span of its own.');
    expect(() => new Span(SpanKind.INDENT, '\n'))
      .toThrow('A span of kind `indent` cannot hold a newline.');
  });

  test('throws an argument error for a bad kind or text', () => {
    // @ts-expect-error: a string for a `SpanKind`, on purpose
    expect(() => new Span('string', 'x')).toThrow(FabrivalArgumentError);
    // @ts-expect-error: a number for a string, on purpose
    expect(() => new Span(SpanKind.STRING, 1)).toThrow(FabrivalArgumentError);
  });

  test('joins text', () => {
    const spans = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.INT, '1'),
      new Span(SpanKind.PUNCTUATION, ']')
    ];

    expect(Span.textOf(spans)).toBe('[1]');
    expect(Span.textOf([])).toBe('');
  });
});
