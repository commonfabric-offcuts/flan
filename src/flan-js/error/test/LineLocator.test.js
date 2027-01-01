import { LineLocator } from '@this/error';

// The lines are of many lengths, and have each kind of line break, and
// characters which are a surrogate pair. The text is a few times as long as
// what the locator counts between the places it keeps.
const TEXT = Array.from({ length: 1500 }, (v_unused, i) =>
  'x'.repeat(i % 37) + ((i % 5 === 0) ? '\u{1f600}'.repeat(i % 11) : '')
    + ['\n', '\r\n', '\r'][i % 3]).join('');

/**
 * Counts the line and column of each code point of a text, one after another.
 *
 * @param {string} text The text.
 * @returns {Array<{ line: number, column: number }>} The lines and columns,
 *   with those of the end last.
 */
const positionsOf = (text) => {
  const result = [];
  let   line   = 1;
  let   column = 1;
  let   prev   = '';

  for (const char of text) {
    result.push({ line, column });

    if ((char === '\n') && (prev === '\r')) {
      // It is of the same line break.
    } else if (/[\r\n]/.test(char)) {
      line++;
      column = 1;
    } else {
      column++;
    }

    prev = char;
  }

  return [...result, { line, column }];
};

const POSITIONS = positionsOf(TEXT);

describe('LineLocator', () => {
  test.each([
    ['in order',             1],
    ['from the end',         -1],
    ['from all over, twice', 7919]
  ])('locates each code point, asked for %s', (label_unused, step) => {
    const locator = new LineLocator(TEXT);
    const count   = POSITIONS.length;

    for (let i = 0; i < (count * 2); i++) {
      const index = (((i * step) % count) + count) % count;
      const want  = POSITIONS[index];
      const got   = locator.positionOf(index);

      if ((got.line !== want.line) || (got.column !== want.column)) {
        expect({ index, ...got }).toStrictEqual({ index, ...want });
      }
    }
  });

  test('locates what is past the end at the end', () => {
    // The third text ends where a count is kept.
    for (const text of ['', 'ab\r\nc', 'x'.repeat(8192), TEXT]) {
      const locator = new LineLocator(text);
      const want    = positionsOf(text).at(-1);

      for (const past of [1, 0, 5000, Number.MAX_SAFE_INTEGER - text.length]) {
        expect(locator.positionOf(text.length + past)).toStrictEqual(want);
      }
    }
  });

  test('gives its text', () => {
    expect(new LineLocator('a\nb').text).toBe('a\nb');
  });
});
