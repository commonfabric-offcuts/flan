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
