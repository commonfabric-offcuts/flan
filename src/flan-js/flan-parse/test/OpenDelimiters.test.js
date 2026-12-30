import { CharStream } from '@this/lexer';
import { chunkySource } from 'flan-tester/unit/chunkySource.js';

import { OpenDelimiters } from '#p/OpenDelimiters';
import { StatementTokenizer } from '#p/StatementTokenizer';

/**
 * Gives an instance each token of a text, until it says that the text ends.
 *
 * @param {OpenDelimiters} open The instance.
 * @param {string} text The text.
 * @returns {?string} The text of the token at which it ends, or `null` if it
 *   does not.
 */
function takeAll(open, text) {
  const tokenizer = new StatementTokenizer(new CharStream(chunkySource(text)));

  for (;;) {
    const token = tokenizer.next();

    if (token.kind === 'end') {
      return null;
    } else if (!open.take(token)) {
      return token.text;
    }
  }
}

describe('OpenDelimiters', () => {
  test.each([
    ['a + 1', false],
    ['(a)', false],
    ['([{}])[a]', false],
    ['(', true],
    ['[a, (b)', true],
    ['")" "]"', false]
  ])('takes all of `%s`', (text, isAnyOpen) => {
    const open = new OpenDelimiters();

    expect(takeAll(open, text)).toBeNull();
    expect(open.isAnyOpen).toBe(isAnyOpen);
  });

  test.each([
    [')', ')'],
    ['[a} b]', '}'],
    ['(a]', ']'],
    ['{ (a }', '}']
  ])('ends in `%s`', (text, closer) => {
    expect(takeAll(new OpenDelimiters(), text)).toBe(closer);
  });

  test('begins with the closers which it is given', () => {
    const open = new OpenDelimiters('}');

    expect(open.isAnyOpen).toBe(true);
    expect(takeAll(open, '(a) }')).toBeNull();
    expect(open.isAnyOpen).toBe(false);
  });
});
