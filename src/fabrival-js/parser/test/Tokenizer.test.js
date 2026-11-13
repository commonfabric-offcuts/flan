import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Parser } from '@this/codec-fvj1';
import { JsonParser } from '@this/codec-json';
import { FabricInteger, FabricString } from '@this/data-model';
import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { Expression } from '@this/expression';
import { CharStream, Token } from '@this/lexer';
import { Base64Url, IdentifierUtil, StringUtil } from '@this/util';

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
    const stream = new CharStream(chunkySource('aaaaaaab  ##x'));

    expect(stream.scanRun(/a*/y)).toBe('aaaaaaa');
    expect(stream.scanRun(/a*/y)).toBe('');
    stream.advance();
    stream.skipRun(/ */y);
    expect(stream.match(/##|#/y, 2)).toBe('##');
    expect(stream.match(/##|#/y, 2)).toBeNull();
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
    // Nothing is buffered, so the next chunk is pulled.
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

  test('skips within a line, stopping at a line break outside a comment, and tells where it stopped', () => {
    const skipWithinLine = (text) => {
      const stream    = new CharStream(chunkySource(text));
      const stoppedAt = new WhitespaceTokenizer(stream).skipWithinLine();

      return [stream.position, stoppedAt];
    };

    expect(skipWithinLine(' \t x')).toStrictEqual([3, 'x']);
    expect(skipWithinLine('  \n x')).toStrictEqual([2, '\n']);
    expect(skipWithinLine(' \r\n x')).toStrictEqual([1, '\r']);
    expect(skipWithinLine(' // c\n x')).toStrictEqual([5, '\n']);
    expect(skipWithinLine(' /* a\nb */ x')).toStrictEqual([11, 'x']);
    expect(skipWithinLine(' /* a */ // b')).toStrictEqual([13, '']);
    expect(skipWithinLine(' / x')).toStrictEqual([1, '/']);
    expect(() => skipWithinLine(' /* a\n')).toThrow('1:2: Unterminated block comment.');
  });

  test('requires a stream', () => {
    expect(() => new WhitespaceTokenizer('x')).toThrow(FabrivalArgumentError);
  });
});

describe('ValueTokenizer in line mode', () => {
  /**
   * Reads every token, with line mode turned on at the start.
   *
   * @param {string} text The text.
   * @returns {Array<string>} The tokens, summarized.
   */
  const lineTokensOf = (text) => {
    const stream    = new CharStream(chunkySource(text));
    const tokenizer = new ValueTokenizer(stream);
    const result    = [];

    tokenizer.endAtLineBreaks();
    for (;;) {
      const token = tokenizer.next();
      result.push(`${token.kind}:${token.text}@${token.position}`);
      if (token.kind === 'end') {
        return result;
      }
    }
  };

  test('ends the text at a line break outside a comment, leaving it unconsumed', () => {
    expect(lineTokensOf('a b\nc')).toStrictEqual(['word:a@0', 'word:b@2', 'end:@3']);
    expect(lineTokensOf('a // c\r\nb')).toStrictEqual(['word:a@0', 'end:@6']);
    expect(lineTokensOf('a /* c\n */ b\n')).toStrictEqual(['word:a@0', 'word:b@11', 'end:@12']);
  });

  test('peeks at the end of a line without consuming the line break', () => {
    const stream    = new CharStream('a \n b');
    const tokenizer = new ValueTokenizer(stream);

    tokenizer.endAtLineBreaks();
    tokenizer.next();
    expect(tokenizer.peek().kind).toBe('end');
    expect(tokenizer.next().kind).toBe('end');
    expect(stream.peek()).toBe('\n');
  });

  test('is turned off by an opening delimiter', () => {
    expect(lineTokensOf('a\n')).toStrictEqual(['word:a@0', 'end:@1']);
    expect(lineTokensOf('( a\nb )\nc')).toStrictEqual(
      ['punctuation:(@0', 'word:a@2', 'word:b@4', 'punctuation:)@6', 'word:c@8', 'end:@9']);
    expect(lineTokensOf('{\n}')).toStrictEqual(['punctuation:{@0', 'punctuation:}@2', 'end:@3']);
  });

  test('reads as the ordinary tokenizer does outside line mode', () => {
    const stream    = new CharStream('a\n(b)');
    const tokenizer = new ValueTokenizer(stream);

    expect([1, 2, 3, 4, 5].map(() => tokenizer.next().text))
      .toStrictEqual(['a', '(', 'b', ')', '']);
  });

  test('is turned back on by the closer of the opener that turned it off, and only that one', () => {
    const tokenizer = new ValueTokenizer(new CharStream('(a)\nb'));

    tokenizer.endAtLineBreaks();
    tokenizer.next();
    tokenizer.resumeAtLineBreaks(1);
    expect(tokenizer.next().text).toBe('a');
    expect(tokenizer.next().text).toBe(')');
    tokenizer.resumeAtLineBreaks(0);
    expect(tokenizer.next().kind).toBe('end');
  });
});

describe('ValueTokenizer', () => {
  test('produces punctuation, including the two-character `##`, as single tokens', () => {
    expect(summarize(tokensOf('[{,:*.}]## #'))).toStrictEqual([
      'punctuation:[@1:1', 'punctuation:{@1:2', 'punctuation:,@1:3', 'punctuation::@1:4',
      'punctuation:*@1:5', 'punctuation:.@1:6', 'punctuation:}@1:7', 'punctuation:]@1:8',
      'punctuation:##@1:9', 'punctuation:#@1:12', 'end:@1:13'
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

  test('scans a `[` before an instance or a primitive form as a token of its own', () => {
    expect(summarize(tokensOf('[#T@1(1)]'))).toStrictEqual([
      'punctuation:[@1:1', 'punctuation:#@1:2', 'word:T@1@1:3', 'punctuation:(@1:6',
      'number:1@1:7', 'punctuation:)@1:8', 'punctuation:]@1:9', 'end:@1:10'
    ]);
    expect(summarize(tokensOf('[##x(1)]')).slice(0, 3)).toStrictEqual([
      'punctuation:[@1:1', 'punctuation:##@1:2', 'word:x@1:4'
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

  test('reads a hierarchical tag as one word, only right after `#` or `##`', () => {
    expect(summarize(tokensOf('#a.b.c@2(1)'))).toStrictEqual([
      'punctuation:#@1:1', 'word:a.b.c@2@1:2', 'punctuation:(@1:9',
      'number:1@1:10', 'punctuation:)@1:11', 'end:@1:12'
    ]);
    expect(summarize(tokensOf('##a.b(1)')).slice(0, 2)).toStrictEqual([
      'punctuation:##@1:1', 'word:a.b@1:3'
    ]);
    // A `.` not followed by a word character, or after the version, ends the
    // word.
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

  const quote = (text) => (text === null)
    ? 'null'
    : Fval1Stringifier.stringify(
      new FabricString(text), Fval1Stringifier.COMPACT);

  const describeToken = (token) => `${token.kind}:${quote(token.text)}=${quote(token.value)}@${token.location.line}:${token.location.column}`;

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
  test('HexTokenizer reads hex runs and the closing `]`', () => {
    const stream = new CharStream(' 0102 abCD ]');
    const hex    = new HexTokenizer(stream);

    expect(hex.next()).toMatchObject({ kind: 'hexRun', value: '0102' });
    expect(hex.next()).toMatchObject({ kind: 'hexRun', value: 'abCD' });
    expect(hex.next().isPunctuation(']')).toBe(true);
    expect(hex.next().kind).toBe('end');
  });

  test('Base64UrlTokenizer reads one run, with `-` and `_` as payload', () => {
    const stream = new CharStream('12-ab_cd ]');
    const b64    = new Base64UrlTokenizer(stream);

    expect(b64.next()).toMatchObject({ kind: 'base64url', value: '12-ab_cd' });
    expect(b64.next().isPunctuation(']')).toBe(true);
  });

  test('Base64UrlTokenizer takes `+`, `/`, and `=` into the run, for topical errors', () => {
    const b64 = new Base64UrlTokenizer(new CharStream('AB+/== /C ]'));

    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'AB+/==' });
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: '/C' });
    expect(b64.next().isPunctuation(']')).toBe(true);
  });

  test('Base64UrlTokenizer ends a run at a comment', () => {
    const b64 = new Base64UrlTokenizer(
      new CharStream(chunkySource('AB/* c */CD// c\nE/F/*c*/]')));

    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'AB' });
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'CD' });
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'E/F' });
    expect(b64.next().isPunctuation(']')).toBe(true);
  });

  test.each`
    text                 | hex                       | base64
    ${'fid1: AA'}        | ${['hexRun', 'fid1']}     | ${['base64url', 'fid1']}
    ${'a.b@1: AA'}       | ${['tagRun', 'a.b@1']}    | ${['tagRun', 'a.b@1']}
    ${'fid1@2 : AA'}     | ${['tagRun', 'fid1@2']}   | ${['tagRun', 'fid1@2']}
    ${'a-b.c+d: AA'}     | ${['hexRun', 'a']}        | ${['tagRun', 'a-b.c+d']}
    ${'ab .c'}           | ${['hexRun', 'ab']}       | ${['base64url', 'ab']}
    ${']'}               | ${['punctuation', ']']}   | ${['punctuation', ']']}
  `('reads the first token of a digits form\'s content, which may be a tag: $text', ({ text, hex, base64 }) => {
    const leadOf = (tokenizer) => {
      const token = tokenizer.nextLead();
      return [token.kind, token.text];
    };

    expect(leadOf(new HexTokenizer(new CharStream(text)))).toStrictEqual(hex);
    expect(leadOf(new Base64UrlTokenizer(new CharStream(text))))
      .toStrictEqual(base64);
    expect(leadOf(new HexTokenizer(new CharStream(chunkySource(text)))))
      .toStrictEqual(hex);
  });

  test('HexTokenizer reads the whole runs the stream has buffered as one token, and leaves the rest', () => {
    const stream = new CharStream(
      [' 0102 abCD\n 03', '04 05 /* c */ 06 0g ]'][Symbol.iterator]());
    const hex    = new HexTokenizer(stream);

    expect(hex.nextRuns())
      .toMatchObject({ kind: 'hexRuns', text: '0102 abCD\n ' });
    // A run the buffer cuts off is left to `next()`.
    expect(hex.nextRuns()).toBeNull();
    expect(hex.next()).toMatchObject({ kind: 'hexRun', value: '0304' });
    // A comment ends the runs; one before them is skipped, as before any
    // token.
    expect(hex.nextRuns()).toMatchObject({ text: '05 ' });
    expect(hex.nextRuns()).toMatchObject({ text: '06 ' });
    // A run with a character that is not a hex digit is left to `next()`.
    expect(hex.nextRuns()).toBeNull();
    expect(hex.next()).toMatchObject({ kind: 'hexRun', value: '0g' });
    expect(hex.nextRuns()).toBeNull();
    expect(hex.next().isPunctuation(']')).toBe(true);
  });

  test('Base64UrlTokenizer reads the whole runs the stream has buffered as one token, and leaves the rest', () => {
    const stream = new CharStream(' AQ-_ ID\r\n AB+C AQ== AQ]');
    const b64    = new Base64UrlTokenizer(stream);

    expect(b64.nextRuns())
      .toMatchObject({ kind: 'base64urlRuns', text: 'AQ-_ ID\r\n ' });
    expect(b64.nextRuns()).toBeNull();
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'AB+C' });
    expect(b64.nextRuns()).toBeNull();
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'AQ==' });
    // A run with no whitespace after it.
    expect(b64.nextRuns()).toBeNull();
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'AQ' });
  });

  test('hand unrecognized text to the fallback tokenizer, and otherwise report the character', () => {
    const stream = new CharStream('"x"');

    expect(new HexTokenizer(stream, new ValueTokenizer(stream)).peek().kind).toBe('string');
    expect(new Base64UrlTokenizer(stream, new ValueTokenizer(stream)).peek().kind).toBe('string');
    expect(() => new HexTokenizer(stream).next()).toThrow('1:1: Unexpected character: `"`.');
  });

  test('several tokenizers share one stream and position', () => {
    const stream = new CharStream('#0x [01] tail');
    const value  = new ValueTokenizer(stream);
    const hex    = new HexTokenizer(stream, value);

    expect(value.next().isPunctuation('#')).toBe(true);
    expect(stream.startsWith('0x')).toBe(true); // The parser's base check.
    stream.advance(2);
    expect(value.next().isPunctuation('[')).toBe(true);
    expect(hex.next().value).toBe('01');
    expect(hex.next().isPunctuation(']')).toBe(true);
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
  '/* c */ #0b64 [x: AAEC] // tail',
  '#0x [0102 abCD]',
  '{ "k": @sym, 10: ##epochNsec(1_000), a: void }',
  '"\u{1f600}" [\n  1,\n  void * 2\n]',
  '##unavailable { reason: "error", errorKind: "network" }',
  '#0x ["a b": 01] ) ##x ]'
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
    for (const text of ['[1, "x\\ty", #0x [0a0b], #0b64 [h: AQ], #0b64[], #T@1 { a: 1.5 }, @s, ##epochDay(2)]']) {
      const compact = (value) =>
        Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);
      const whole   = compact(Fval1Parser.parseOne(text));
      const chunky  = compact(Fval1Parser.parseOne(chunkySource(text)));
      expect(chunky).toBe(whole);
    }
    expect(Expression.parse(chunkySource('value [ 1 ] . length')).stepCount).toBe(2);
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
      + ' /* a: */ c: #0b64[x:AQ], "k\\n": 2\n}';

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

describe('BaseTokenizer.atEnd()', () => {
  test('skips what precedes a token, and says whether one follows', () => {
    const stream    = new CharStream('  /* c */ "abc" // d\n  ');
    const tokenizer = new ValueTokenizer(stream);

    expect(tokenizer.atEnd()).toBe(false);
    expect(stream.position).toBe(10);
    expect(tokenizer.next().value).toBe('abc');
    expect(tokenizer.atEnd()).toBe(true);
    expect(tokenizer.next().kind).toBe('end');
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
});

/**
 * Delivers a text in chunks whose sizes come from a seeded generator, from 1
 * to `maxSize`.
 *
 * @param {string} text The text.
 * @param {() => number} random The generator, giving numbers in `[0, 1)`.
 * @param {number} maxSize The largest chunk size.
 * @yields {string} The chunks.
 */
function* randomChunksOf(text, random, maxSize) {
  for (let at = 0; at < text.length; /* empty */) {
    const size = 1 + Math.floor(random() * maxSize);

    yield text.slice(at, at + size);
    at += size;
  }
}

/**
 * Makes a seeded generator of numbers in `[0, 1)`, so that every run is the
 * same.
 *
 * @param {number} seed The seed.
 * @returns {() => number} The generator.
 */
const seededRandom = (seed) => {
  let state = seed;

  return () => {
    state = ((state * 1103515245) + 12345) % 2147483648;
    return state / 2147483648;
  };
};

/**
 * Reads a text with a parser, returning the value written back compactly
 * as FVAL1, or the error message.
 *
 * @param {(source: *, path: ?string, options: object) => *} parseOne The
 *   parser's `parseOne()`.
 * @param {string|Iterator<string>} source The text, or its chunks.
 * @param {object} options The read options.
 * @returns {string} The outcome.
 */
const outcomeOf = (parseOne, source, options) => {
  try {
    const value = parseOne(source, null, options);
    return `value: ${Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT)}`;
  } catch (e) {
    if (!(e instanceof FabrivalSyntaxError)) {
      throw e;
    }

    return `error: ${e.message}`;
  }
};

describe('long tokens across chunk boundaries', () => {
  // Pieces of each kind of token, so that a chunk boundary falls before,
  // after, and inside each: escapes, surrogate pairs (raw and escaped, and
  // lone surrogates), and raw line breaks.
  const FVAL1_STRING_PIECES = [
    'a', 'xyz', 'é', '\u{1f600}', '\\n', '\\\\', '\\"', '\\e', '\\u{1f600}',
    '\\u{41}', '\\u{d800}', '\\u{dc00}', '\r\n', '\r', '\n', '\t', '\\\r\n',
    '\\\n'
  ];
  const JSON_STRING_PIECES = [
    'a', 'xyz', 'é', '\u{1f600}', '\\n', '\\\\', '\\"', '\\/', '\\u00e9',
    '\\ud83d\\ude00', '\\ud83d', '\\ude00'
  ];
  const HEX_PIECES    = ['ab', '0F', '9', 'c', ' ', '\n', '  ', '/* c */'];
  const BASE64_PIECES = ['AQID', 'BAUG', '-_-_', 'zz', ' ', '\n'];

  /**
   * Makes a text from random pieces.
   *
   * @param {() => number} random The generator.
   * @param {ReadonlyArray<string>} pieces The pieces.
   * @param {number} count How many.
   * @returns {string} The text.
   */
  const piecesOf = (random, pieces, count) =>
    Array.from({ length: count },
      () => pieces[Math.floor(random() * pieces.length)]).join('');

  /**
   * Makes the texts to read: well-formed tokens of every long kind, and
   * malformed ones (cut short, or with a bad character inside).
   *
   * @param {number} seed The seed.
   * @param {string} format `fval1`, `json`, or `fvj1`.
   * @returns {Array<string>} The texts.
   */
  const textsOf = (seed, format) => {
    const random = seededRandom(seed);
    const digits = (alphabet, count) => piecesOf(random, [...alphabet], count);
    const result = [];

    for (let i = 0; i < 6; i++) {
      const count = 5 + Math.floor(random() * 30);

      switch (format) {
        case 'fval1': {
          result.push(
            `"${piecesOf(random, FVAL1_STRING_PIECES, count)}"`,
            `#0x [${piecesOf(random, HEX_PIECES, count)}]`,
            `#0b64 [${piecesOf(random, BASE64_PIECES, count)}]`,
            `-${digits('123456789', 1)}${digits('0123456789_', count)}1`,
            `0x${digits('0123456789abcdefABCDEF_', count)}f`);
          break;
        }

        case 'json': {
          result.push(
            `"${piecesOf(random, JSON_STRING_PIECES, count)}"`,
            `-${digits('123456789', 1)}${digits('0123456789', count % 20)}.5e-3`);
          break;
        }

        case 'fvj1': {
          result.push(
            `fvj1:"${piecesOf(random, JSON_STRING_PIECES, count)}"`,
            `fvj1:{"/Bytes@1":"${piecesOf(random, ['AQID', 'BAUG', '-_-_'], count)}"}`,
            `fvj1:{"/BigInt@1":"${piecesOf(random, ['AQID', 'f39_'], count)}"}`);
          break;
        }
      }
    }

    // Malformed: each text cut short, and with a bad character or escape
    // put inside it.
    for (const text of [...result]) {
      const at = 1 + Math.floor(random() * (text.length - 2));
      const bad = ['\\q', '\x01', 'g', '+', '\\u{110000}', '"'][Math.floor(random() * 6)];

      result.push(text.slice(0, at), `${text.slice(0, at)}${bad}${text.slice(at)}`);
    }

    return result;
  };

  const READERS = [
    {
      format:   'fval1',
      parseOne: (source, path, options) =>
        Fval1Parser.parseOne(source, path, options)
    },
    {
      format:   'json',
      parseOne: (source, path, options) =>
        JsonParser.parseOne(source, path, options)
    },
    {
      format:   'fvj1',
      parseOne: (source, path, options) =>
        Fvj1Parser.parseOne(source, path, options)
    }
  ];

  describe.each(READERS)('$format', ({ format, parseOne }) => {
    test('reads the same split at every position as in one chunk', () => {
      for (const text of textsOf(1, format)) {
        for (const options of [{}, { errors: 'minimal' }]) {
          const whole = outcomeOf(parseOne, text, options);

          for (let at = 1; at < text.length; at++) {
            const halves  = [text.slice(0, at), text.slice(at)];
            const outcome =
              outcomeOf(parseOne, halves[Symbol.iterator](), options);

            expect({ text, at, outcome })
              .toStrictEqual({ text, at, outcome: whole });
          }
        }
      }
    });

    test('reads the same in random small chunks as in one', () => {
      const random = seededRandom(2);

      for (let seed = 10; seed < 40; seed++) {
        for (const text of textsOf(seed, format)) {
          const whole = outcomeOf(parseOne, text, {});

          for (const maxSize of [1, 3, 7]) {
            const chunks = randomChunksOf(text, random, maxSize);

            expect({ text, outcome: outcomeOf(parseOne, chunks, {}) })
              .toStrictEqual({ text, outcome: whole });
          }
        }
      }
    });
  });

  test('reads a token of many 64 KiB chunks, and reports one cut short where it ends', () => {
    const piece  = 'ab\\n\u{1f600}\r\n';
    const body   = piece.repeat(70000);
    const text   = `"${body}"`;
    const chunks = (t) => randomChunksOf(t, seededRandom(3), 65536);

    const fval1 = Fval1Parser.parseOne(chunks(text));
    const json  =
      JsonParser.parseOne(chunks(`"${'ab\\n\u{1f600}'.repeat(70000)}"`));

    expect(fval1.equals(new FabricString('ab\n\u{1f600}\n'.repeat(70000))))
      .toBe(true);
    expect(json.equals(new FabricString('ab\n\u{1f600}'.repeat(70000))))
      .toBe(true);
    expect(() => Fval1Parser.parseOne(chunks(`"${body}`)))
      .toThrow('70001:1: Unterminated string.');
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

describe('tokens and integers past this implementation\'s limits', () => {
  // The limits are lowered, as no test can make strings or integers of the
  // real size; the checks are the same.
  const withMaxLength = (fn) => StringUtil._testing_withMaxLength(10, fn);
  const withMaxBits   = (fn) => FabricInteger._testing_withMaxBits(8, fn);
  const TOKEN_TOO_LONG = 'Token too long: more than 10 UTF-16 code units.';
  const TOO_LARGE      = 'Integer too large: more than 8 bits.';
  const writtenOf      =
    (value) => Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);

  describe('a token longer than a string can be', () => {
    test.each`
    text                        | written
    ${'"aaaaaaaa"'}             | ${'"aaaaaaaa"'}
    ${'"\\n\\n\\n\\n"'} | ${'"\\n\\n\\n\\n"'}
    ${'@"aaaaaaa"'}             | ${'@aaaaaaa'}
    ${'0b11111111'}             | ${'255'}
    `('is not refused at the limit: `$text`', ({ text, written }) => {
      withMaxLength(() => {
        for (const source of [text, chunkySource(text)]) {
          expect(writtenOf(Fval1Parser.parseOne(source))).toBe(written);
        }
      });
    });

    test.each`
    text
    ${'"aaaaaaaaa"'}
    ${'"\\n\\n\\n\\n\\n"'}
    ${'"\\u{000000041}"'}
    ${'@"aaaaaaaa"'}
    ${'{"aaaaaaaaa": 1}'}
    ${'0b111111111'}
    ${'abcdefghijk'}
    `('is refused, located at its start: `$text`', ({ text }) => {
      const at = text.startsWith('{') ? 2 : 1;

      withMaxLength(() => {
        for (const source of [text, chunkySource(text)]) {
          expect(() => Fval1Parser.parseOne(source, 'f'))
            .toThrow(`f:1:${at}: ${TOKEN_TOO_LONG}`);
        }
      });
    });

    test('is refused in JSON and FVJ1', () => {
      withMaxLength(() => {
        expect(() => JsonParser.parseOne(chunkySource('\n "aaaaaaaaa"')))
          .toThrow(`2:2: ${TOKEN_TOO_LONG}`);
        expect(() => Fvj1Parser.parseOne(chunkySource('fvj1:["aaaaaaaaa"]')))
          .toThrow(`1:7: ${TOKEN_TOO_LONG}`);
      });
    });

    test('is refused without a location with minimal errors', () => {
      withMaxLength(() => {
        const options = { errors: 'minimal' };

        expect(() => Fval1Parser.parseOne(chunkySource('"aaaaaaaaa"'), 'f', options))
          .toThrow(new RegExp(`^${TOKEN_TOO_LONG.replaceAll('.', '\\.')}$`));
      });
    });

    test('is refused soon after it passes the limit, before the text ends', () => {
      function* endless() {
        yield '"';
        for (;;) {
          yield 'aaaa';
        }
      }

      withMaxLength(() => {
        expect(() => Fval1Parser.parseOne(endless())).toThrow(TOKEN_TOO_LONG);
      });
    });

    test('is unterminated if the text ends before it passes the limit', () => {
      withMaxLength(() => {
        expect(() => Fval1Parser.parseOne(chunkySource('"aaaaaaaa')))
          .toThrow('1:10: Unterminated string.');
        expect(() => Fval1Parser.parseOne(chunkySource('"aaaaaaaaaaaa')))
          .toThrow(`1:1: ${TOKEN_TOO_LONG}`);
      });
    });

    test('is refused by the stream for any tokenizer', () => {
      withMaxLength(() => {
        const stream = new CharStream(chunkySource(' abcdefghijk'));

        stream.advance();
        stream.startToken();
        stream.skipRun(/[a-z]*/y);
        expect(() => stream.tokenText()).toThrow(`1:2: ${TOKEN_TOO_LONG}`);
      });
    });
  });

  test.each`
  text                                 | at
  ${'#0x [abab abab abab]'}           | ${16}
  ${'#0b64 [AAAA AAAA AAAA]'}         | ${18}
  ${'#0b64 [x: AAAA AAAA AAAA]'}      | ${21}
  `('a `bytes` or `hash` value whose digits, taken together, are too long is refused at the run that passes the limit: `$text`', ({ text, at }) => {
    withMaxLength(() => {
      expect(() => Fval1Parser.parseOne(text))
        .toThrow(`1:${at}: Payload too long: more than 10 digits.`);
      expect(Fval1Parser.parseOne(text.replace(/ [^ ]*\]$/, ']')))
        .toBeDefined();
    });
  });

  test.each`
  text                                        | at
  ${'#0x [1 2 3 4 5 6 7 8 9 a b]'}           | ${26}
  ${'#0x [1 2 3 4 5 6 7 8 9 a b c d e f]'}   | ${26}
  ${'#0b64 [A A A A A A A A A A A A]'}       | ${28}
  ${'#0b64 [x: A A A A A A A A A A A A A A]'} | ${31}
  `('a `bytes` or `hash` value of many runs is refused at the run that passes the limit, however many are read at once: `$text`', ({ text, at }) => {
    withMaxLength(() => {
      for (const source of [text, chunkySource(text)]) {
        expect(() => Fval1Parser.parseOne(source))
          .toThrow(`1:${at}: Payload too long: more than 10 digits.`);
      }
    });
  });

  test('a record whose text is too long to keep has a repeated key located at its start', () => {
    const text = '{a: 1, a: 2}';

    expect(() => Fval1Parser.parseOne(text)).toThrow('1:8: Duplicate key');
    withMaxLength(() => {
      expect(() => Fval1Parser.parseOne(text)).toThrow('1:1: Duplicate key');
    });
  });

  test.each`
  length
  ${3}
  ${255}
  ${256}
  ${(64 * 1024) + 10}
  `('reads a hex or binary literal of $length digits, short or long, and refuses one with anything else among them', ({ length }) => {
    const hex     = '1' + 'f'.repeat(length - 1);
    const bin     = '1' + '0'.repeat(length - 1);
    const valueOf = (text) =>
      /** @type {FabricInteger} */ (Fval1Parser.parseOne(text)).value;

    expect(valueOf(`0x${hex}`)).toBe(BigInt(`0x${hex}`));
    expect(valueOf(`-0X${hex.toUpperCase()}`)).toBe(-BigInt(`0x${hex}`));
    expect(valueOf(`0b${bin}`)).toBe(BigInt(`0b${bin}`));
    expect(valueOf(`0x${hex.slice(0, 2)}_${hex.slice(2)}`))
      .toBe(BigInt(`0x${hex}`));

    // Positions at the ends, the middle, and around 64 Ki digits in, where
    // a long literal's digits are split to be checked.
    const positions = [0, 1, length >> 1, length - 2, length - 1]
      .concat((length > (64 * 1024)) ? [(64 * 1024) - 1, 64 * 1024] : []);

    for (const at of positions) {
      for (const [prefix, digits, bad] of [['0x', hex, 'g'], ['0b', bin, '2']]) {
        const text = `${prefix}${digits.slice(0, at)}${bad}${digits.slice(at + 1)}`;

        expect(() => Fval1Parser.parseOne(text))
          .toThrow(`1:1: Invalid number: \`${text}\`.`);
      }
    }

    expect(() => Fval1Parser.parseOne(`0x${hex}_`))
      .toThrow(`1:1: Invalid number: \`0x${hex}_\`.`);
  });

  describe('an integer of more bits than an integer can have', () => {
    test.each`
    text                        | written
    ${'255'}                    | ${'255'}
    ${'-255'}                   | ${'-255'}
    ${'0xff'}                   | ${'255'}
    ${'-0xFF'}                  | ${'-255'}
    ${'0x000000000000000000ff'} | ${'255'}
    ${'0b1111_1111'}            | ${'255'}
    ${'2_5_5'}                  | ${'255'}
    `('is not refused at the limit: `$text`', ({ text, written }) => {
      withMaxBits(() => {
        expect(writtenOf(Fval1Parser.parseOne(text))).toBe(written);
      });
    });

    test.each`
    text                | at
    ${'256'}            | ${1}
    ${'-256'}           | ${1}
    ${'0x100'}          | ${1}
    ${'0x0000000000100'} | ${1}
    ${'0b1_0000_0000'}  | ${1}
    ${'99999999999'}    | ${1}
    ${'[1, 0x1ff]'}     | ${5}
    ${'##epochNsec(-0x1_00)'} | ${13}
    `('is refused, located at the literal: `$text`', ({ text, at }) => {
      withMaxBits(() => {
        expect(() => Fval1Parser.parseOne(text, 'f'))
          .toThrow(`f:1:${at}: ${TOO_LARGE}`);
      });
    });

    test('is refused without a location with minimal errors', () => {
      withMaxBits(() => {
        expect(() => Fval1Parser.parseOne('0x100', 'f', { errors: 'minimal' }))
          .toThrow(new RegExp(`^${TOO_LARGE.replaceAll('.', '\\.')}$`));
      });
    });

    test.each`
    state    | written
    ${'AP8'} | ${'255'}
    ${'_wE'} | ${'-255'}
    ${'AQA'} | ${null}
    ${'_wA'} | ${null}
    ${'_v8'} | ${null}
    `('is refused in an FVJ1 state past the limit: `$state`', ({ state, written }) => {
      const text = `fvj1:{"/BigInt@1":"${state}"}`;

      withMaxBits(() => {
        if (written === null) {
          expect(() => Fvj1Parser.parseOne(text))
            .toThrow(`1:19: ${TOO_LARGE}`);
        } else {
          expect(writtenOf(Fvj1Parser.parseOne(text))).toBe(written);
        }
      });
    });
  });
});

describe('the digits of a `bytes` or `hash` value in many runs', () => {
  /**
   * Makes a deterministic pseudo-random number generator: Tommy Ettinger's
   * `mulberry32`, as in the benchmark documents.
   *
   * @param {number} seed The seed.
   * @returns {() => number} A function returning floats in `[0, 1)`.
   */
  function randomFrom(seed) {
    let state = seed >>> 0;

    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Splits text into chunks of a given size.
   *
   * @param {string} text The text.
   * @param {number} size The size.
   * @returns {Iterator<string>} The chunks.
   */
  const chunksOf = (text, size) => {
    const chunks = [];

    for (let at = 0; at < text.length; at += size) {
      chunks.push(text.slice(at, at + size));
    }

    return chunks[Symbol.iterator]();
  };

  /**
   * Lays digits out in runs of random lengths, separated by a random choice
   * of whitespace and comments.
   *
   * @param {string} digits The digits.
   * @param {() => number} random The generator.
   * @param {number} most The longest run.
   * @returns {string} The text.
   */
  const raggedOf = (digits, random, most) => {
    const separators = [' ', '\n  ', '\r\n', '\t', ' /* c */ ', ' // c\n'];
    let   result     = '';

    for (let at = 0; at < digits.length;) {
      const length = 1 + Math.floor(random() * most);

      result += digits.slice(at, at + length)
        + separators[Math.floor(random() * separators.length)];
      at += length;
    }

    return result;
  };

  const random = randomFrom(58);
  const bytes  =
    Uint8Array.from({ length: 3000 }, () => Math.floor(random() * 256));
  const hex    = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const b64    = Base64Url.encode(bytes);
  const mixed  = hex.replace(/[a-f]/g, (c, i) => ((i % 3) ? c : c.toUpperCase()));

  test.each`
  what                              | text
  ${'one run'}                      | ${`#0x[${hex}]`}
  ${'groups of 8, lines of 64'}     | ${`#0x [\n${hex.replace(/.{1,64}/g, (l) => `  ${l.replace(/(.{8})(?=.)/g, '$1 ')}\n`)}]`}
  ${'uppercase groups'}             | ${`#0x [${hex.toUpperCase().replace(/(.{8})/g, '$1 ')}]`}
  ${'mixed case, ragged runs'}      | ${`#0x [${raggedOf(mixed, random, 11)}]`}
  ${'single digits'}                | ${`#0x [${hex.split('').join(' ')}]`}
  ${'base64, one run'}              | ${`#0b64[${b64}]`}
  ${'base64, lines of 48'}          | ${`#0b64 [\n${b64.replace(/.{1,48}/g, '  $&\n')}]`}
  ${'base64, ragged runs'}          | ${`#0b64 [${raggedOf(b64, random, 7)}]`}
  ${'a hash, one run'}              | ${`#0b64[x:${b64}]`}
  ${'a hash, ragged runs'}          | ${`#0b64 [x: ${raggedOf(b64, random, 5)}]`}
  ${'a hash, lines of 48'}          | ${`#0b64 [x:\n${b64.replace(/.{1,48}/g, '  $&\n')}]`}
  ${'a hash in hex, ragged runs'}   | ${`#0x [ a.b@1 /* c */ : ${raggedOf(mixed, random, 11)}]`}
  `('reads the same bytes in every chunking: $what', ({ text }) => {
    for (const source of [text, chunkySource(text), chunksOf(text, 7),
      chunksOf(text, 100), chunksOf(text, 1000)]) {
      const value = /** @type {*} */ (Fval1Parser.parseOne(source));
      const read  = (value.typeName === 'hash') ? value.bytes.value : value.value;

      expect([...read]).toStrictEqual([...bytes]);
    }
  });

  test.each`
  what                                       | text                                                | message
  ${'an odd count, mixed case, after many runs'} | ${`#0x [${raggedOf(mixed.slice(0, 501), random, 9)}]`} | ${`1:6: Odd number of hex digits: \`${mixed.slice(0, 501)}\`.`}
  ${'a bad digit after many runs'}           | ${`#0x [${'ab '.repeat(20)}0g]`}                 | ${'1:66: Invalid hex digits: `0g`.'}
  ${'a bad digit in a long run after many'}  | ${`#0x [${'ab '.repeat(20)}${'0'.repeat(300)}_]`} | ${`1:66: Invalid hex digits: \`${'0'.repeat(300)}_\`.`}
  ${'a comma after many runs'}               | ${`#0x [${'ab '.repeat(20)},]`}                  | ${'1:66: Unexpected token `,`; expected hex digits or `]`.'}
  ${'a colon after many runs'}               | ${`#0x [${'ab '.repeat(20)}:]`}                  | ${'1:66: Unexpected token `:`; expected hex digits or `]`.'}
  ${'a standard character after many runs'}  | ${`#0b64 [${'AQID '.repeat(20)}A+ AQ]`}          | ${'1:8: Invalid base64 payload: `+` is a standard base64 character; base64url uses `-` and `_`.'}
  ${'padding after many runs'}               | ${`#0b64 [${'AQID '.repeat(20)}AQ==]`}           | ${'1:8: Invalid base64 payload: Padding is not allowed.'}
  ${'a bad length after many runs'}          | ${`#0b64 [${'AQID '.repeat(20)}A]`}              | ${'1:8: Invalid base64 payload: Invalid base64url length.'}
  ${'leftover bits after many runs'}         | ${`#0b64 [x: ${'AQID '.repeat(20)}AB]`}          | ${'1:11: Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.'}
  `('reports the same error in every chunking: $what', ({ text, message }) => {
    for (const source of [text, chunkySource(text), chunksOf(text, 7),
      chunksOf(text, 100)]) {
      expect(() => Fval1Parser.parseOne(source)).toThrow(message);
    }
  });
});
