import { FlanSyntaxError } from '@this/error';
import { CharStream, Token } from '@this/lexer';
import { IdentifierUtil } from '@this/text-syntax';
import { chunkySource } from 'flan-tester/unit/chunkySource.js';

import { ValueTokenizer } from '#x/ValueTokenizer';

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

describe('ValueTokenizer', () => {
  test('produces punctuation as single tokens', () => {
    expect(summarize(tokensOf('[{,:*.};]# #'))).toStrictEqual([
      'punctuation:[@1:1', 'punctuation:{@1:2', 'punctuation:,@1:3', 'punctuation::@1:4',
      'punctuation:*@1:5', 'punctuation:.@1:6', 'punctuation:}@1:7', 'punctuation:;@1:8',
      'punctuation:]@1:9', 'punctuation:#@1:10', 'punctuation:#@1:12', 'end:@1:13'
    ]);
  });

  test('reads a run of dots as one `.` each, since FVAL has no `...`', () => {
    expect(summarize(tokensOf('[...x]'))).toStrictEqual([
      'punctuation:[@1:1', 'punctuation:.@1:2', 'punctuation:.@1:3', 'punctuation:.@1:4',
      'word:x@1:5', 'punctuation:]@1:6', 'end:@1:7'
    ]);
  });

  test('begins no token with a `/`, a comment aside', () => {
    expect(() => tokensOf('/x')).toThrow('Unexpected character: `/`.');
    expect(() => tokensOf('/"x"')).toThrow('Unexpected character: `/`.');
    expect(() => tokensOf('/ x')).toThrow('Unexpected character: `/`.');
    expect(summarize(tokensOf('// c\n/* d */x'))).toStrictEqual([
      'word:x@2:8', 'end:@2:9'
    ]);
  });

  test('scans a `[` before a pickle as a token of its own', () => {
    expect(summarize(tokensOf('[#T@1(1)]'))).toStrictEqual([
      'punctuation:[@1:1', 'punctuation:#@1:2', 'word:T@1@1:3', 'punctuation:(@1:6',
      'number:1@1:7', 'punctuation:)@1:8', 'punctuation:]@1:9', 'end:@1:10'
    ]);
  });

  test('classifies numbers, keeping a malformed one as a token with no value', () => {
    const [a, b, c, d, e, f] = tokensOf('12 1.5 -0x1f +infinity 007 1_.5');

    expect([a.kind, a.value]).toStrictEqual(['number', 12n]);
    expect([b.kind, b.value]).toStrictEqual(['number', 1.5]);
    expect([c.kind, c.value]).toStrictEqual(['number', -31n]);
    expect([d.kind, d.value]).toStrictEqual(['number', Infinity]);
    expect([e.kind, e.text, e.value]).toStrictEqual(['number', '007', null]);
    expect([f.kind, f.text, f.value]).toStrictEqual(['number', '1_.5', null]);
    expect(tokensOf('1e-5')[0].value).toBe(0.00001);
    expect(tokensOf('.')[0].kind).toBe('punctuation');
  });

  test('takes a `.` into a number only where a digit directly follows it', () => {
    expect(summarize(tokensOf('1..2'))).toStrictEqual([
      'number:1@1:1', 'punctuation:.@1:2', 'punctuation:.@1:3', 'number:2@1:4',
      'end:@1:5'
    ]);
    expect(summarize(tokensOf('1.5..'))).toStrictEqual([
      'number:1.5@1:1', 'punctuation:.@1:4', 'punctuation:.@1:5', 'end:@1:6'
    ]);
    expect(summarize(tokensOf('1. 2.e5'))).toStrictEqual([
      'number:1@1:1', 'punctuation:.@1:2', 'number:2@1:4', 'punctuation:.@1:5',
      'word:e5@1:6', 'end:@1:8'
    ]);
    expect(summarize(tokensOf('.5 1.class 1.5.class 1._5'))).toStrictEqual([
      'punctuation:.@1:1', 'number:5@1:2', 'number:1@1:4', 'punctuation:.@1:5',
      'word:class@1:6', 'number:1.5@1:12', 'punctuation:.@1:15',
      'word:class@1:16', 'number:1@1:22', 'punctuation:.@1:23', 'word:_5@1:24',
      'end:@1:26'
    ]);
    expect(summarize(tokensOf('1.2.3 -.5'))).toStrictEqual([
      'number:1.2.3@1:1', 'number:-.5@1:7', 'end:@1:10'
    ]);
    expect(tokensOf('1.2.3')[0].value).toBe(null);
    expect(tokensOf('-.5')[0].value).toBe(null);
    expect(tokensOf('1.0')[0].value).toBe(1);
  });

  test('begins a number token with every sign, as FVAL has no sign punctuation', () => {
    expect(summarize(tokensOf('-x + 1 -(1) --1 -'))).toStrictEqual([
      'number:-x@1:1', 'number:+@1:4', 'number:1@1:6', 'number:-@1:8',
      'punctuation:(@1:9', 'number:1@1:10', 'punctuation:)@1:11',
      'number:-@1:13', 'number:-1@1:14', 'number:-@1:17', 'end:@1:18'
    ]);
    expect(tokensOf('-x')[0].value).toBe(null);
    expect(tokensOf('+1')[0].value).toBe(1n);
  });

  test.each`
    text            | tokens
    ${'1+1'}        | ${['1', '+1']}
    ${'1-1'}        | ${['1', '-1']}
    ${'-1-1'}       | ${['-1', '-1']}
    ${'1.5-3'}      | ${['1.5', '-3']}
    ${'0.5-0.5'}    | ${['0.5', '-0.5']}
    ${'1_000+2'}    | ${['1_000', '+2']}
    ${'1e5+1'}      | ${['1e5', '+1']}
    ${'1e+5'}       | ${['1e+5']}
    ${'1E-5'}       | ${['1E-5']}
    ${'-1.5e+3'}    | ${['-1.5e+3']}
    ${'1e+5-3'}     | ${['1e+5', '-3']}
    ${'1e+5e+3'}    | ${['1e+5e', '+3']}
    ${'1e+'}        | ${['1e+']}
    ${'1e-x'}       | ${['1e-x']}
    ${'0x1e+5'}     | ${['0x1e', '+5']}
    ${'-0X1E-5'}    | ${['-0X1E', '-5']}
    ${'0b1+1'}      | ${['0b1', '+1']}
    ${'0b1e+1'}     | ${['0b1e', '+1']}
    ${'1+'}         | ${['1', '+']}
    ${'1+a'}        | ${['1', '+a']}
    ${'+-1'}        | ${['+', '-1']}
    ${'--1'}        | ${['-', '-1']}
    ${'1+infinity'} | ${['1', '+infinity']}
    ${'1-nan'}      | ${['1', '-nan']}
    ${'1x'}         | ${['1x']}
    ${'1e'}         | ${['1e']}
  `('takes a sign into a number token only at its start or in its exponent: $text', ({ text, tokens }) => {
    const all = tokensOf(text);

    expect(all.slice(0, -1).map((t) => `${t.kind}:${t.text}`))
      .toStrictEqual(tokens.map((t) => `number:${t}`));
  });

  test('gives the values of numbers which a sign separates', () => {
    expect(tokensOf('1+1').map((t) => t.value)).toStrictEqual([1n, 1n, null]);
    expect(tokensOf('1.5-3').map((t) => t.value))
      .toStrictEqual([1.5, -3n, null]);
    expect(tokensOf('0x1e+5').map((t) => t.value))
      .toStrictEqual([30n, 5n, null]);
    expect(tokensOf('1e+5-3').map((t) => t.value))
      .toStrictEqual([100000, -3n, null]);
    expect(tokensOf('1e+5e+3').map((t) => t.value))
      .toStrictEqual([null, 3n, null]);
  });

  test('locates a token which a sign begins after a number', () => {
    expect(summarize(tokensOf('12+3 -x'))).toStrictEqual([
      'number:12@1:1', 'number:+3@1:3', 'number:-x@1:6', 'end:@1:8'
    ]);
  });

  test('reads an exponent whose sign begins a chunk, and a sign after a number likewise', () => {
    const tokensOfChunks = (chunks) => {
      const tokenizer =
        new ValueTokenizer(new CharStream(chunks[Symbol.iterator]()));
      const result    = [];

      for (;;) {
        const token = tokenizer.next();
        if (token.kind === 'end') {
          return result.map((t) => t.text);
        }
        result.push(token);
      }
    };

    expect(tokensOfChunks(['1e', '+5'])).toStrictEqual(['1e+5']);
    expect(tokensOfChunks(['1e+', '5'])).toStrictEqual(['1e+5']);
    expect(tokensOfChunks(['1', '+5'])).toStrictEqual(['1', '+5']);
    expect(tokensOfChunks(['1', '2', '-', '5'])).toStrictEqual(['12', '-5']);
  });

  test('reads a number whose dot ends or begins a chunk', () => {
    const textsOfChunks = (chunks) =>
      tokensOf(chunks[Symbol.iterator]()).slice(0, -1).map((t) => t.text);

    expect(textsOfChunks(['1.', '5'])).toStrictEqual(['1.5']);
    expect(textsOfChunks(['1', '.5'])).toStrictEqual(['1.5']);
    expect(textsOfChunks(['1.', 'x'])).toStrictEqual(['1', '.', 'x']);
    expect(textsOfChunks(['1', '.', '.2'])).toStrictEqual(['1', '.', '.', '2']);
  });

  test('decodes strings and keeps their source text', () => {
    const [token] = tokensOf('"a\\nb\\u{41}"');

    expect(token.kind).toBe('string');
    expect(token.value).toBe('a\nbA');
    expect(token.text).toBe('"a\\nb\\u{41}"');
    expect(() => tokensOf('"\\q"')).toThrow('1:2: Invalid escape: `\\q`.');
    expect(() => tokensOf('"abc')).toThrow('1:5: Unterminated string.');
  });

  test('reads words, with a pickle tag version as part of the word', () => {
    expect(summarize(tokensOf('true Abc@2 x_1'))).toStrictEqual([
      'word:true@1:1', 'word:Abc@2@1:6', 'word:x_1@1:12', 'end:@1:15'
    ]);
  });

  test('reads a hierarchical tag as one word, only right after `#`', () => {
    expect(summarize(tokensOf('#a.b.c@2(1)'))).toStrictEqual([
      'punctuation:#@1:1', 'word:a.b.c@2@1:2', 'punctuation:(@1:9',
      'number:1@1:10', 'punctuation:)@1:11', 'end:@1:12'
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
    // Elsewhere a `.` after a word is its own token (as in a getter call), and
    // a float is still a number.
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

  test.each`
    text                | skip
    ${'# a.b'}          | ${0}
    ${'#/* c */a.b'}    | ${0}
    ${'#0x a.b'}        | ${2}
    ${'#base64 a.b@1'}  | ${6}
    ${'#quant a.b'}     | ${5}
    ${'#.a.b'}          | ${1}
  `('reads a word as an ordinary one when it does not begin right after `#`: $text', ({ text, skip }) => {
    // `skip` is how much text the parser reads past the `#` itself (a base,
    // the word `quant`, a message's `.`) before it reads the next token.
    const stream    = new CharStream(text);
    const tokenizer = new ValueTokenizer(stream);

    expect(tokenizer.next().text).toBe('#');
    stream.advance(skip);
    expect(tokenizer.peek().text).toBe('a');
    expect(tokenizer.next().text).toBe('a');
    expect(tokenizer.next().text).toBe('.');
  });

  test('peeks at malformed text without throwing, and throws once it is read', () => {
    const tokenizer = new ValueTokenizer(new CharStream('a "b'));
    expect(tokenizer.next().text).toBe('a');

    const token = tokenizer.peek();
    expect(token.kind).toBe('malformed');
    expect(token.value).toBeInstanceOf(FlanSyntaxError);

    expect(() => tokenizer.next()).toThrow(token.value.message);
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

  test.each`
    text
    ${'a.b'}
    ${'a.b #c'}
    ${'a.b // c'}
  `('reads a word as an ordinary one again after reading ahead from a tag\'s place, once its state is restored: $text', ({ text }) => {
    const stream    = new CharStream(text);
    const tokenizer = new ValueTokenizer(stream);
    const state     = tokenizer.saveState();
    const mark      = stream.mark();

    tokenizer.expectTag();
    expect(tokenizer.next().text).toBe('a.b');
    tokenizer.next();
    mark.reset();
    tokenizer.restoreState(state);
    expect(tokenizer.next().text).toBe('a');
    expect(tokenizer.next().text).toBe('.');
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
      'Tag@1', 'com.example.Draft', 'a.b.c@2', 'sym@1', 'sym.x@2'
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
    ${'@1_'}     | ${'1:2: Invalid symbol: `@1_`.'}
    ${'@a._1.2'} | ${'1:2: Invalid symbol: `@a._1.2`.'}
    ${'@.a'}     | ${'1:2: Expected an identifier.'}
  `('throws a syntax error for the symbol $text', ({ text, message }) => {
    expect(() => tokensOf(text)).toThrow(message);
  });

  test('reads a word that begins with `_`, which no number does', () => {
    expect(summarize(tokensOf('_ _1 __ _a_ 1_0 -_1'))).toStrictEqual([
      'word:_@1:1', 'word:_1@1:3', 'word:__@1:6', 'word:_a_@1:9',
      'number:1_0@1:13', 'number:-_1@1:17', 'end:@1:20'
    ]);
  });

  test('reads a symbol whose name has `_` in it', () => {
    expect(tokensOf('@_ @a_b @_x.y_@1').map((t) => [t.kind, t.value]))
      .toStrictEqual([
        ['symbol', '_'], ['symbol', 'a_b'], ['symbol', '_x.y_@1'], ['end', null]
      ]);
  });

  test('reports a character which begins no token', () => {
    expect(() => tokensOf("'x'")).toThrow("1:1: Unexpected character: `'`.");
    expect(() => tokensOf('~')).toThrow('1:1: Unexpected character: `~`.');
    expect(() => tokensOf('\u{1f600}')).toThrow('1:1: Unexpected character: `\u{1f600}`.');
    expect(() => tokensOf('\ud800x')).toThrow('1:1: Unexpected character: `\\u{d800}`.');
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

describe('ValueTokenizer, flagging identifiers', () => {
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
    ${'a_b'}           | ${false} | ${'a_b'}           | ${true}
    ${'ab_'}           | ${true}  | ${'ab_'}           | ${true}
    ${'a1_2b'}         | ${false} | ${'a1_2b'}         | ${true}
    ${'_'}             | ${false} | ${'_'}             | ${true}
    ${'_1'}            | ${true}  | ${'_1'}            | ${true}
    ${'_a.b'}          | ${true}  | ${'_a.b'}          | ${false}
    ${'_a@1'}          | ${false} | ${'_a@1'}          | ${false}
    ${name(100)}       | ${false} | ${name(100)}       | ${true}
    ${name(100)}       | ${true}  | ${name(100)}       | ${true}
    ${name(101)}       | ${false} | ${name(101)}       | ${false}
    ${name(101)}       | ${true}  | ${name(101)}       | ${false}
    ${`${name(100)} `} | ${false} | ${name(100)}       | ${true}
    ${`_${name(99)}`}  | ${false} | ${`_${name(99)}`}  | ${true}
    ${`_${name(100)}`} | ${true}  | ${`_${name(100)}`} | ${false}
  `('flags $word in $text (tag: $isTag): $expected', ({ text, isTag, word, expected }) => {
    for (const source of [text, chunkySource(text)]) {
      const token = firstOf(source, isTag);

      expect([token.kind, token.text]).toStrictEqual(['word', word]);
      expect(token.isIdentifier).toBe(expected);
    }
  });

  test('flags exactly the words that are identifiers, and no other token', () => {
    const texts = [
      ...CORPUS,
      '{ a: 1, b_c: 2, Tag@1: x, d.e@2: y } @sym @"s" 0x1f 1e5 abc',
      '{ _: 1, _1: 2, a_.b_@1: x } @_ _ __ _x.y 1_0',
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
    ${'@a_b'}            | ${null}
    ${'@_'}              | ${null}
    ${'@_1'}             | ${null}
    ${`@_${name(99)}`}   | ${null}
    ${`@_${name(100)}`}  | ${`1:2: Invalid symbol: \`@_${name(100)}\`.`}
    ${'@1ab'}            | ${'1:2: Invalid symbol: `@1ab`.'}
    ${'@1_'}             | ${'1:2: Invalid symbol: `@1_`.'}
  `('reads the symbol $text, or throws a syntax error for it, as it did without the flag', ({ text, message }) => {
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

describe('error classes used by the tokenizers', () => {
  test('are the syntax error', () => {
    expect(() => tokensOf('"\\u41"')).toThrow(FlanSyntaxError);
  });
});
