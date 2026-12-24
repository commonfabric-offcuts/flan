import { FlanArgError } from '@this/error';
import { LimitSink, SpanKind, SpanSink, TextSink } from '@this/output';

/** What the breakers here throw. */
class Broken {
  /** @type {string} The limit the breaker was given. */
  limit;

  /**
   * Constructs an instance.
   *
   * @param {string} limit The limit.
   */
  constructor(limit) {
    this.limit = limit;
  }
}

/**
 * Function that is a breaker.
 *
 * @param {string} limit The limit.
 */
const breaker = (limit) => {
  throw new Broken(limit);
};

/**
 * Has text written through a `LimitSink`, and ended.
 *
 * @param {number} maxLength The limit on its length.
 * @param {(sink: *) => void} write Function that writes the text.
 * @param {number} [maxLines] The limit on its lines.
 * @returns {{ text: string, broke: ?string }} The text which was passed on, and
 *   the limit the breaker was called with, or `null` if it was not called.
 */
const limited = (maxLength, write, maxLines = Infinity) => {
  const out   = new TextSink();
  const sink  = new LimitSink(out, maxLength, maxLines, breaker);
  let   broke = null;

  try {
    write(sink);
    sink.end();
  } catch (e) {
    if (!(e instanceof Broken)) {
      throw e;
    }
    broke = e.limit;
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
      const sink    = new LimitSink(through, limit, 4, breaker);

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
        text: wholes.findLast((t) => t.length <= limit), broke: 'length'
      });
    }
  });

  test('counts code points', () => {
    const write = (sink) => {
      sink.emit(SpanKind.STRING, '"\u{1f600}\u{1f601}"');
      sink.emit(SpanKind.PUNCTUATION, ',');
    };

    expect(limited(5, write).broke).toBe(null);
    expect(limited(4, write))
      .toStrictEqual({ text: '"\u{1f600}\u{1f601}"', broke: 'length' });
    expect(limited(3, write)).toStrictEqual({ text: '', broke: 'length' });
  });

  test('counts whitespace at the end of a text, and passes it on at the end', () => {
    const write = (sink) => {
      sink.emit(SpanKind.INT, '1');
      sink.newline('  ');
    };

    expect(limited(4, write)).toStrictEqual({ text: '1\n  ', broke: null });
    expect(limited(3, write)).toStrictEqual({ text: '1', broke: 'length' });
  });

  test('passes on nothing for laid-out lines of an empty text', () => {
    expect(limited(1, (sink) => sink.emitLines(SpanKind.BLOB, '', 8, 4, '  ')))
      .toStrictEqual({ text: '', broke: null });
  });

  test('has whether anything has been passed on', () => {
    const sink = new LimitSink(new TextSink(), 2, Infinity, breaker);

    expect(sink.isEmpty).toBe(true);
    expect(() => sink.emit(SpanKind.INT, '123')).toThrow();
    expect(sink.isEmpty).toBe(true);
    sink.emit(SpanKind.INT, '12');
    expect(sink.isEmpty).toBe(false);
  });

  test('calls the breaker at a limit on lines, with whole lines passed on', () => {
    const lines = SAMPLE.split('\n');

    expect(limited(Infinity, writeSample, lines.length))
      .toStrictEqual({ text: SAMPLE, broke: null });

    for (let max = 1; max < lines.length; max++) {
      expect(limited(Infinity, writeSample, max)).toStrictEqual(
        { text: lines.slice(0, max).join('\n'), broke: 'lines' });
    }
  });

  test('calls the breaker at whichever limit comes first', () => {
    // The second line ends at 18 code points.
    expect(limited(17, writeSample, 2))
      .toStrictEqual({ text: 'ab: 12\n  0011', broke: 'length' });
    expect(limited(18, writeSample, 2))
      .toStrictEqual({ text: 'ab: 12\n  0011 2233', broke: 'lines' });
    expect(limited(30, writeSample, 2).broke).toBe('lines');
  });

  test('counts a line end at the end of a text', () => {
    const write = (sink) => {
      sink.emit(SpanKind.INT, '1');
      sink.newline('');
    };

    expect(limited(9, write, 2)).toStrictEqual({ text: '1\n', broke: null });
    expect(limited(9, write, 1)).toStrictEqual({ text: '1', broke: 'lines' });
  });

  test('checks its arguments', () => {
    const out = new TextSink();
    const bad = /** @type {*} */ (null);

    expect(() => new LimitSink(bad, 1, 1, breaker)).toThrow(FlanArgError);
    expect(() => new LimitSink(out, 1, 1, bad)).toThrow(FlanArgError);

    for (const limit of [0, -1, 1.5, bad]) {
      expect(() => new LimitSink(out, limit, 1, breaker))
        .toThrow(FlanArgError);
      expect(() => new LimitSink(out, 1, limit, breaker))
        .toThrow(FlanArgError);
    }
  });
});
