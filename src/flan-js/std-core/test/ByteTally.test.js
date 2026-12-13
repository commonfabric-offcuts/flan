import { Utf8 } from '@this/util';

import { ByteTally } from '#p/ByteTally';

/**
 * Tallies bytes the plain way, a byte at a time, as the reference the
 * tally is checked against.
 *
 * @param {Uint8Array} bytes The bytes.
 * @returns {{ line: number, column: number, afterCR: boolean }} The point
 *   just past them.
 */
const referenceOf = (bytes) => {
  let line    = 1;
  let column  = 1;
  let afterCR = false;

  for (const byte of bytes) {
    if (byte === 0x0a) {
      if (!afterCR) {
        line++;
        column = 1;
      }

      afterCR = false;
    } else if (byte === 0x0d) {
      line++;
      column  = 1;
      afterCR = true;
    } else {
      if ((byte & 0xc0) !== 0x80) {
        column++;
      }

      afterCR = false;
    }
  }

  return { line, column, afterCR };
};

describe('ByteTally', () => {
  test.each`
    text              | line | column | afterCR
    ${''}             | ${1} | ${1}   | ${false}
    ${'abc'}          | ${1} | ${4}   | ${false}
    ${'a\nb'}         | ${2} | ${2}   | ${false}
    ${'a\r\nb'}       | ${2} | ${2}   | ${false}
    ${'a\r'}          | ${2} | ${1}   | ${true}
    ${'a\r\r\n\n'}    | ${4} | ${1}   | ${false}
    ${'é€😀\nx'}     | ${2} | ${2}   | ${false}
    ${'é€😀'}        | ${1} | ${4}   | ${false}
  `('counts $text', ({ text, line, column, afterCR }) => {
    const tally = new ByteTally();
    const bytes = Utf8.encode(text);

    tally.add(bytes, 0, bytes.length);
    expect(tally.origin).toStrictEqual({ line, column, afterCR });
  });

  test('counts the same however the bytes are split, a pair split across adds included', () => {
    const text  = 'ab\r\ncd\ré\n\n€x\r\r\ny😀\rz';
    const bytes = Utf8.encode(text);
    const whole = referenceOf(bytes);

    for (let cut = 0; cut <= bytes.length; cut++) {
      const tally = new ByteTally();

      tally.add(bytes, 0, cut);
      expect(tally.origin).toStrictEqual(referenceOf(bytes.subarray(0, cut)));
      tally.add(bytes, cut, bytes.length);
      expect(tally.origin).toStrictEqual(whole);
    }
  });

  test('counts only the given range of the bytes', () => {
    const bytes = Utf8.encode('\n\nab\ncd\n\n');
    const tally = new ByteTally();

    tally.add(bytes, 2, 6);
    expect(tally.origin).toStrictEqual({ line: 2, column: 2, afterCR: false });
  });
});
