import { FabrivalArgumentError } from '@this/error';
import { SpanKind, TextPassSink, TextSink } from '@this/output';
import { StringUtil } from '@this/util';

/**
 * Makes a sink over a log of what it passes on.
 *
 * @param {object} [options] The sink's options.
 * @returns {{ out: TextPassSink, writes: Array<string> }} The sink and its
 *   log.
 */
function logged(options = {}) {
  const writes = [];
  const out    = new TextPassSink((text) => writes.push(text), options);

  return { out, writes };
}

/**
 * Makes the same calls on a sink: a short value, with line ends, an
 * indentation, and laid-out lines.
 *
 * @param {object} out The sink.
 */
function writeSample(out) {
  out.emit(SpanKind.DELIMITER, '{');
  out.newline('  ');
  out.emit(SpanKind.KEY, 'abc');
  out.emit(SpanKind.PUNCTUATION, ':');
  out.emit(SpanKind.WHITESPACE, ' ');
  out.emit(SpanKind.STRING, '"some text"');
  out.emit(SpanKind.PUNCTUATION, ',');
  out.newline('  ');
  out.emit(SpanKind.KEY, 'b');
  out.emit(SpanKind.PUNCTUATION, ':');
  out.emit(SpanKind.KEYWORD, '#0x[');
  out.emitLines(SpanKind.BLOB, '0123456789abcdef'.repeat(9), 64, 8, '    ');
  out.newline('  ');
  out.emit(SpanKind.DELIMITER, ']');
  out.newline('');
  out.emit(SpanKind.DELIMITER, '}');
}

describe('TextPassSink', () => {
  test('checks its arguments', () => {
    expect(() => new TextPassSink(() => null, null))
      .toThrow(FabrivalArgumentError);
    expect(() => new TextPassSink(() => null, { batchLength: 0 }))
      .toThrow(FabrivalArgumentError);
    expect(() => new TextPassSink(() => null, { batchLength: 1.5 }))
      .toThrow(FabrivalArgumentError);
    expect(() => new TextPassSink(() => null, { florp: 1 }))
      .toThrow(FabrivalArgumentError);
    expect(TextPassSink.BATCH_LENGTH).toBe(65536);
  });

  test('passes on the text `TextSink` collects for the same calls', () => {
    const { out, writes } = logged();
    const whole           = new TextSink();

    writeSample(out);
    writeSample(whole);
    out.end();

    expect(writes.join('')).toBe(whole.text);
    // It all fits in one batch, which goes on at the end.
    expect(writes.length).toBe(1);
  });

  test('passes on nothing until a batch is full, or until it ends or is flushed', () => {
    const { out, writes } = logged({ batchLength: 10 });

    out.emit(SpanKind.INT, '1234');
    out.emit(SpanKind.INT, '5678');
    expect(writes).toStrictEqual([]);

    // This piece would make the batch longer than 10: the batch goes on,
    // and the piece starts the next.
    out.emit(SpanKind.INT, '9ab');
    expect(writes).toStrictEqual(['12345678']);

    out.newline('  ');
    expect(writes).toStrictEqual(['12345678']);

    out.flush();
    expect(writes).toStrictEqual(['12345678', '9ab\n  ']);

    // Nothing is held, so a flush or the end passes on nothing more.
    out.flush();
    out.end();
    expect(writes).toStrictEqual(['12345678', '9ab\n  ']);
  });

  test('passes on a piece as long as a batch by itself, after the batch before it', () => {
    const { out, writes } = logged({ batchLength: 4 });

    out.emit(SpanKind.INT, 'ab');
    out.emit(SpanKind.STRING, '"long"');
    out.emit(SpanKind.INT, 'cd');
    out.emit(SpanKind.INT, 'efgh');
    out.end();

    expect(writes).toStrictEqual(['ab', '"long"', 'cd', 'efgh']);
  });

  test('passes on batches no longer than the batch length, of the whole text in order', () => {
    const { out, writes } = logged({ batchLength: 7 });
    const whole           = new TextSink();

    writeSample(out);
    writeSample(whole);
    out.end();

    // The pieces longer than a batch go on by themselves: the string, and
    // the laid-out lines, which are one slice.
    const lines = new TextSink();

    lines.emitLines(SpanKind.BLOB, '0123456789abcdef'.repeat(9), 64, 8, '    ');

    expect(writes.join('')).toBe(whole.text);
    expect(writes.filter((w) => w.length > 7))
      .toStrictEqual(['"some text"', lines.text]);
  });

  test('lays out a long text in lines 1,024 lines at a time', () => {
    const { out, writes } = logged();
    const whole           = new TextSink();
    const text            = 'x'.repeat(500_000);

    out.emitLines(SpanKind.BLOB, text, 64, 8, '  ');
    whole.emitLines(SpanKind.BLOB, text, 64, 8, '  ');
    out.end();

    expect(writes.join('')).toBe(whole.text);
    // Each run of 1,024 lines is a piece of its own, longer than a batch.
    expect(writes.length).toBeGreaterThan(5);
    expect(writes.every((w) => w.length < 100_000)).toBe(true);
  });

  test('passes on text longer than a string can be, in batches no longer than that', () => {
    StringUtil._testing_withMaxLength(10, () => {
      const { out, writes } = logged();
      const whole           = [];

      for (let i = 0; i < 20; i++) {
        out.emit(SpanKind.INT, String(i));
        out.emit(SpanKind.PUNCTUATION, ',');
        whole.push(String(i), ',');
      }
      out.end();

      expect(writes.join('')).toBe(whole.join(''));
      expect(writes.every((w) => w.length <= 10)).toBe(true);
    });
  });
});
