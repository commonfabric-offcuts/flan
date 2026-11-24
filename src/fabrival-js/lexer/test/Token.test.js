import { FabrivalArgumentError } from '@this/error';
import { ValueTokenizer } from '@this/fval-syntax';
import { CharStream, Token } from '@this/lexer';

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

describe('Token', () => {
  test('requires a kind', () => {
    const stream = new CharStream('x');
    expect(() => new Token('', 'x', null, 0, stream)).toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for a string, on purpose
    expect(() => new Token(null, 'x', null, 0, stream)).toThrow(FabrivalArgumentError);
    expect(new Token('word', 'x', null, 0, stream).isIdentifier).toBe(false);
    expect(new Token('word', 'x', null, 0, stream, true).isIdentifier).toBe(true);
    expect(ValueTokenizer.PUNCTUATION).toContain('#');
  });

  test.each`
    kind             | text    | expected
    ${'punctuation'} | ${')'}  | ${true}
    ${'punctuation'} | ${']'}  | ${true}
    ${'punctuation'} | ${'}'}  | ${true}
    ${'punctuation'} | ${'('}  | ${false}
    ${'punctuation'} | ${','}  | ${false}
    ${'string'}      | ${']'}  | ${false}
    ${'end'}         | ${''}   | ${false}
  `('isCloser() is $expected for a $kind token `$text`', ({ kind, text, expected }) => {
    const token = new Token(kind, text, null, 0, new CharStream(text));

    expect(token.isCloser()).toBe(expected);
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
