import { SpanKind, TextSink } from '@this/output';

describe('TextSink', () => {
  test('starts empty', () => {
    expect(new TextSink().text).toBe('');
  });

  test('appends text, ignoring kinds', () => {
    const out = new TextSink();

    out.emit(SpanKind.DELIMITER, '[');
    out.emit(SpanKind.INTEGER, '1');
    out.emit(SpanKind.PUNCTUATION, ',');
    out.emit(SpanKind.WHITESPACE, ' ');
    out.emit(SpanKind.STRING, '"a"');
    out.emit(SpanKind.DELIMITER, ']');
    expect(out.text).toBe('[1, "a"]');
  });

  test('writes a line end and the next line\'s indentation', () => {
    const out = new TextSink();

    out.emit(SpanKind.DELIMITER, '{');
    out.newline('  ');
    out.emit(SpanKind.KEY, 'a');
    out.newline('');
    out.emit(SpanKind.DELIMITER, '}');
    expect(out.text).toBe('{\n  a\n}');
  });
});
