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
  `('`addText()` counts $text as `add()` does', ({ text, line, column, afterCR }) => {
    const tally = new ByteTally();

    tally.addText(text);
    expect(tally.origin).toStrictEqual({ line, column, afterCR });
  });

  test('`addText()` counts the same however text is split, and mixes with `add()`', () => {
    const text  = 'ab\r\ncd\ré\n\n€x\r\r\ny😀\rz';
    const whole = referenceOf(Utf8.encode(text));

    for (let cut = 0; cut <= text.length; cut++) {
      // Skip cuts between the halves of a surrogate pair.
      const prev = (cut > 0) ? text.charCodeAt(cut - 1) : 0;

      if ((prev >= 0xd800) && (prev <= 0xdbff)) {
        continue;
      }

      const prefix   = text.slice(0, cut);
      const suffix   = text.slice(cut);
      const expected = referenceOf(Utf8.encode(prefix));

      const textThenText = new ByteTally();

      textThenText.addText(prefix);
      expect(textThenText.origin).toStrictEqual(expected);
      textThenText.addText(suffix);
      expect(textThenText.origin).toStrictEqual(whole);

      const bytesThenText = new ByteTally();
      const prefixBytes   = Utf8.encode(prefix);

      bytesThenText.add(prefixBytes, 0, prefixBytes.length);
      bytesThenText.addText(suffix);
      expect(bytesThenText.origin).toStrictEqual(whole);

      const textThenBytes = new ByteTally();
      const suffixBytes   = Utf8.encode(suffix);

      textThenBytes.addText(prefix);
      textThenBytes.add(suffixBytes, 0, suffixBytes.length);
      expect(textThenBytes.origin).toStrictEqual(whole);
    }
  });

  test('`addText()` counts only the given range of the text', () => {
    const text  = '😀\nab\ncd😀\n';
    const tally = new ByteTally();

    tally.addText(text, 3, 7);
    expect(tally.origin).toStrictEqual({ line: 2, column: 2, afterCR: false });
  });
});
