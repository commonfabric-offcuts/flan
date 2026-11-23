/**
 * Tests of the special-context tokenizers together: `HexTokenizer` and
 * `Base64UrlTokenizer` reading the same text side by side, each handing
 * text it does not recognize to a fallback tokenizer, and each sharing one
 * stream with a `ValueTokenizer`.
 */

import { CharStream } from '@this/lexer';
import { chunkySource } from 'fabrival-tester/unit/chunkySource.js';

import { Base64UrlTokenizer } from '#p/Base64UrlTokenizer';
import { HexTokenizer } from '#p/HexTokenizer';
import { ValueTokenizer } from '#x/ValueTokenizer';

describe('the special-context tokenizers', () => {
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
