import { Span, SpanKind, SpanSink } from '@this/output';

const kindsOf = (spans) => spans.map((s) => `${s.kind.name}:${s.text}`);

describe('SpanSink', () => {
  test('starts empty', () => {
    const spans = new SpanSink().spans;

    expect(spans).toStrictEqual([]);
    expect(Object.isFrozen(spans)).toBe(true);
  });

  test('makes a span of each piece, with its kind', () => {
    const out = new SpanSink();

    out.emit(SpanKind.DELIMITER, '[');
    out.emit(SpanKind.INTEGER, '1');
    out.emit(SpanKind.DELIMITER, ']');

    const spans = out.spans;
    expect(Object.isFrozen(spans)).toBe(true);
    expect(spans.every((s) => s instanceof Span)).toBe(true);
    expect(kindsOf(spans))
      .toStrictEqual(['delimiter:[', 'integer:1', 'delimiter:]']);
  });

  test('makes a line end a newline span, then an indentation span if any', () => {
    const out = new SpanSink();

    out.emit(SpanKind.DELIMITER, '{');
    out.newline('  ');
    out.emit(SpanKind.KEY, 'a');
    out.newline('');
    out.emit(SpanKind.DELIMITER, '}');
    expect(kindsOf(out.spans)).toStrictEqual([
      'delimiter:{', 'whitespace:\n', 'indent:  ', 'key:a', 'whitespace:\n',
      'delimiter:}'
    ]);
  });

  test('rejects a piece with a newline in it', () => {
    expect(() => new SpanSink().emit(SpanKind.STRING, 'a\nb')).toThrow();
  });

  test('keeps collecting after its spans are read', () => {
    const out = new SpanSink();

    out.emit(SpanKind.NULL, 'null');
    const first = out.spans;
    out.emit(SpanKind.NULL, 'null');
    expect(first.length).toBe(1);
    expect(out.spans.length).toBe(2);
  });
});
