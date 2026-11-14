import { Fval1Stringifier } from '@this/codec-fval1';
import { FabricString } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { CharStream } from '@this/lexer';

import { StringTokenizer } from '#p/StringTokenizer';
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
   * text, as `readString()` expects.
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
