import { FlanArgError } from '@this/error';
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
      .toThrow(FlanArgError);
    expect(() => new TextPassSink(() => null, { batchLength: 3 }))
      .toThrow(FlanArgError);
    expect(() => new TextPassSink(() => null, { batchLength: 4.5 }))
      .toThrow(FlanArgError);
    expect(() => new TextPassSink(() => null, { florp: 1 }))
      .toThrow(FlanArgError);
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

  test('passes on a batch once there is enough text for it, and the rest when it is flushed or ends', () => {
    const { out, writes } = logged({ batchLength: 10 });

    out.emit(SpanKind.INT, '1234');
    out.emit(SpanKind.INT, '56789');
    expect(writes).toStrictEqual([]);

    // This piece is in both the batch which it fills and the next.
    out.emit(SpanKind.INT, 'abc');
    expect(writes).toStrictEqual(['123456789a']);

    out.newline('  ');
    expect(writes).toStrictEqual(['123456789a']);

    out.flush();
    expect(writes).toStrictEqual(['123456789a', 'bc\n  ']);

    // Nothing is held, so a flush or the end passes on nothing more.
    out.flush();
    out.end();
    expect(writes).toStrictEqual(['123456789a', 'bc\n  ']);
  });

  test('passes on batches of the batch length, of the whole text in order', () => {
    const { out, writes } = logged({ batchLength: 7 });
    const whole           = new TextSink();

    writeSample(out);
    writeSample(whole);
    out.end();

    expect(writes.join('')).toBe(whole.text);
    expect(writes.every((w) => w.length <= 7)).toBe(true);
    expect(writes.slice(0, -1).every((w) => w.length === 7)).toBe(true);
  });

  test('lays out a long text in lines 1,024 lines at a time', () => {
    const { out, writes } = logged();
    const whole           = new TextSink();
    const text            = 'x'.repeat(500_000);

    out.emitLines(SpanKind.BLOB, text, 64, 8, '  ');
    whole.emitLines(SpanKind.BLOB, text, 64, 8, '  ');
    out.end();

    expect(writes.join('')).toBe(whole.text);
    expect(writes.length).toBeGreaterThan(5);
    expect(writes.every((w) => w.length <= TextPassSink.BATCH_LENGTH))
      .toBe(true);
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
