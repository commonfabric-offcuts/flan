import { FlanSyntaxError } from '@this/error';
import { ValueTokenizer } from '@this/fval-syntax';
import { CharStream } from '@this/lexer';

describe('BaseTokenizer.atEnd()', () => {
  test('skips what precedes a token, and indicates whether one follows', () => {
    const stream    = new CharStream('  /* c */ "abc" // d\n  ');
    const tokenizer = new ValueTokenizer(stream);

    expect(tokenizer.atEnd()).toBe(false);
    expect(stream.position).toBe(10);
    expect(tokenizer.next().value).toBe('abc');
    expect(tokenizer.atEnd()).toBe(true);
    expect(tokenizer.next().kind).toBe('end');
  });
});

describe('BaseTokenizer.peek()', () => {
  test('gives what is not a token as `malformed`, and `next()` throws its error', () => {
    const tokenizer = new ValueTokenizer(new CharStream('"abc'));
    const token     = tokenizer.peek();

    expect(token.kind).toBe('malformed');
    expect(token.value).toBeInstanceOf(FlanSyntaxError);
    expect(() => tokenizer.next()).toThrow(token.value.message);
  });

  test('locates what is malformed where it starts, or at the end of the text if a comment does not end', () => {
    const check = (
        /** @type {string} */ text, /** @type {number} */ position) => {
      const token = new ValueTokenizer(new CharStream(text)).peek();

      expect(token.kind).toBe('malformed');
      expect(token.position).toBe(position);
      expect(token.location).toMatchObject({ line: 1, column: position + 1 });
    };

    check('  "abc', 2);
    check('  /* abc', 8);
    check('/**/ /*', 7);
  });

  test('throws the error of the stream\'s source, as `next()` then does', () => {
    const error = FlanSyntaxError.invalidUtf8(4,
      { path: null, line: 1, column: 5 });

    for (const text of ['abc ', 'ab', '"ab', '"""\n  ab']) {
      const tokenizer = new ValueTokenizer(new CharStream((function* () {
        yield text;
        throw error;
      })()));

      expect(() => {
        tokenizer.peek();
        tokenizer.next();
        tokenizer.peek();
      }).toThrow(error);
      expect(() => tokenizer.next()).toThrow(error);
    }
  });
});
