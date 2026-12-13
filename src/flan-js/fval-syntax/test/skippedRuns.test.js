/**
 * Tests that a long run of whitespace or comments between tokens is let go of
 * as it is skipped, rather than kept in the stream's buffer, along with the
 * token before it, until the next token starts: through the value tokenizer,
 * the FVAL1 reader (with either `errors` read option), and the Flan parser.
 * (With `located`, the stream's locator keeps a value's text for locating
 * errors, by design; what is checked here is the buffer.)
 */

import { Fval1Parser } from '@this/codec-fval1';
import { FlanParser } from '@this/flan-parse';
import { ValueTokenizer } from '@this/fval-syntax';
import { CharStream } from '@this/lexer';

describe('a long run skipped between tokens', () => {
  const CHUNK  = 1000;
  const CHUNKS = 64;

  /**
   * Makes a chunk source: the prefix, then the filler as many chunks, then
   * the suffix, noting the stream's buffered length before each filler chunk.
   *
   * @param {string} prefix The text before the run.
   * @param {string} filler One chunk of the run.
   * @param {string} suffix The text after the run.
   * @param {() => ?CharStream} streamOf Gets the stream, once there is one.
   * @param {{ max: number }} result Where the largest length goes.
   * @yields {string} The chunks.
   */
  function* sourceOf(prefix, filler, suffix, streamOf, result) {
    yield prefix;
    for (let i = 0; i < CHUNKS; i++) {
      const stream = streamOf();

      if (stream !== null) {
        result.max = Math.max(result.max, stream._testing_bufferLength());
      }

      yield filler;
    }
    yield suffix;
  }

  /**
   * Runs a function with `CharStream`'s `startToken()` noting the stream it is
   * called on, for a reader that makes its own stream.
   *
   * @param {(streamOf: () => ?CharStream) => void} fn The function.
   */
  function withStreamNoted(fn) {
    const original = CharStream.prototype.startToken;
    let   noted    = null;

    CharStream.prototype.startToken = function startToken() {
      noted = this;
      return original.call(this);
    };

    try {
      fn(() => noted);
    } finally {
      CharStream.prototype.startToken = original;
    }
  }

  const RUNS = [
    ['a block comment', '1 /*', 'x'.repeat(CHUNK), '*/ 2'],
    ['a line comment',  '1 //', 'x'.repeat(CHUNK), '\n2'],
    ['whitespace',      '1 ',   ' '.repeat(CHUNK), '2']
  ];

  describe.each(['located', 'minimal'])('with `errors: %s`', (errors) => {
    test.each(RUNS)('through the tokenizer: %s', (_unused, prefix, filler, suffix) => {
      const result = { max: 0 };
      let   stream = null;

      stream = new CharStream(
        sourceOf(prefix, filler, suffix, () => stream, result), 'f', { errors });

      const tokenizer = new ValueTokenizer(stream);
      const texts     = [];

      for (let token = tokenizer.next(); token.kind !== 'end'; token = tokenizer.next()) {
        texts.push(token.text);
      }

      expect(texts).toEqual(['1', '2']);
      expect(result.max).toBeLessThanOrEqual(CHUNK + 10);
    });

    test.each(RUNS)('through the FVAL1 reader: %s', (_unused, prefix, filler, suffix) => {
      const result = { max: 0 };

      withStreamNoted((streamOf) => {
        const values = [...Fval1Parser.parseStream(
          sourceOf(prefix, filler, suffix, streamOf, result), 'f', { errors })];

        expect(values.map((v) => v.value)).toEqual([1n, 2n]);
      });

      expect(result.max).toBeLessThanOrEqual(CHUNK + 10);
    });
  });

  test.each`
  label                                    | prefix                  | filler                | suffix
  ${'a block comment between statements'}  | ${'const a = 1\n/*'}    | ${'x'.repeat(CHUNK)}  | ${'*/\nunused const b = 2\n=> a'}
  ${'whitespace in a call\'s arguments'}   | ${'f(1,'}               | ${' '.repeat(CHUNK)}  | ${' 2)'}
  ${'line breaks between statements'}      | ${'{ const a = 1'}      | ${'\n'.repeat(CHUNK)} | ${'a }'}
  `('through the Flan parser, whose errors are located: $label', ({ prefix, filler, suffix }) => {
    const result = { max: 0 };

    withStreamNoted((streamOf) => {
      FlanParser.parseBlock(
        sourceOf(prefix, filler, suffix, streamOf, result), 'f');
    });

    expect(result.max).toBeLessThanOrEqual(CHUNK + 30);
  });
});
