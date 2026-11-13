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

  test('keeps every piece of a long text, in order, however often it is read', () => {
    const out      = new TextSink();
    const expected = [];

    for (let i = 0; i < 100_000; i++) {
      // Now and then a piece longer than a chunk.
      const piece = ((i % 10_000) === 5) ? 'x'.repeat(5000 + i) : String(i);

      out.emit(SpanKind.INTEGER, piece);
      out.newline(' ');
      expected.push(piece, '\n ');

      if ((i % 30_000) === 0) {
        expect(out.text).toBe(expected.join(''));
      }
    }

    expect(out.text).toBe(expected.join(''));
    expect(out.text).toBe(expected.join(''));
  });

  test('throws a runtime error for a piece that would make the text longer than a string can be, appending none of it', () => {
    StringUtil._testing_withMaxLength(10, () => {
      const out     = new TextSink();
      const tooLong =
        'Cannot write the value: its text would be more than 10 UTF-16 code units.';

      out.emit(SpanKind.STRING, '"abcdef"');
      out.newline('');
      out.emit(SpanKind.INTEGER, '1');
      expect(out.text).toBe('"abcdef"\n1');
      expect(() => out.emit(SpanKind.INTEGER, '2')).toThrow(tooLong);
      expect(() => out.newline('')).toThrow(tooLong);
      expect(out.text).toBe('"abcdef"\n1');
    });
  });

  test('throws a runtime error for a piece that would make a text of many chunks too long, appending none of it', () => {
    StringUtil._testing_withMaxLength(100_000, () => {
      const out     = new TextSink();
      const tooLong =
        'Cannot write the value: its text would be more than 100000 UTF-16 code units.';
      const pieces  = ['x'.repeat(30_000)];

      out.emit(SpanKind.STRING, pieces[0]);
      for (let i = 0; i < 9_999; i++) {
        out.emit(SpanKind.INTEGER, '1234567');
        pieces.push('1234567');
      }

      expect(out.text.length).toBe(99_993);
      expect(() => out.emit(SpanKind.INTEGER, '12345678')).toThrow(tooLong);
      expect(() => out.newline('1234567')).toThrow(tooLong);
      expect(() => out.emit(SpanKind.STRING, 'y'.repeat(20_000)))
        .toThrow(tooLong);

      out.emit(SpanKind.INTEGER, '1234567');
      pieces.push('1234567');
      expect(out.text).toBe(pieces.join(''));
      expect(() => out.emit(SpanKind.INTEGER, '1')).toThrow(tooLong);
    });
  });
});

describe('TextSink.emitLines()', () => {
  /**
   * Writes text in lines and groups the piece-by-piece way, as the reference
   * that `emitLines()` is checked against.
   *
   * @param {TextSink} out Where to write.
   * @param {string} text The text.
   * @param {number} lineLength The line length.
   * @param {number} groupLength The group length.
   * @param {string} indentation The indentation.
   */
  function referenceLines(out, text, lineLength, groupLength, indentation) {
    for (let line = 0; line < text.length; line += lineLength) {
      out.newline(indentation);
      const lineText = text.slice(line, line + lineLength);
      for (let g = 0; g < lineText.length; g += groupLength) {
        if (g !== 0) {
          out.emit(SpanKind.WHITESPACE, ' ');
        }
        out.emit(SpanKind.BYTES, lineText.slice(g, g + groupLength));
      }
    }
  }

  /**
   * Makes text of a given length from a repeated unit.
   *
   * @param {string} unit The unit.
   * @param {number} length The length.
   * @returns {string} The text.
   */
  const textOf = (unit, length) =>
    unit.repeat(Math.ceil(length / unit.length)).slice(0, length);

  // Lengths around a line, and around the 64 Ki characters of a slice.
  test.each`
  length         | lineLength | groupLength | indentation
  ${0}           | ${64}      | ${8}        | ${'  '}
  ${1}           | ${64}      | ${8}        | ${'  '}
  ${7}           | ${64}      | ${8}        | ${''}
  ${8}           | ${64}      | ${8}        | ${'  '}
  ${9}           | ${64}      | ${8}        | ${'  '}
  ${63}          | ${64}      | ${8}        | ${'      '}
  ${64}          | ${64}      | ${8}        | ${'  '}
  ${65}          | ${64}      | ${8}        | ${'  '}
  ${300}         | ${48}      | ${48}       | ${'  '}
  ${(2 ** 16) - 1} | ${64}    | ${8}        | ${'  '}
  ${2 ** 16}     | ${64}      | ${8}        | ${'  '}
  ${(2 ** 16) + 1} | ${64}    | ${8}        | ${'  '}
  ${200_001}     | ${64}      | ${8}        | ${'    '}
  ${200_001}     | ${48}      | ${48}       | ${'  '}
  `('writes what newline, emit, and a space between groups would: $length in lines of $lineLength, groups of $groupLength', ({ length, lineLength, groupLength, indentation }) => {
    const text     = textOf('0123456789abcdef', length);
    const out      = new TextSink();
    const expected = new TextSink();

    out.emit(SpanKind.DELIMITER, '[');
    out.emitLines(SpanKind.BYTES, text, lineLength, groupLength, indentation);
    out.newline('');
    expected.emit(SpanKind.DELIMITER, '[');
    referenceLines(expected, text, lineLength, groupLength, indentation);
    expected.newline('');
    expect(out.text).toBe(expected.text);
  });

  test.each`
  what                          | text                         | indentation
  ${'text outside ASCII'}       | ${textOf('ab\u00e9\u{1f600}', 1000)} | ${'  '}
  ${'indentation outside ASCII'} | ${textOf('abcd', 1000)}      | ${'\u00a0'}
  ${'indentation longer than a slice'} | ${textOf('abcd', 1000)} | ${' '.repeat(70_000)}
  `('writes the same for $what', ({ text, indentation }) => {
    const out      = new TextSink();
    const expected = new TextSink();

    out.emitLines(SpanKind.BYTES, text, 64, 8, indentation);
    referenceLines(expected, text, 64, 8, indentation);
    expect(out.text).toBe(expected.text);
  });

  test('throws a runtime error for lines that would make the text longer than a string can be, appending none of them', () => {
    StringUtil._testing_withMaxLength(10, () => {
      const out = new TextSink();

      out.emitLines(SpanKind.BYTES, 'abcdefgh', 64, 8, '');
      expect(out.text).toBe('\nabcdefgh');
      expect(() => out.emitLines(SpanKind.BYTES, 'ab', 64, 8, '')).toThrow(
        'Cannot write the value: its text would be more than 10 UTF-16 code units.');
      expect(out.text).toBe('\nabcdefgh');
    });
  });
});
