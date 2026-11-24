import { FabrivalArgumentError } from '@this/error';
import { CharStream } from '@this/lexer';
import { chunkySource } from 'fabrival-tester/unit/chunkySource.js';

import { WhitespaceTokenizer } from '#p/WhitespaceTokenizer';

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
    // @ts-expect-error: a string for a `CharStream`, on purpose
    expect(() => new WhitespaceTokenizer('x')).toThrow(FabrivalArgumentError);
  });
});
