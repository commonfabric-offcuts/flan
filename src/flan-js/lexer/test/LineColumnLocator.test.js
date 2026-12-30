import { LineColumnLocator } from '#p/LineColumnLocator';

// The lines are of many lengths, and have each kind of line break, and
// characters which are a surrogate pair. The text is a few times as long as
// what the locator counts between the places it keeps.
const TEXT = Array.from({ length: 1500 }, (v_unused, i) =>
  'x'.repeat(i % 37) + ((i % 5 === 0) ? '\u{1f600}'.repeat(i % 11) : '')
    + ['\n', '\r\n', '\r'][i % 3]).join('');

/**
 * Counts the location of each position of a text a character at a time.
 *
 * @param {string} text The text.
 * @returns {Array<{ at: number, line: number, column: number }>} The locations,
 *   but for those within a line break or a surrogate pair.
 */
const placesOf = (text) => {
  const result = [];
  let   line   = 1;
  let   column = 1;
  let   at     = 0;

  for (const char of text.match(/\r\n|[^]/gu) ?? []) {
    result.push({ at, line, column });
    at += char.length;

    if (/[\r\n]/.test(char)) {
      line++;
      column = 1;
    } else {
      column++;
    }
  }

  return result;
};

const PLACES = placesOf(TEXT);

/**
 * Cuts a text into pieces.
 *
 * @param {string} text The text.
 * @param {number} size The length of each, but for the last.
 * @returns {Array<string>} The pieces.
 */
const piecesOf = (text, size) =>
  Array.from({ length: Math.ceil(text.length / size) }, (v_unused, i) =>
    text.slice(i * size, (i + 1) * size));

describe('LineColumnLocator', () => {
  // The first of these cuts between the two halves of some of the pairs and of
  // some of the line breaks.
  describe.each([1009, 4096, 10000, TEXT.length])(
    'over pieces of %i characters', (size) => {
      test.each([
        ['in order',             1],
        ['from the end',         -1],
        ['from all over, twice', 7919]
      ])('locates each position, asked for %s', (label_unused, step) => {
        const locator = new LineColumnLocator();
        const pieces  = piecesOf(TEXT, size);
        const count   = PLACES.length;

        // The locator holds the first half of the pieces, and the stream the
        // rest.
        const held = pieces.splice(Math.floor(pieces.length / 2));

        for (const piece of pieces) {
          locator.discard(piece);
        }

        for (let i = 0; i < (count * 2); i++) {
          const place  = PLACES[(((i * step) % count) + count) % count];
          const { at } = place;
          const got    = { at, ...locator.lineColumnAt(at, held) };

          if ((got.line !== place.line) || (got.column !== place.column)) {
            expect(got).toStrictEqual(place);
          }
        }
      });
    });

  test('locates positions in each value, as it lets go of those before', () => {
    const locator = new LineColumnLocator();
    const pieces  = piecesOf(TEXT, 1009);

    for (let i = 0; pieces.length !== 0; i++) {
      const start = i * 1009;

      locator.beginValue(start);

      const got = PLACES.filter(({ at }) => at >= start).map(({ at }) =>
        ({ at, ...locator.lineColumnAt(at, pieces) }));

      expect(got).toStrictEqual(PLACES.filter(({ at }) => at >= start));
      locator.discard(/** @type {string} */ (pieces.shift()));
    }
  });
});
