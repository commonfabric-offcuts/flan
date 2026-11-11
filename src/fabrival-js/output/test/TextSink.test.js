import { SpanKind, TextSink } from '@this/output';
import { StringUtil } from '@this/util';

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

  test('refuses text longer than a string can be, when it is asked for', () => {
    StringUtil._testing_withMaxLength(10, () => {
      const out     = new TextSink();
      const tooLong =
        'Cannot write the value: its text would be more than 10 UTF-16 code units.';

      out.emit(SpanKind.STRING, '"abcdef"');
      out.newline('');
      out.emit(SpanKind.INTEGER, '1');
      expect(out.text).toBe('"abcdef"\n1');
      out.emit(SpanKind.INTEGER, '2');
      expect(() => out.text).toThrow(tooLong);
    });
  });
});
