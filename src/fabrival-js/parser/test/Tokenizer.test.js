import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { Expression } from '@this/expression';
import { CharStream, Token } from '@this/lexer';
import { IdentifierUtil } from '@this/util';

import { Base64UrlTokenizer } from '#p/Base64UrlTokenizer';
import { HexTokenizer } from '#p/HexTokenizer';
import { StringTokenizer } from '#p/StringTokenizer';
import { ValueTokenizer } from '#p/ValueTokenizer';
import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';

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
    const stream = new CharStream('abcdefghijkl');

    expect(stream.peek(CharStream.MAX_LOOKAHEAD - 1)).toBe('h');
    expect(() => stream.peek(CharStream.MAX_LOOKAHEAD))
      .toThrow(FabrivalArgumentError);
    expect(() => stream.peek(-1)).toThrow(FabrivalArgumentError);
    expect(stream.startsWith('abc')).toBe(true);
    expect(() => stream.startsWith('abcdefghijkl')).toThrow(FabrivalArgumentError);
  });

  test('marks rewind or read back consumed text, and are used once', () => {
    const stream = new CharStream('hello\nworld');

    stream.advance(2);
    const mark = stream.mark();
    stream.advance(6);
    expect(mark.textSince()).toBe('llo\nwo');
    expect(() => mark.textSince()).toThrow(FabrivalArgumentError); // Released.
    expect(stream.location.line).toBe(2);

    const mark2 = stream.mark();
    stream.advance(2);
    mark2.reset();
    expect(stream.location).toStrictEqual(locationOf(null, 2, 3));
    expect(stream.peek()).toBe('r');
    expect(() => mark2.reset()).toThrow(FabrivalArgumentError); // Released.

    const mark3 = stream.mark();
    mark3.release();
    expect(() => mark3.release()).toThrow(FabrivalArgumentError);
    expect(() => mark3.textSince()).toThrow(FabrivalArgumentError);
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
    const stream = new CharStream(chunkySource('aaaaaaab  [:x'));

    expect(stream.scanRun(/a*/y)).toBe('aaaaaaa');
    expect(stream.scanRun(/a*/y)).toBe('');
    stream.advance();
    stream.skipRun(/ */y);
    expect(stream.match(/\[:|\[/y, 2)).toBe('[:');
    expect(stream.match(/\[:|\[/y, 2)).toBeNull();
    expect(stream.peek()).toBe('x');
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

  test('takes a string or an iterator of chunks, and rejects anything else', () => {
    expect(() => new CharStream(123)).toThrow(FabrivalArgumentError);
    expect(() => new CharStream(() => 'x')).toThrow(FabrivalArgumentError);
    // An iterable is not an iterator.
    expect(() => new CharStream(['a', 'b'])).toThrow(FabrivalArgumentError);
    expect(() => new CharStream([5][Symbol.iterator]()).peek())
      .toThrow(FabrivalArgumentError);
    expect(() => new CharStream(['', 'x'][Symbol.iterator]()).peek()).toThrow(FabrivalArgumentError);
    expect(new CharStream('').atEnd).toBe(true);
    expect(new CharStream([][Symbol.iterator]()).atEnd).toBe(true);

    const stream = new CharStream(['ab', 'c'][Symbol.iterator]());
    stream.advance(2);
    expect(stream.peek()).toBe('c');
    expect(new CharStream(chunkySource('xyz')).peek(2)).toBe('z');
  });

  test('takes the `errors` read option, and rejects anything else', () => {
    expect(CharStream.optionsFrom({})).toStrictEqual({ errors: 'located' });
    expect(CharStream.optionsFrom({ errors: 'minimal' }))
      .toStrictEqual({ errors: 'minimal' });
    expect(() => CharStream.optionsFrom({ errors: 'fancy' }))
      .toThrow('Option `errors` must be `located` or `minimal`; got `fancy`.');
    const misspelled = /** @type {*} */ ({ error: 'minimal' });
    expect(() => CharStream.optionsFrom(misspelled))
      .toThrow('`options` has unrecognized option `error`.');
    const notOptions = /** @type {*} */ (null);
    expect(() => new CharStream('x', null, notOptions))
      .toThrow(FabrivalArgumentError);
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

describe('WhitespaceTokenizer', () => {
  test('skips whitespace and comments, and reports an unterminated block comment at its start', () => {
    const stream = new CharStream('  // line\n /* block */ x');
    new WhitespaceTokenizer(stream).skip();
    expect(stream.peek()).toBe('x');
    expect(stream.location).toStrictEqual(locationOf(null, 2, 14));

    const cr = new CharStream('// line\r x');
    new WhitespaceTokenizer(cr).skip();
    expect(cr.peek()).toBe('x');
    expect(cr.location).toStrictEqual(locationOf(null, 2, 2));

    // A `*` inside a block comment does not end it.
    const stars = new CharStream(chunkySource('/* a * b **/ x'));
    new WhitespaceTokenizer(stars).skip();
    expect(stars.peek()).toBe('x');

    const bad = new CharStream('1 /* never');
    bad.advance(2);
    expect(() => new WhitespaceTokenizer(bad).skip()).toThrow('1:3: Unterminated block comment.');
  });

  test('requires a stream', () => {
    expect(() => new WhitespaceTokenizer('x')).toThrow(FabrivalArgumentError);
  });
});

describe('ValueTokenizer', () => {
  test('produces punctuation, including the two-character delimiters, as single tokens', () => {
    expect(summarize(tokensOf('[{,:*.}]##[::] #'))).toStrictEqual([
      'punctuation:[@1:1', 'punctuation:{@1:2', 'punctuation:,@1:3', 'punctuation::@1:4',
      'punctuation:*@1:5', 'punctuation:.@1:6', 'punctuation:}@1:7', 'punctuation:]@1:8',
      'punctuation:##@1:9', 'punctuation:[:@1:11', 'punctuation::]@1:13', 'punctuation:#@1:16',
      'end:@1:17'
    ]);
  });

  test('scans a primitive form\'s `##` and the name after it as two tokens', () => {
    expect(summarize(tokensOf('##epochDay(7)'))).toStrictEqual([
      'punctuation:##@1:1', 'word:epochDay@1:3', 'punctuation:(@1:11',
      'number:7@1:12', 'punctuation:)@1:13', 'end:@1:14'
    ]);
    expect(summarize(tokensOf('##"two words"(1)')).slice(0, 2)).toStrictEqual([
      'punctuation:##@1:1', 'string:"two words"@1:3'
    ]);
    // `###` is `##` and then `#`.
    expect(summarize(tokensOf('###')).slice(0, 2)).toStrictEqual([
      'punctuation:##@1:1', 'punctuation:#@1:3'
    ]);
    // A `/` begins no token (a comment aside).
    expect(() => tokensOf('/x')).toThrow('Unexpected character: `/`.');
    expect(() => tokensOf('/"x"')).toThrow('Unexpected character: `/`.');
    expect(() => tokensOf('/ x')).toThrow('Unexpected character: `/`.');
    expect(summarize(tokensOf('// c\n/* d */x'))).toStrictEqual([
      'word:x@2:8', 'end:@2:9'
    ]);
  });

  test('prefers the two-character delimiters over `[`, `]`, `:`, and `#`, including closers against a `]`', () => {
    expect(summarize(tokensOf('[[: fid1: AQID :]]'))).toStrictEqual([
      'punctuation:[@1:1', 'punctuation:[:@1:2', 'word:fid1@1:5', 'punctuation::@1:9',
      'word:AQID@1:11', 'punctuation::]@1:16', 'punctuation:]@1:18', 'end:@1:19'
    ]);
    // Where an instance or a primitive form follows a `[`, the `[` is a
    // token of its own.
    expect(summarize(tokensOf('[#T@1(1)]'))).toStrictEqual([
      'punctuation:[@1:1', 'punctuation:#@1:2', 'word:T@1@1:3', 'punctuation:(@1:6',
      'number:1@1:7', 'punctuation:)@1:8', 'punctuation:]@1:9', 'end:@1:10'
    ]);
    expect(summarize(tokensOf('[##x(1)]')).slice(0, 3)).toStrictEqual([
      'punctuation:[@1:1', 'punctuation:##@1:2', 'word:x@1:4'
    ]);
    // `[:]` is `[:` and then `]`: the token that begins first wins.
    expect(summarize(tokensOf('[:]'))).toStrictEqual([
      'punctuation:[:@1:1', 'punctuation:]@1:3', 'end:@1:4'
    ]);
    expect(summarize(tokensOf('[:0x:][:base64:]'))).toStrictEqual([
      'punctuation:[:@1:1', 'number:0x@1:3', 'punctuation::]@1:5',
      'punctuation:[:@1:7', 'word:base64@1:9', 'punctuation::]@1:15', 'end:@1:17'
    ]);
  });

  test('classifies numbers, keeping a malformed one as a token with no value', () => {
    const [a, b, c, d, e, f] = tokensOf('12 1.5 -0x1f +infinity 007 .5');

    expect([a.kind, a.value]).toStrictEqual(['number', 12n]);
    expect([b.kind, b.value]).toStrictEqual(['number', 1.5]);
    expect([c.kind, c.value]).toStrictEqual(['number', -31n]);
    expect([d.kind, d.value]).toStrictEqual(['number', Infinity]);
    expect([e.kind, e.text, e.value]).toStrictEqual(['number', '007', null]);
    expect([f.kind, f.value]).toStrictEqual(['number', 0.5]);
    expect(tokensOf('1e-5')[0].value).toBe(0.00001);
    expect(tokensOf('.')[0].kind).toBe('punctuation');
  });

  test('decodes strings and keeps their source text', () => {
    const [token] = tokensOf('"a\\nb\\u{41}"');

    expect(token.kind).toBe('string');
    expect(token.value).toBe('a\nbA');
    expect(token.text).toBe('"a\\nb\\u{41}"');
    expect(() => tokensOf('"\\q"')).toThrow('1:2: Invalid escape: `\\q`.');
    expect(() => tokensOf('"abc')).toThrow('1:5: Unterminated string.');
  });

  test('reads words, with an instance tag version as part of the word', () => {
    expect(summarize(tokensOf('true Abc@2 x_1'))).toStrictEqual([
      'word:true@1:1', 'word:Abc@2@1:6', 'word:x_1@1:12', 'end:@1:15'
    ]);
  });

  test('reads a hierarchical tag as one word, only right after `#` or `[:`', () => {
    expect(summarize(tokensOf('#a.b.c@2(1)'))).toStrictEqual([
      'punctuation:#@1:1', 'word:a.b.c@2@1:2', 'punctuation:(@1:9',
      'number:1@1:10', 'punctuation:)@1:11', 'end:@1:12'
    ]);
    expect(summarize(tokensOf('[: a.b@2: AA :]')).slice(0, 3)).toStrictEqual([
      'punctuation:[:@1:1', 'word:a.b@2@1:4', 'punctuation::@1:9'
    ]);
    // Whitespace before the tag is fine; a `.` not followed by a word
    // character, or after the version, ends the word.
    expect(summarize(tokensOf('[:  x.Y: AA :]')).slice(0, 3)).toStrictEqual([
      'punctuation:[:@1:1', 'word:x.Y@1:5', 'punctuation::@1:8'
    ]);
    expect(summarize(tokensOf('#a..b(1)')).slice(1, 4)).toStrictEqual([
      'word:a@1:2', 'punctuation:.@1:3', 'punctuation:.@1:4'
    ]);
    expect(summarize(tokensOf('#a@1.b(1)')).slice(1, 3)).toStrictEqual([
      'word:a@1@1:2', 'punctuation:.@1:5'
    ]);
    expect(summarize(tokensOf('#a .b(1)')).slice(1, 3)).toStrictEqual([
      'word:a@1:2', 'punctuation:.@1:4'
    ]);
    // Elsewhere a `.` after a word is its own token (a getter step), and a
    // float is still a number.
    expect(summarize(tokensOf('value.length a.b [1.5]'))).toStrictEqual([
      'word:value@1:1', 'punctuation:.@1:6', 'word:length@1:7', 'word:a@1:14',
      'punctuation:.@1:15', 'word:b@1:16', 'punctuation:[@1:18', 'number:1.5@1:19',
      'punctuation:]@1:22', 'end:@1:23'
    ]);
    // Peeking at the tag does not use the context up.
    const tokenizer = new ValueTokenizer(new CharStream('#a.b(1)'));
    expect(tokenizer.next().text).toBe('#');
    expect(tokenizer.peek().text).toBe('a.b');
    expect(tokenizer.peek().text).toBe('a.b');
    expect(tokenizer.next().text).toBe('a.b');
    expect(tokenizer.next().text).toBe('(');
  });

  test('reads a hierarchical tag as one word after `expectTag()`, for that token only', () => {
    const tokenizer = new ValueTokenizer(new CharStream('{ a.b@1: x.y, c.d@2: 1 }'));
    const texts     = [];

    texts.push(tokenizer.next().text); // `{`
    tokenizer.expectTag();
    for (let i = 0; i < 4; i++) {
      texts.push(tokenizer.next().text); // `a.b@1`, `:`, `x`, `.`
    }
    texts.push(tokenizer.next().text); // `y`
    texts.push(tokenizer.next().text); // `,`
    tokenizer.expectTag();
    texts.push(tokenizer.next().text); // `c.d@2`

    expect(texts).toStrictEqual(
      ['{', 'a.b@1', ':', 'x', '.', 'y', ',', 'c.d@2']);
  });

  test('scans a word as a tag after `expectTag()`, whether peeked first or not', () => {
    // Peeked before the call: the peek scanned it as an ordinary word, and
    // nothing of that scan is kept, so the read after the call is a tag.
    const before = new ValueTokenizer(new CharStream('  a.b@1:'));
    expect(before.peek().text).toBe('a');
    before.expectTag();
    expect(before.next().text).toBe('a.b@1');
    expect(before.next().text).toBe(':');

    // Peeked after the call, any number of times: the place is keyed by
    // position, so the peeks and the read all see a tag.
    const after = new ValueTokenizer(new CharStream('/* c */ a.b@1 .c'));
    after.expectTag();
    expect(after.peek().text).toBe('a.b@1');
    expect(after.peek().text).toBe('a.b@1');
    expect(after.next().text).toBe('a.b@1');
    expect(after.next().text).toBe('.');
    expect(after.next().text).toBe('c');

    // Whitespace inside is not part of it, as for any tag.
    const spaced = new ValueTokenizer(new CharStream('a .b@1'));
    spaced.expectTag();
    expect(spaced.next().text).toBe('a');
    expect(spaced.next().text).toBe('.');

    // Without the call, the same text is three tokens.
    expect(tokensOf('a.b@1').map((t) => t.text))
      .toStrictEqual(['a', '.', 'b@1', '']);
  });

  test('reads symbols as one token and requires the name to be adjacent', () => {
    const [a, b] = tokensOf('@florp @"x y"');

    expect([a.kind, a.value, a.text]).toStrictEqual(['symbol', 'florp', '@florp']);
    expect([b.kind, b.value]).toStrictEqual(['symbol', 'x y']);
    expect(() => tokensOf('@ florp')).toThrow('1:2: Expected an identifier.');
    expect(() => tokensOf('@1abc')).toThrow('1:2: Invalid symbol: `@1abc`.');
  });

  test('reads an unquoted symbol in the unquoted tag form as one token', () => {
    const names = [
      'Tag@1', 'core.Globals', 'a.b.c@2', 'sym@1', 'sym.x@2'
    ];
    const texts = (text) => tokensOf(text).map((t) => t.text);

    for (const name of names) {
      const [token, end] = tokensOf(`@${name}`);

      expect([token.kind, token.value, token.text])
        .toStrictEqual(['symbol', name, `@${name}`]);
      expect(end.kind).toBe('end');
    }

    // A `.` continues the name only before a word character, and the name
    // ends at its version.
    expect(texts('@a.(')).toStrictEqual(['@a', '.', '(', '']);
    expect(texts('@a@1.b')).toStrictEqual(['@a@1', '.', 'b', '']);
    expect(texts('@a..b')).toStrictEqual(['@a', '.', '.', 'b', '']);
  });

  test.each`
    text         | message
    ${'@sym@0'}  | ${'1:2: Invalid symbol version: `@sym@0`.'}
    ${'@sym@01'} | ${'1:2: Invalid symbol version: `@sym@01`.'}
    ${'@sym@'}   | ${'1:2: Invalid symbol version: `@sym@`.'}
    ${'@sym@x'}  | ${'1:2: Invalid symbol version: `@sym@x`.'}
    ${'@a.1'}    | ${'1:2: Invalid symbol: `@a.1`.'}
    ${'@a_b'}    | ${'1:2: Invalid symbol: `@a_b`.'}
    ${'@.a'}     | ${'1:2: Expected an identifier.'}
  `('refuses the symbol $text', ({ text, message }) => {
    expect(() => tokensOf(text)).toThrow(message);
  });

  test('reports a character which begins no token', () => {
    expect(() => tokensOf("'x'")).toThrow("1:1: Unexpected character: `'`.");
    expect(() => tokensOf('~')).toThrow('1:1: Unexpected character: `~`.');
    expect(() => tokensOf('\u{1f600}')).toThrow('1:1: Unexpected character: `\u{1f600}`.');
  });

  test('parentheses are tokens', () => {
    expect(tokensOf('( )').map((t) => t.text)).toStrictEqual(['(', ')', '']);
  });

  test('locates tokens by code point across lines', () => {
    expect(summarize(tokensOf('"\u{1f600}" [\n  1'))).toStrictEqual([
      'string:"\u{1f600}"@1:1', 'punctuation:[@1:5', 'number:1@2:3', 'end:@2:4'
    ]);
  });

  test('peeks without consuming', () => {
    const tokenizer = new ValueTokenizer(new CharStream(' 1 , 2'));

    expect(tokenizer.peek().text).toBe('1');
    expect(tokenizer.peek().text).toBe('1');
    expect(tokenizer.next().text).toBe('1');
    expect(tokenizer.peek().text).toBe(',');
  });
});

describe('ValueTokenizer, vouching for identifiers', () => {
  const name = (n) => 'a'.repeat(n);

  /**
   * Reads the first token of a text, in a tag's place or not.
   *
   * @param {string|Iterator<string>} source The text, or its chunks.
   * @param {boolean} isTag Whether the token is in a tag's place.
   * @returns {Token} The token.
   */
  const firstOf = (source, isTag) => {
    const tokenizer = new ValueTokenizer(new CharStream(source));

    if (isTag) {
      tokenizer.expectTag();
    }

    return tokenizer.next();
  };

  test.each`
    text               | isTag    | word               | expected
    ${'a'}             | ${false} | ${'a'}             | ${true}
    ${'someKey2'}      | ${false} | ${'someKey2'}      | ${true}
    ${'true'}          | ${false} | ${'true'}          | ${true}
    ${'Abc:'}          | ${true}  | ${'Abc'}           | ${true}
    ${'a.b'}           | ${false} | ${'a'}             | ${true}
    ${'a.b'}           | ${true}  | ${'a.b'}           | ${false}
    ${'a.b@1'}         | ${true}  | ${'a.b@1'}         | ${false}
    ${'a.(x'}          | ${true}  | ${'a'}             | ${true}
    ${'Tag@1'}         | ${false} | ${'Tag@1'}         | ${false}
    ${'Tag@1'}         | ${true}  | ${'Tag@1'}         | ${false}
    ${'a@'}            | ${false} | ${'a@'}            | ${false}
    ${'a_b'}           | ${false} | ${'a_b'}           | ${false}
    ${'ab_'}           | ${true}  | ${'ab_'}           | ${false}
    ${'a1_2b'}         | ${false} | ${'a1_2b'}         | ${false}
    ${name(100)}       | ${false} | ${name(100)}       | ${true}
    ${name(100)}       | ${true}  | ${name(100)}       | ${true}
    ${name(101)}       | ${false} | ${name(101)}       | ${false}
    ${name(101)}       | ${true}  | ${name(101)}       | ${false}
    ${`${name(100)} `} | ${false} | ${name(100)}       | ${true}
  `('vouches for $word in $text (tag: $isTag): $expected', ({ text, isTag, word, expected }) => {
    for (const source of [text, chunkySource(text)]) {
      const token = firstOf(source, isTag);

      expect([token.kind, token.text]).toStrictEqual(['word', word]);
      expect(token.isIdentifier).toBe(expected);
    }
  });

  test('vouches exactly for the words that are identifiers, and no other token', () => {
    const texts = [
      ...CORPUS,
      '{ a: 1, b_c: 2, Tag@1: x, d.e@2: y } @sym @"s" 0x1f 1e5 abc',
      `${name(99)} ${name(100)} ${name(101)} x.y z`
    ];

    for (const text of texts) {
      for (const source of [text, chunkySource(text)]) {
        for (const token of tokensOf(source)) {
          const expected = (token.kind === 'word')
            && IdentifierUtil.isIdentifier(token.text);

          expect([token.text, token.isIdentifier])
            .toStrictEqual([token.text, expected]);
        }
      }
    }
  });

  test.each`
    text                 | message
    ${`@${name(100)}`}   | ${null}
    ${`@${name(101)}`}   | ${`1:2: Invalid symbol: \`@${name(101)}\`.`}
    ${'@a1B2'}           | ${null}
    ${'@a_b'}            | ${'1:2: Invalid symbol: `@a_b`.'}
    ${'@1ab'}            | ${'1:2: Invalid symbol: `@1ab`.'}
  `('takes or refuses the symbol $text as it did without the vouch', ({ text, message }) => {
    for (const source of [text, chunkySource(text)]) {
      const read = () => new ValueTokenizer(new CharStream(source)).next();

      if (message === null) {
        const token = read();
        expect([token.kind, token.value]).toStrictEqual(['symbol', text.slice(1)]);
        expect(token.isIdentifier).toBe(false);
      } else {
        expect(read).toThrow(message);
      }
    }
  });
});

describe('StringTokenizer', () => {
  /**
   * Makes a tokenizer positioned just past the opening quote of the given
   * literal text.
   *
   * @param {string} literal The literal, starting with `"`.
   * @returns {StringTokenizer} The tokenizer.
   */
  const contentsOf = (literal) => {
    const stream = new CharStream(literal);
    stream.advance(); // The opening quote.
    return new StringTokenizer(stream);
  };

  /**
   * Makes a tokenizer positioned at the opening quote of the given literal
   * text, as `readString()` wants.
   *
   * @param {string} literal The literal, starting with `"`.
   * @returns {StringTokenizer} The tokenizer.
   */
  const literalOf = (literal) => new StringTokenizer(new CharStream(literal));

  const describeToken = (token) => `${token.kind}:${JSON.stringify(token.text)}=${JSON.stringify(token.value)}@${token.location.line}:${token.location.column}`;

  test('tokenizes contents as runs, escapes, continuations, and the close quote, located by code point', () => {
    const tokenizer = contentsOf('"a\u{1f600}b\\u{1f389}\\n\\\n x"');
    const tokens    = [];

    for (let token = tokenizer.next(); token.kind !== 'end'; token = tokenizer.next()) {
      tokens.push(describeToken(token));
    }

    expect(tokens).toStrictEqual([
      'chars:"a\u{1f600}b"="a\u{1f600}b"@1:2',
      'escape:"\\\\u{1f389}"="\u{1f389}"@1:5',
      'escape:"\\\\n"="\\n"@1:14',
      'continuation:"\\\\\\n"=""@1:16',
      'chars:" x"=" x"@2:1',
      'closeQuote:"\\""=null@2:3'
    ]);
  });

  test('a continuation also accepts a carriage return and newline', () => {
    const tokenizer = contentsOf('"a\\\r\nb"');
    const tokens    = [];

    for (let token = tokenizer.next(); token.kind !== 'end'; token = tokenizer.next()) {
      tokens.push(describeToken(token));
    }

    expect(tokens).toStrictEqual([
      'chars:"a"="a"@1:2',
      'continuation:"\\\\\\r\\n"=""@1:3',
      'chars:"b"="b"@2:1',
      'closeQuote:"\\""=null@2:2'
    ]);

    const lone = contentsOf('"a\\\rb"');
    lone.next();
    expect(describeToken(lone.next())).toBe('continuation:"\\\\\\r"=""@1:3');
    expect(describeToken(lone.next())).toBe('chars:"b"="b"@2:1');
  });

  test('reads a raw line break in a run as one newline, however written', () => {
    const run = (literal) => contentsOf(literal).next();

    expect(run('"a\nb"').value).toBe('a\nb');
    expect(run('"a\rb"').value).toBe('a\nb');
    expect(run('"a\r\nb"').value).toBe('a\nb');
    expect(run('"a\n\rb"').value).toBe('a\n\nb');
    expect(run('"\r"').value).toBe('\n');

    // The text of the token keeps what was written, and what follows is
    // located on the next line, as with any line break.
    const tokenizer = contentsOf('"a\r\nb"');
    const token     = tokenizer.next();
    expect(token.text).toBe('a\r\nb');
    expect(describeToken(tokenizer.next())).toBe('closeQuote:"\\""=null@2:2');

    // A pair split between chunks is one newline too.
    const stream = new CharStream(['"a\r', '\nb"'][Symbol.iterator]());
    stream.advance();
    expect(new StringTokenizer(stream).next().value).toBe('a\nb');
  });

  test('`readString()` decodes a whole literal', () => {
    const cases = [
      ['""', ''],
      ['"I am stringy!"', 'I am stringy!'],
      ['"quote\\"inside and back\\\\slash"', 'quote"inside and back\\slash'],
      ['"tab\\there, newline\\nthere, cr\\rhere"', 'tab\there, newline\nthere, cr\rhere'],
      ['"esc\\ehere"', 'esc\x1bhere'],
      ['"\u{e9} and \u{1f389} written directly"', '\u{e9} and \u{1f389} written directly'],
      ['"\\u{e9} and \\u{1f389} written as escapes"', '\u{e9} and \u{1f389} written as escapes'],
      ['"a\\u{0}b\\u{dfff}c"', 'a\u{0}b\udfffc'],
      ['"one long line, \\\ncontinued"', 'one long line, continued'],
      ['"x" trailing', 'x']
    ];

    for (const [literal, expected] of cases) {
      expect(literalOf(literal).readString()).toBe(expected);
    }
  });

  test('`readString()` requires the stream to be at an opening quote', () => {
    expect(() => literalOf('x"y"').readString()).toThrow(FabrivalArgumentError);
    expect(() => contentsOf('"abc"').readString()).toThrow(FabrivalArgumentError);
  });

  test('locates a problem at its token', () => {
    const cases = [
      ['"a\\q"',        '1:3: Invalid escape: `\\q`.'],
      ['"\\u{}"',       '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u{zz}"',     '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u41"',       '1:2: Expected `{` after `\\u`.'],
      ['"\\u{110000}"', '1:2: Code point out of range: `\\u{110000}`.'],
      ['"abc',          '1:5: Unterminated string.'],
      ['"abc\\',        '1:5: Unterminated string.'],
      ['"a\u{1f600}\\q"', '1:4: Invalid escape: `\\q`.']
    ];

    for (const [literal, message] of cases) {
      expect(() => literalOf(literal).readString()).toThrow(message);
      // Through `ValueTokenizer` too.
      expect(() => tokensOf(literal)).toThrow(message);
    }
  });
});

describe('the special-context tokenizers', () => {
  test('HexTokenizer reads hex runs and the closing delimiter', () => {
    const stream = new CharStream(' 0102 abCD :]');
    const hex    = new HexTokenizer(stream);

    expect(hex.next()).toMatchObject({ kind: 'hexRun', value: '0102' });
    expect(hex.next()).toMatchObject({ kind: 'hexRun', value: 'abCD' });
    expect(hex.next().isPunctuation(':]')).toBe(true);
    expect(hex.next().kind).toBe('end');
  });

  test('Base64UrlTokenizer reads one run, with `-` and `_` as payload', () => {
    const stream = new CharStream('12-ab_cd :]');
    const b64    = new Base64UrlTokenizer(stream);

    expect(b64.next()).toMatchObject({ kind: 'base64url', value: '12-ab_cd' });
    expect(b64.next().isPunctuation(':]')).toBe(true);
  });

  test('Base64UrlTokenizer takes `+`, `/`, and `=` into the run, for topical errors', () => {
    const b64 = new Base64UrlTokenizer(new CharStream('AB+/== :]'));

    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'AB+/==' });
    expect(b64.next().isPunctuation(':]')).toBe(true);
  });

  test('hand unrecognized text to the fallback tokenizer, and otherwise report the character', () => {
    const stream = new CharStream('"x"');

    expect(new HexTokenizer(stream, new ValueTokenizer(stream)).peek().kind).toBe('string');
    expect(new Base64UrlTokenizer(stream, new ValueTokenizer(stream)).peek().kind).toBe('string');
    expect(() => new HexTokenizer(stream).next()).toThrow('1:1: Unexpected character: `"`.');
  });

  test('several tokenizers share one stream and position', () => {
    const stream = new CharStream('[: 0x 01 :] tail');
    const value  = new ValueTokenizer(stream);
    const hex    = new HexTokenizer(stream, value);

    expect(value.next().isPunctuation('[:')).toBe(true);
    new WhitespaceTokenizer(stream).skip();
    expect(stream.startsWith('0x')).toBe(true); // The parser's marker check.
    stream.advance(2);
    expect(hex.next().value).toBe('01');
    expect(hex.next().isPunctuation(':]')).toBe(true);
    expect(value.next()).toMatchObject({ kind: 'word', text: 'tail' });
  });
});

/**
 * Delivers the text in small chunks of varying sizes (1 to 3 characters,
 * cycling), so that chunk boundaries fall inside tokens.
 *
 * @param {string} text The text.
 * @yields {string} The chunks.
 */
function* chunkySource(text) {
  const sizes = [1, 3, 2, 1, 2, 3];
  let   at    = 0;
  let   n     = 0;

  while (at < text.length) {
    const size = sizes[n++ % sizes.length];
    yield text.slice(at, at + size);
    at += size;
  }
}

const CORPUS = [
  '#Abc@2 [1, "a\\nb\\u{41}", 1.5e-3, -0x1F, +infinity]',
  '[#a.b@1(@x), #"q"{ k: 1 }]',
  '/* c */ [: x: AAEC :] // tail',
  '[: 0x 0102 abCD :]',
  '{ "k": @sym, 10: ##epochNsec(1_000), a: void }',
  '"\u{1f600}" [\n  1,\n  void * 2\n]',
  '##unavailable { reason: "error", errorKind: "network" }',
  '[: "a b": 0x 01  :] ) ##x ]'
];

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
    for (const text of ['[1, "x\\ty", [: 0x 0a0b :], [: h: AQ :], #T@1 { a: 1.5 }, @s, ##epochDay(2)]']) {
      const compact = (value) =>
        Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);
      const whole   = compact(Fval1Parser.parseOne(text));
      const chunky  = compact(Fval1Parser.parseOne(chunkySource(text)));
      expect(chunky).toBe(whole);
    }
    expect(Expression.parse(chunkySource('value [ 1 ] . length')).stepCount).toBe(2);
  });

  test('peeks and resets across chunk boundaries', () => {
    const stream    = new CharStream(chunkySource('[: "a\\"b" :]'));
    const tokenizer = new ValueTokenizer(stream);

    expect(tokenizer.peek().text).toBe('[:');
    expect(tokenizer.next().text).toBe('[:');
    expect(tokenizer.peek().value).toBe('a"b');
    expect(tokenizer.next().value).toBe('a"b');
    expect(tokenizer.next().text).toBe(':]');
    expect(tokenizer.next().kind).toBe('end');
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
      + ' /* a: */ c: [: x: AQ :], "k\\n": 2\n}';

    expect(() => Fval1Parser.parseOne(text))
      .toThrow('3:48: Duplicate key: `k\\n`.');
    expect(() => Fval1Parser.parseOne(chunkySource(text)))
      .toThrow('3:48: Duplicate key: `k\\n`.');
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

describe('Token', () => {
  test('requires a kind', () => {
    const stream = new CharStream('x');
    expect(() => new Token('', 'x', null, 0, stream)).toThrow(FabrivalArgumentError);
    expect(() => new Token(null, 'x', null, 0, stream)).toThrow(FabrivalArgumentError);
    expect(new Token('word', 'x', null, 0, stream).isIdentifier).toBe(false);
    expect(new Token('word', 'x', null, 0, stream, true).isIdentifier).toBe(true);
    expect(ValueTokenizer.PUNCTUATION).toContain('##');
  });

  test('is as-if frozen: getters only, with a frozen location', () => {
    const token = new ValueTokenizer(new CharStream('1')).next();

    // Deliberately not frozen (see the constructor), but no member is a
    // settable field, so the state cannot be changed through the class.
    for (const name of [
      'kind', 'text', 'value', 'position', 'location', 'isIdentifier'
    ]) {
      const descriptor = Object.getOwnPropertyDescriptor(Token.prototype, name);
      expect(descriptor.get).toBeInstanceOf(Function);
      expect(descriptor.set).toBeUndefined();
    }
    expect(Object.keys(token)).toStrictEqual([]);
    expect(Object.isFrozen(token.location)).toBe(true);
  });

  test('is located when asked, by its stream', () => {
    const token = new ValueTokenizer(new CharStream(' \n  abc', 'f')).next();
    expect(token.position).toBe(4);
    expect(token.location).toStrictEqual(locationOf('f', 2, 3));
  });
});

describe('error classes used by the tokenizers', () => {
  test('are the syntax error', () => {
    expect(() => tokensOf('"\\u41"')).toThrow(FabrivalSyntaxError);
  });
});
