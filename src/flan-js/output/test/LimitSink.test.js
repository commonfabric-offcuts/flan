import { FlanArgError } from '@this/error';
import { LimitSink, SpanKind, SpanSink, TextSink } from '@this/output';

/** @type {object} What the breakers here throw. */
const BROKEN = Object.freeze({ isBroken: true });

/** Function that is a breaker. */
const breaker = () => {
  throw BROKEN;
};

/**
 * Has text written through a `LimitSink`, and ended.
 *
 * @param {number} limit The limit.
 * @param {(sink: *) => void} write Function that writes the text.
 * @returns {{ text: string, broke: boolean }} The text which was passed on, and
 *   whether the breaker was called.
 */
const limited = (limit, write) => {
  const out   = new TextSink();
  const sink  = new LimitSink(out, limit, breaker);
  let   broke = false;

  try {
    write(sink);
    sink.end();
  } catch (e) {
    if (e !== BROKEN) {
      throw e;
    }
    broke = true;
  }

  return { text: out.text, broke };
};

/**
 * Writes a text with every kind of call: `ab: 12`, two lines of digits, and
 * `]` on a line of its own.
 *
 * @param {*} sink The sink.
 */
const writeSample = (sink) => {
  sink.emit(SpanKind.KEY, 'ab');
  sink.emit(SpanKind.PUNCTUATION, ':');
  sink.emit(SpanKind.WHITESPACE, ' ');
  sink.emit(SpanKind.INT, '12');
  sink.emitLines(SpanKind.BLOB, '00112233445566', 8, 4, '  ');
  sink.newline('');
  sink.emit(SpanKind.DELIMITER, ']');
};

/** @type {string} The text of {@link writeSample}. */
const SAMPLE = 'ab: 12\n  0011 2233\n  4455 66\n]';

describe('LimitSink', () => {
  test('passes on a text no longer than the limit just as it is', () => {
    for (const limit of [SAMPLE.length, SAMPLE.length + 1, 1000]) {
      const direct  = new SpanSink();
      const through = new SpanSink();
      const sink    = new LimitSink(through, limit, breaker);

      writeSample(direct);
      writeSample(sink);
      sink.end();
      expect(through.spans).toStrictEqual(direct.spans);
    }
  });

  test('calls the breaker with whole pieces passed on, and no whitespace at the end', () => {
    const wholes = ['', 'ab', 'ab:', 'ab: 12', 'ab: 12\n  0011',
      'ab: 12\n  0011 2233', 'ab: 12\n  0011 2233\n  4455',
      'ab: 12\n  0011 2233\n  4455 66'];

    for (let limit = 1; limit < SAMPLE.length; limit++) {
      expect(limited(limit, writeSample)).toStrictEqual({
        text: wholes.findLast((t) => t.length <= limit), broke: true
      });
    }
  });

  test('counts code points', () => {
    const write = (sink) => {
      sink.emit(SpanKind.STRING, '"\u{1f600}\u{1f601}"');
      sink.emit(SpanKind.PUNCTUATION, ',');
    };

    expect(limited(5, write).broke).toBe(false);
    expect(limited(4, write))
      .toStrictEqual({ text: '"\u{1f600}\u{1f601}"', broke: true });
    expect(limited(3, write)).toStrictEqual({ text: '', broke: true });
  });

  test('counts whitespace at the end of a text, and passes it on at the end', () => {
    const write = (sink) => {
      sink.emit(SpanKind.INT, '1');
      sink.newline('  ');
    };

    expect(limited(4, write)).toStrictEqual({ text: '1\n  ', broke: false });
    expect(limited(3, write)).toStrictEqual({ text: '1', broke: true });
  });

  test('passes on nothing for laid-out lines of an empty text', () => {
    expect(limited(1, (sink) => sink.emitLines(SpanKind.BLOB, '', 8, 4, '  ')))
      .toStrictEqual({ text: '', broke: false });
  });

  test('has whether anything has been passed on', () => {
    const sink = new LimitSink(new TextSink(), 2, breaker);

    expect(sink.isEmpty).toBe(true);
    expect(() => sink.emit(SpanKind.INT, '123')).toThrow();
    expect(sink.isEmpty).toBe(true);
    sink.emit(SpanKind.INT, '12');
    expect(sink.isEmpty).toBe(false);
  });

  test('checks its arguments', () => {
    const out = new TextSink();

    expect(() => new LimitSink(/** @type {*} */ (null), 1, breaker))
      .toThrow(FlanArgError);
    expect(() => new LimitSink(out, 0, breaker)).toThrow(FlanArgError);
    expect(() => new LimitSink(out, Infinity, breaker)).toThrow(FlanArgError);
    expect(() => new LimitSink(out, 1, /** @type {*} */ (null)))
      .toThrow(FlanArgError);
  });
});
