import { FlanArgError } from '@this/error';
import { TextBatcher } from '@this/output';
import { Utf8 } from '@this/util';

/**
 * Passes text on in batches, in pieces.
 *
 * @param {Array<string>} pieces The pieces, in order.
 * @param {number} batchLength The batch length.
 * @returns {Array<string>} The batches.
 */
function batchesOf(pieces, batchLength) {
  const batches = [];
  const batcher =
    new TextBatcher((text) => batches.push(text), { batchLength });

  for (const piece of pieces) {
    batcher.write(piece);
  }

  batcher.flush();

  return batches;
}

/**
 * Cuts text into batches by the definition of one, a character at a time.
 *
 * @param {string} text The text.
 * @param {number} batchLength The batch length.
 * @returns {Array<string>} The batches.
 */
function referenceBatchesOf(text, batchLength) {
  const batches = [];
  let   batch   = '';

  for (const char of text) {
    if (Utf8.encode(batch + char).length > batchLength) {
      batches.push(batch);
      batch = '';
    }

    batch += char;
  }

  return (batch === '') ? batches : [...batches, batch];
}

/** @type {string} Text with characters of each length in UTF-8. */
const MIXED = 'aé\u{6f22}\u{1f600}bc\u{1f601}\u{1f602}\u{6f23}d'.repeat(20);

describe('constructor', () => {
  test('requires a function, and a batch length which any character fits in', () => {
    for (const batchLength of [0, -1, 3, 4.5, '8', null]) {
      expect(() => new TextBatcher(() => null, { batchLength }))
        .toThrow(FlanArgError);
    }

    expect(() => new TextBatcher(/** @type {*} */ (null), {}))
      .toThrow(FlanArgError);
  });
});

describe('write()', () => {
  test.each`
    label           | text
    ${'one-byte'}   | ${'abcdefghij'.repeat(20)}
    ${'two-byte'}   | ${'é'.repeat(200)}
    ${'three-byte'} | ${'\u{6f22}'.repeat(200)}
    ${'four-byte'}  | ${'\u{1f600}'.repeat(200)}
    ${'mixed'}      | ${MIXED}
  `('passes on as many $label characters as fit in the batch length, however the text is cut into pieces', ({ text }) => {
    const chars = [...text];

    for (const batchLength of [4, 5, 6, 7, 11, 12, 13, 64, 99, 800, 5000]) {
      const want = referenceBatchesOf(text, batchLength);

      for (const pieceLength of [1, 2, 3, 7, 50, 1000]) {
        const pieces = [];

        for (let i = 0; i < chars.length; i += pieceLength) {
          pieces.push(chars.slice(i, i + pieceLength).join(''), '');
        }

        expect(batchesOf(pieces, batchLength)).toStrictEqual(want);
      }
    }
  });

  test('drops the text it holds if the function throws', () => {
    const batches = [];
    let   isBad   = true;
    const batcher = new TextBatcher((text) => {
      if (isBad) {
        throw new Error('florp');
      }

      batches.push(text);
    }, { batchLength: 4 });

    expect(() => batcher.write('abcdefghijk')).toThrow('florp');
    isBad = false;
    batcher.flush();
    expect(batches).toStrictEqual([]);

    batcher.write('xyz');
    batcher.flush();
    expect(batches).toStrictEqual(['xyz']);
  });
});
