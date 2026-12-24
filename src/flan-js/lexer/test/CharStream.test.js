import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FlanArgError } from '@this/error';
import { FlanParser } from '@this/flan-parse';
import { ValueTokenizer } from '@this/fval-syntax';
import { CharStream } from '@this/lexer';
import { StringUtil } from '@this/util';
import { chunkySource } from 'flan-tester/unit/chunkySource.js';

const tokensOf = (text) => {
  const tokenizer = new ValueTokenizer(new CharStream(text));
  const result    = [];

  for (;;) {
    const token = tokenizer.next();
    result.push(token);
    if (token.kind === 'end') {
      return result;
    }
  }
};

const summarize = (tokens) => tokens.map((t) => `${t.kind}:${t.text}@${t.location.line}:${t.location.column}`);

/**
 * Makes the location `CharStream` reports outside any value.
 *
 * @param {?string} path The path.
 * @param {?number} line The line.
 * @param {?number} column The column.
 * @returns {object} The location.
 */
const locationOf = (path, line, column) =>
  ({ path, line, column, valueIndex: null });

const CORPUS = [
  '#Abc@2 [1, "a\\nb\\u{41}", 1.5e-3, -0x1F, +infinity]',
  '[#a.b@1(@x), #"q"{ k: 1 }]',
  '/* c */ #base64 [x: AAEC] // tail',
  '#0x [0102 abCD]',
  '{ "k": @sym, 10: #EpochNsec@1(1_000), a: void }',
  '"\u{1f600}" [\n  1,\n  hole * 2\n]',
  '#Unavailable@1 { reason: "error", errorKind: "network" }',
  '#0x ["a b": 01] ) #x ]'
];

describe('CharStream', () => {
  test('locates a position by code point, when asked', () => {
    const stream = new CharStream('a\u{1f600}b\nc', 'f.txt');

    expect(stream.location).toStrictEqual(locationOf('f.txt', 1, 1));
    stream.advance(3); // `a` and both halves of the emoji.
    expect(stream.position).toBe(3);
    expect(stream.location).toStrictEqual(locationOf('f.txt', 1, 3));
    stream.advance(2); // `b` and the newline.
    expect(stream.location).toStrictEqual(locationOf('f.txt', 2, 1));
    expect(stream.locationAt(1)).toStrictEqual(locationOf('f.txt', 1, 2));
    expect(Object.isFrozen(stream.locationAt(1))).toBe(true);
    expect(stream.peek()).toBe('c');
    expect(stream.atEnd).toBe(false);
    stream.advance();
    expect(stream.atEnd).toBe(true);
    expect(stream.peek()).toBe('');
  });

  test('`peekChar()` peeks at a surrogate pair whole, and at anything else alone', () => {
    const stream = new CharStream('a\u{1f600}\ud800b\udc00');

    expect(stream.peekChar()).toBe('a');
    expect(stream.peekChar(1)).toBe('\u{1f600}');
    expect(stream.peekChar(2)).toBe('\ude00');
    expect(stream.peekChar(3)).toBe('\ud800');
    expect(stream.peekChar(5)).toBe('\udc00');
    expect(stream.peekChar(6)).toBe('');
    expect(stream.position).toBe(0);
  });

  test('counts a column per code point in a long line, a pair split between chunks once, and lone halves each once', () => {
    const ascii  = 'a'.repeat(1000);
    const chunks = [
      `x${ascii}\ud800`, `b${ascii}\udc00y`, `\ud83d`, `\ude00${ascii}`
    ];
    const stream = new CharStream(chunks[Symbol.iterator]());

    // `x`, the run, and a lone high half; `b`, the run, a lone low half,
    // and `y`; a pair split between chunks; the run.
    stream.advance(chunks.join('').length);
    expect(stream.location.column).toBe(1 + 1002 + 1003 + 1 + 1000);
  });

  test('counts a newline, a carriage return, or the pair as one line break', () => {
    const stream = new CharStream('a\rb\r\nc\nd');

    stream.advance(2); // `a` and the carriage return.
    expect(stream.location).toStrictEqual(locationOf(null, 2, 1));
    stream.advance(2); // `b` and the carriage return of the pair.
    expect(stream.location).toStrictEqual(locationOf(null, 3, 1));
    stream.advance(); // The newline of the pair: no new line.
    expect(stream.location).toStrictEqual(locationOf(null, 3, 1));
    stream.advance(2); // `c` and the newline.
    expect(stream.location).toStrictEqual(locationOf(null, 4, 1));

    // A pair split between chunks counts once too.
    const split = new CharStream(['b\r', '\nc'][Symbol.iterator]());
    split.advance(4);
    expect(split.location).toStrictEqual(locationOf(null, 2, 2));
  });

  test('bounds lookahead', () => {
    const text   = 'abcdefghijkl';
    const stream = new CharStream(text);

    expect(stream.peek(CharStream.MAX_LOOKAHEAD - 1))
      .toBe(text[CharStream.MAX_LOOKAHEAD - 1]);
    expect(() => stream.peek(CharStream.MAX_LOOKAHEAD))
      .toThrow(FlanArgError);
    expect(() => stream.peek(-1)).toThrow(FlanArgError);
    expect(stream.startsWith('abc')).toBe(true);
    expect(() => stream.startsWith('abcdefghijkl')).toThrow(FlanArgError);
  });

  test('marks rewind or read back consumed text, and are used once', () => {
    const stream = new CharStream('hello\nworld');

    stream.advance(2);
    const mark = stream.mark();
    stream.advance(6);
    expect(mark.textSince()).toBe('llo\nwo');
    expect(() => mark.textSince()).toThrow(FlanArgError); // Released.
    expect(stream.location.line).toBe(2);

    const mark2 = stream.mark();
    stream.advance(2);
    mark2.reset();
    expect(stream.location).toStrictEqual(locationOf(null, 2, 3));
    expect(stream.peek()).toBe('r');
    expect(() => mark2.reset()).toThrow(FlanArgError); // Released.

    const mark3 = stream.mark();
    mark3.release();
    expect(() => mark3.release()).toThrow(FlanArgError);
    expect(() => mark3.textSince()).toThrow(FlanArgError);
  });

  test('marks nest: one is used before any taken before it', () => {
    const stream = new CharStream('abcdef');
    const outer  = stream.mark();

    stream.advance(2);
    const inner = stream.mark();
    expect(() => outer.release()).toThrow('marks are used in the reverse');
    stream.advance(2);
    expect(inner.textSince()).toBe('cd');
    outer.reset();
    expect(stream.peek()).toBe('a');
  });

  test('scans and skips runs, and matches tokens, across chunks', () => {
    const stream = new CharStream(chunkySource('aaaaaaab  #@x'));

    expect(stream.scanRun(/a*/y)).toBe('aaaaaaa');
    expect(stream.scanRun(/a*/y)).toBe('');
    stream.advance();
    stream.skipRun(/ */y);
    expect(stream.match(/#@|#/y, 2)).toBe('#@');
    expect(stream.match(/#@|#/y, 2)).toBeNull();
    expect(stream.peek()).toBe('x');
  });

  test('matches over the buffered text only, pulling a chunk only when none is buffered', () => {
    const stream = new CharStream(['ab c', 'd ef', ' g'][Symbol.iterator]());
    const regex  = /[a-z][a-z ]*[ ]/y;

    expect(stream.matchBuffered(regex)).toBe('ab ');
    // `c` is buffered, and the regex cannot match it alone.
    expect(stream.matchBuffered(regex)).toBeNull();
    expect(stream.peek()).toBe('c');
    stream.advance();
    // Nothing is buffered, so the stream pulls the next chunk.
    expect(stream.matchBuffered(regex)).toBe('d ');
    expect(stream.matchBuffered(/x/y)).toBeNull();
    expect(stream.scanRun(/[a-z]*/y)).toBe('ef');
    expect(stream.matchBuffered(regex)).toBeNull();
    expect(stream.peek()).toBe(' ');
  });

  test('notes a token start, to read its text and to rewind to it', () => {
    const stream = new CharStream(chunkySource('  hello world'));

    stream.advance(2);
    stream.startToken();
    expect(stream.tokenStart).toBe(2);
    stream.skipRun(/[a-z]*/y);
    expect(stream.tokenText()).toBe('hello');
    stream.resetToken();
    expect(stream.position).toBe(2);
  });

  test('takes a string or an iterator of chunks, and throws an argument error for anything else', () => {
    // @ts-expect-error: a number for the text, on purpose
    expect(() => new CharStream(123)).toThrow(FlanArgError);
    // @ts-expect-error: a function for the text, on purpose
    expect(() => new CharStream(() => 'x')).toThrow(FlanArgError);
    // An iterable is not an iterator.
    // @ts-expect-error: an iterable which is not an iterator, on purpose
    expect(() => new CharStream(['a', 'b'])).toThrow(FlanArgError);
    // @ts-expect-error: an iterator of numbers, on purpose
    expect(() => new CharStream([5][Symbol.iterator]()).peek())
      .toThrow(FlanArgError);
    expect(() => new CharStream(['', 'x'][Symbol.iterator]()).peek()).toThrow(FlanArgError);
    expect(new CharStream('').atEnd).toBe(true);
    expect(new CharStream([][Symbol.iterator]()).atEnd).toBe(true);

    const stream = new CharStream(['ab', 'c'][Symbol.iterator]());
    stream.advance(2);
    expect(stream.peek()).toBe('c');
    expect(new CharStream(chunkySource('xyz')).peek(2)).toBe('z');
  });

  test('takes the `errors` read option, and throws an argument error for anything else', () => {
    expect(CharStream.optionsFrom({}))
      .toStrictEqual({ errors: 'located', origin: null });
    expect(CharStream.optionsFrom({ errors: 'minimal' }))
      .toStrictEqual({ errors: 'minimal', origin: null });
    expect(() => CharStream.optionsFrom({ errors: 'fancy' }))
      .toThrow('Option `errors` must be `located` or `minimal`; got `fancy`.');
    const misspelled = /** @type {*} */ ({ error: 'minimal' });
    expect(() => CharStream.optionsFrom(misspelled))
      .toThrow('`options` has unrecognized option `error`.');
    const notOptions = /** @type {*} */ (null);
    expect(() => new CharStream('x', null, notOptions))
      .toThrow(FlanArgError);
  });

  test('takes the `origin` read option, and throws an argument error for a bad one', () => {
    expect(CharStream.optionsFrom({ origin: { line: 3, column: 4 } }))
      .toStrictEqual({
        errors: 'located',
        origin: { line: 3, column: 4, afterCR: false }
      });
    expect(CharStream.optionsFrom(
      { origin: { line: 1, column: 1, afterCR: true } }).origin)
      .toStrictEqual({ line: 1, column: 1, afterCR: true });

    const bad = [
      { line: 0, column: 1 }, { line: 1, column: 1.5 }, { line: 1 },
      { line: 1, column: 1, afterCR: 'yes' }, 'x'
    ];

    for (const origin of bad) {
      expect(() => CharStream.optionsFrom({ origin }))
        .toThrow(FlanArgError);
    }
  });

  test('with an `origin`, locates from it', () => {
    const origin = { line: 3, column: 5 };
    const stream = new CharStream('ab\ncd', 'f', { origin });

    expect(stream.locationAt(0)).toStrictEqual(locationOf('f', 3, 5));
    expect(stream.locationAt(1)).toStrictEqual(locationOf('f', 3, 6));
    stream.advance(4);
    expect(stream.locationAt(4)).toStrictEqual(locationOf('f', 4, 2));
  });

  test('with an `origin` just after a carriage return, counts a newline first as the rest of that break', () => {
    const origin = { line: 2, column: 1, afterCR: true };
    const stream = new CharStream('\nab\nc', null, { origin });

    stream.advance(6);
    expect(stream.locationAt(1)).toStrictEqual(locationOf(null, 2, 1));
    expect(stream.locationAt(5)).toStrictEqual(locationOf(null, 3, 2));
  });

  test('with minimal errors, locates nothing', () => {
    const stream = new CharStream('a\nb', 'f.txt', { errors: 'minimal' });

    stream.advance(2);
    expect(stream.location).toStrictEqual(locationOf('f.txt', null, null));
  });

  test('counts each top-level value, for its errors', () => {
    const stream = new CharStream('a b');

    stream.beginValue();
    expect(stream.location.valueIndex).toBe(0);
    stream.advance(2);
    stream.beginValue();
    expect(stream.location).toStrictEqual(
      { path: null, line: 1, column: 3, valueIndex: 1 });
  });
});

describe('CharStream over a chunk source', () => {
  test.each(CORPUS)('tokenizes %s the same in small chunks as in one', (text) => {
    const whole  = summarize(tokensOf(text));
    const chunky = [];
    const tokenizer = new ValueTokenizer(new CharStream(chunkySource(text)));

    for (;;) {
      const token = tokenizer.next();
      chunky.push(token);
      if (token.kind === 'end') {
        break;
      }
    }

    expect(summarize(chunky)).toStrictEqual(whole);
    expect(chunky.map((t) => t.value))
      .toStrictEqual(tokensOf(text).map((t) => t.value));
    expect(chunky.map((t) => t.isIdentifier))
      .toStrictEqual(tokensOf(text).map((t) => t.isIdentifier));
  });

  test('parses the same in small chunks as in one', () => {
    for (const text of ['[1, "x\\ty", #0x [0a0b], #base64 [h: AQ], #base64[], #T@1 { a: 1.5 }, @s, #EpochDay@1(2)]']) {
      const compact = (value) =>
        Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);
      const whole   = compact(Fval1Parser.parseOne(text));
      const chunky  = compact(Fval1Parser.parseOne(chunkySource(text)));
      expect(chunky).toBe(whole);
    }
    expect(FlanParser.parseExpression(chunkySource('value [ 1 ] . length'))
      .equals(FlanParser.parseExpression('value [ 1 ] . length'))).toBe(true);
  });

  test('peeks and resets across chunk boundaries', () => {
    const stream    = new CharStream(chunkySource('[ "a\\"b" ]'));
    const tokenizer = new ValueTokenizer(stream);

    expect(tokenizer.peek().text).toBe('[');
    expect(tokenizer.next().text).toBe('[');
    expect(tokenizer.peek().value).toBe('a"b');
    expect(tokenizer.next().value).toBe('a"b');
    expect(tokenizer.next().text).toBe(']');
    expect(tokenizer.next().kind).toBe('end');
  });

  test('throws what its source threw each time it is asked for more', () => {
    const error  = new Error('No more.');
    const stream = new CharStream((function* () {
      yield 'ab';
      throw error;
    })());

    expect(stream.peek(1)).toBe('b');
    expect(stream.sourceError).toBeNull();
    expect(() => stream.peek(2)).toThrow(error);
    expect(stream.sourceError).toBe(error);
    expect(() => stream.peek(2)).toThrow(error);
    expect(stream.peek(1)).toBe('b');
    stream.advance(2);
    expect(() => stream.atEnd).toThrow(error);
  });

  test('`startsWith()` reads ahead only while the text may be the literal', () => {
    const stream = new CharStream((function* () {
      yield* 'abcd';
      throw new Error('Read on.');
    })());

    expect(stream.startsWith('bcdefg')).toBe(false);
    expect(stream.startsWith('abx')).toBe(false);
    expect(stream.startsWith('abc')).toBe(true);
    expect(stream.startsWith('abcx')).toBe(false);
    expect(() => stream.startsWith('abcde')).toThrow('Read on.');
  });

  test('`lookAhead()` rewinds, whether what it does returns or throws', () => {
    const stream = new CharStream(chunkySource('abcdefghij'));
    const mark   = stream.mark();

    stream.advance(2);
    expect(stream.lookAhead(() => {
      stream.advance(5);
      return stream.peek();
    })).toBe('h');
    expect(stream.position).toBe(2);
    expect(() => stream.lookAhead(() => {
      stream.advance(5);
      throw new Error('Oh no.');
    })).toThrow('Oh no.');
    expect(stream.position).toBe(2);
    expect(mark.textSince()).toBe('ab');
  });

  test('reports the same errors and locations in small chunks', () => {
    for (const text of ['#Abc(1', '[1,\n  2,\n  3', '"\u{1f600}\\q"', '1 /* never']) {
      let whole = null;
      let chunky = null;
      try {
        Fval1Parser.parseOne(text);
      } catch (e) {
        whole = e.message;
      }
      try {
        Fval1Parser.parseOne(chunkySource(text));
      } catch (e) {
        chunky = e.message;
      }
      expect(whole).not.toBeNull();
      expect(chunky).toBe(whole);
    }
  });

  test('keeps the buffer bounded as text is consumed and marks are released', () => {
    const text   = '[' + Array.from({ length: 2000 }, (_unused, i) => String(i)).join(', ') + ']';
    const stream = new CharStream(chunkySource(text));
    const tokenizer = new ValueTokenizer(stream);
    let   maxBuffer = 0;
    let   count     = 0;

    for (;;) {
      const token = tokenizer.next();
      maxBuffer = Math.max(maxBuffer, stream._testing_bufferLength());
      count++;
      if (token.kind === 'end') {
        break;
      }
    }

    // Numbers, commas, brackets, and the end.
    expect(count).toBe(2000 + 1999 + 2 + 1);
    expect(text.length).toBeGreaterThan(9000);
    expect(maxBuffer).toBeLessThan(100);
    // What is left is at most the last token or two, since the buffer lets go
    // of text only as it pulls a chunk.
    expect(stream._testing_bufferLength()).toBeLessThan(10);

    // A live mark pins the buffer; once it is released, the next chunk
    // pulled lets go of the text.
    const pinned = new CharStream(chunkySource(text));
    const mark   = pinned.mark();
    pinned.advance(500);
    expect(pinned._testing_bufferLength()).toBeGreaterThanOrEqual(500);
    mark.release();
    pinned.advance(10);
    expect(pinned._testing_bufferLength()).toBeLessThan(10);
  });

  test('locates within the current value after letting go of its text', () => {
    const text   = 'x'.repeat(50) + '\n' + 'y'.repeat(50) + '\r\n\u{1f600}z';
    const whole  = new CharStream(text);
    const chunky = new CharStream(chunkySource(text));

    whole.beginValue();
    chunky.beginValue();
    whole.advance(text.length - 1);
    chunky.advance(text.length - 1);
    expect(chunky._testing_bufferLength()).toBeLessThan(10);

    for (const position of [0, 49, 50, 51, 101, 102, 103, 105]) {
      expect(chunky.locationAt(position))
        .toStrictEqual(whole.locationAt(position));
    }

    expect(chunky.location).toStrictEqual(
      { path: null, line: 3, column: 2, valueIndex: 0 });
  });

  test('gives back the text it keeps, from a position through the current one', () => {
    const text   = 'x'.repeat(50) + '\n' + 'y'.repeat(50) + '\u{1f600}z';
    const chunky = new CharStream(chunkySource(text));
    const whole  = new CharStream(text);

    for (const stream of [chunky, whole]) {
      stream.beginValue();
      stream.advance(text.length - 1);

      for (const position of [0, 49, 51, 101, text.length - 1]) {
        expect(stream.retainedTextFrom(position))
          .toBe(text.slice(position, text.length - 1));
      }
    }

    expect(chunky._testing_bufferLength()).toBeLessThan(10);

    const minimal = new CharStream(text, null, { errors: 'minimal' });

    minimal.beginValue();
    minimal.advance(10);
    expect(minimal.retainedTextFrom(0)).toBeNull();
  });

  test('locates a duplicate record key the same in small chunks as in one', () => {
    const text = '{\n  "k\\n": [{ a: 1 }, "}, a:"],\n  b: #Abc@1 { c: 1 },'
      + ' /* a: */ c: #base64[x:AQ], "k\\n": 2\n}';

    expect(() => Fval1Parser.parseOne(text))
      .toThrow('3:50: Duplicate key: `k\\n`.');
    expect(() => Fval1Parser.parseOne(chunkySource(text)))
      .toThrow('3:50: Duplicate key: `k\\n`.');
  });

  test('counts lines and columns the same however the text is split', () => {
    // The location of each position, counted a character at a time.
    const expected = (text, position) => {
      let line   = 1;
      let column = 1;

      for (let i = 0; i < position; i++) {
        const c = text[i];

        if ((c === '\r') || ((c === '\n') && (text[i - 1] !== '\r'))) {
          line++;
          column = 1;
        } else if ((c !== '\n')
            && !(/[\udc00-\udfff]/.test(c) && /[\ud800-\udbff]/.test(text[i - 1] ?? ''))) {
          column++;
        }
      }

      return { line, column };
    };

    // A fixed-seed linear congruential generator, so every run is the same.
    let seed = 12345;
    const random = (n) => {
      seed = ((seed * 1103515245) + 12345) % 2147483648;
      return seed % n;
    };

    const pieces = [
      'a', 'bc', '\n', '\r', '\r\n', '\n\r', '\u{1f600}', 'é', '\ud800',
      '\udc00'
    ];

    for (let n = 0; n < 300; n++) {
      const text = Array.from(
        { length: 1 + random(30) }, () => pieces[random(pieces.length)]).join('');
      const chunks = [];

      for (let at = 0; at < text.length; /* empty */) {
        const size = 1 + random(7);

        chunks.push(text.slice(at, at + size));
        at += size;
      }

      // Starting a value at every position settles the count of the text
      // let go of so far; the location counts on from there through the
      // buffer.
      const stream = new CharStream(chunks[Symbol.iterator]());

      for (let position = 0; position <= text.length; position++) {
        stream.beginValue();

        const { line, column } = stream.location;

        expect({ text, position, line, column })
          .toStrictEqual({ text, position, ...expected(text, position) });
        stream.advance();
      }
    }
  });

  test('lets go of the text before the current value', () => {
    const text   = 'x'.repeat(100) + '\nyz';
    const stream = new CharStream(chunkySource(text));

    stream.beginValue();
    stream.advance(101);
    stream.beginValue();
    stream.advance(1);
    stream.advance(1); // Pull past the next chunk boundary.
    expect(stream.location).toStrictEqual(
      { path: null, line: 2, column: 3, valueIndex: 1 });
    expect(() => stream.locationAt(10)).toThrow('is no longer retained');
  });
});

describe('CharStream over a token longer than a chunk', () => {
  // A run of 2,000 characters, in chunks of 1 to 3, spans hundreds of
  // pulls, each of which moves the consumed part of the token out of the
  // buffer into the held text.
  const run  = Array.from({ length: 2000 }, (_unused, i) => 'abc'[i % 3]).join('');
  const text = `  ${run}!${run}?`;

  test('gives back the token\'s text whole', () => {
    const stream = new CharStream(chunkySource(text));

    stream.advance(2);
    stream.startToken();
    expect(stream.scanRun(/[abc]*/y)).toBe(run);
    expect(stream.tokenText()).toBe(run);
    expect(stream.peek()).toBe('!');
    stream.advance();
    expect(stream.tokenText()).toBe(`${run}!`);
  });

  test('rewinds into the held text, to the token start or a mark', () => {
    const stream = new CharStream(chunkySource(text));

    stream.advance(2);
    stream.startToken();
    stream.skipRun(/[abc]*/y);
    stream.resetToken();
    expect(stream.position).toBe(2);
    expect(stream.scanRun(/[abc]*/y)).toBe(run);

    // A mark in the middle of the second run, rewound to from past its end.
    stream.advance(1001);
    const mark = stream.mark();
    stream.skipRun(/[abc]*/y);
    expect(stream.peek()).toBe('?');
    mark.reset();
    expect(stream.position).toBe(1003 + run.length);
    expect(stream.scanRun(/[abc]*/y)).toBe(run.slice(1000));

    // And the text since a mark, read rather than rewound to.
    const again = new CharStream(chunkySource(text));
    again.advance(5);
    const textMark = again.mark();
    again.advance(3000);
    expect(textMark.textSince()).toBe(text.slice(5, 3005));
  });

  test('rewinds into held text too long to join without joining it', () => {
    // Joining the held text back into the buffer would make a string longer
    // than any string may be (`StringUtil.MAX_LENGTH`, lowered here), so the
    // buffer string stays about a piece long, and the rest is read again
    // piece by piece. Rewinds nest: a mark early on, rewound to twice, from
    // farther on each time, reads the same text both times.
    const stream = StringUtil._testing_withMaxLength(100,
      () => new CharStream(chunkySource(text)));

    stream.advance(2);
    const outer = stream.mark();
    stream.advance(500);
    const inner = stream.mark();
    stream.advance(2000);
    expect(stream._testing_bufferLength()).toBeGreaterThan(2000);
    inner.reset();
    expect(stream.position).toBe(502);
    expect(stream._testing_bufferStringLength()).toBeLessThan(20);
    stream.advance(100);
    outer.reset();
    expect(stream.position).toBe(2);
    expect(stream._testing_bufferStringLength()).toBeLessThan(20);

    const reread = [];

    for (let i = 0; i < 2 * run.length + 2; i++) {
      reread.push(stream.peek());
      stream.advance();
    }

    expect(reread.join('')).toBe(text.slice(2));
    expect(stream.peek()).toBe('');
  });

  test('joins held text back into the buffer when it fits', () => {
    const stream = new CharStream(chunkySource(text));

    stream.advance(2);
    stream.startToken();
    stream.skipRun(/[abc]*/y);
    stream.resetToken();
    expect(stream._testing_bufferStringLength())
      .toBeGreaterThanOrEqual(run.length);
    expect(stream.scanRun(/[abc]*/y)).toBe(run);
  });

  test('peeks at a long token and then reads it', () => {
    const literal   = `"${run}\\n${run}"`;
    const tokenizer = new ValueTokenizer(new CharStream(chunkySource(`${literal} 1`)));
    const expected  = `${run}\n${run}`;

    expect(tokenizer.peek().value).toBe(expected);
    const token = tokenizer.next();
    expect(token.value).toBe(expected);
    expect(token.text).toBe(literal);
    expect(tokenizer.next().value).toBe(1n);
  });

  test('locates and gives back the kept text across the held text', () => {
    const lines  = `${run}\n${run}\r\n\u{1f600}${run}`;
    const chunky = new CharStream(chunkySource(lines));
    const whole  = new CharStream(lines);

    for (const stream of [chunky, whole]) {
      stream.beginValue();
      stream.startToken();
      stream.advance(lines.length - 1);
    }

    const positions = [0, 1999, 2000, 2001, 4001, 4003, 4005, lines.length - 1];

    for (const position of positions) {
      expect(chunky.locationAt(position))
        .toStrictEqual(whole.locationAt(position));
      expect(chunky.retainedTextFrom(position))
        .toBe(whole.retainedTextFrom(position));
    }
  });

  test('lets go of part of the held text, when a mark inside it still holds the rest', () => {
    const lines  = `${run}\n${run}\nxyz`;
    const chunky = new CharStream(chunkySource(lines));
    const whole  = new CharStream(lines);

    for (const stream of [chunky, whole]) {
      stream.beginValue();
      stream.startToken();
      // Not at a chunk boundary, so the mark is inside a held piece.
      stream.advance(1501);
      const mark = stream.mark();
      stream.advance(1000);
      // The token start moves on, past the mark, so that the mark alone holds
      // the text, from partway into what is held.
      stream.startToken();
      stream.advance(1000);
      expect(mark.textSince()).toBe(lines.slice(1501, 3501));
      stream.advance(lines.length - 3502);
    }

    for (const position of [1500, 1501, 2000, 2001, 3501, lines.length - 1]) {
      expect(chunky.locationAt(position))
        .toStrictEqual(whole.locationAt(position));
    }

    expect(chunky.retainedTextFrom(0)).toBe(lines.slice(0, -1));
  });

  test('lets go of the text after an ended token as it is skipped', () => {
    const stream = new CharStream(chunkySource(text));

    stream.advance(2);
    stream.startToken();
    stream.advance(3);
    stream.endToken();
    stream.skipRun(/[abc]*/y);
    expect(stream._testing_bufferLength()).toBeLessThan(20);
  });

  test('refuses the text of an ended token, and a rewind to its start', () => {
    const stream = new CharStream('abc def');

    stream.startToken();
    stream.advance(3);
    stream.endToken();
    expect(() => stream.tokenText()).toThrow(FlanArgError);
    expect(() => stream.resetToken()).toThrow(FlanArgError);

    stream.advance();
    stream.startToken();
    stream.advance(3);
    expect(stream.tokenText()).toBe('def');
  });

  test('lets go of the held text once nothing holds it', () => {
    const stream = new CharStream(chunkySource(text));

    stream.advance(2);
    stream.startToken();
    stream.skipRun(/[abc]*/y);
    expect(stream._testing_bufferLength()).toBeGreaterThanOrEqual(run.length);

    // The next token starts, and the next pull lets go of the last one.
    stream.advance();
    stream.startToken();
    stream.advance(10);
    expect(stream._testing_bufferLength()).toBeLessThan(20);
  });

  test('reports its `rewindFloor` across advances, tokens, and marks', () => {
    const stream = new CharStream('abcdefghij');

    expect(stream.rewindFloor).toBe(0);
    stream.advance(3);
    expect(stream.rewindFloor).toBe(3);

    stream.startToken();
    stream.advance(2);
    expect(stream.rewindFloor).toBe(3);

    const mark = stream.mark();

    stream.endToken();
    stream.advance(3);
    expect(stream.rewindFloor).toBe(5);

    mark.release();
    expect(stream.rewindFloor).toBe(8);
  });
});
