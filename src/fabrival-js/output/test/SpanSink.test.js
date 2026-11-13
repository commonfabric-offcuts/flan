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

  test('throws an argument error for a piece with a newline in it', () => {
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

describe('SpanSink.emitLines()', () => {
  /**
   * Writes text in lines and groups the piece-by-piece way, as the reference
   * that `emitLines()` is checked against.
   *
   * @param {SpanSink} out Where to write.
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

  test.each`
  length | lineLength | groupLength | indentation
  ${0}   | ${64}      | ${8}        | ${'  '}
  ${1}   | ${64}      | ${8}        | ${'  '}
  ${8}   | ${64}      | ${8}        | ${''}
  ${9}   | ${64}      | ${8}        | ${'    '}
  ${64}  | ${64}      | ${8}        | ${'  '}
  ${65}  | ${64}      | ${8}        | ${'  '}
  ${200} | ${48}      | ${48}       | ${'  '}
  `('makes the spans newline, emit, and a space between groups would: $length in lines of $lineLength, groups of $groupLength', ({ length, lineLength, groupLength, indentation }) => {
    const text     = 'abcdefghij'.repeat(25).slice(0, length);
    const out      = new SpanSink();
    const expected = new SpanSink();

    out.emitLines(SpanKind.BYTES, text, lineLength, groupLength, indentation);
    referenceLines(expected, text, lineLength, groupLength, indentation);
    expect(kindsOf(out.spans)).toStrictEqual(kindsOf(expected.spans));
  });
});
