import { FlanArgError } from '@this/error';
import { StringUtil } from '@this/util';

import { OutputBuffer } from '#x/OutputBuffer';

/**
 * Makes a buffer over a sink that records what it is given.
 *
 * @param {number} limit The buffer's limit.
 * @returns {{ buffer: OutputBuffer, flushed: Array<string> }} The buffer, and
 *   the text of each flush, in order.
 */
function recording(limit) {
  const flushed = [];
  const buffer  = new OutputBuffer((text) => flushed.push(text), limit);

  return { buffer, flushed };
}

describe('constructor', () => {
  test('requires a sink function and a positive integer limit', () => {
    const sink = () => null;

    for (const [badSink, badLimit] of [
      [null, 10], ['x', 10], [sink, 0], [sink, -1], [sink, 1.5], [sink, '10'],
      [sink, Infinity]
    ]) {
      const [anySink, anyLimit] = /** @type {*} */ ([badSink, badLimit]);

      expect(() => new OutputBuffer(anySink, anyLimit))
        .toThrow(FlanArgError);
    }
  });

  test('makes a frozen, empty buffer', () => {
    const { buffer } = recording(10);

    expect(Object.isFrozen(buffer)).toBe(true);
    expect(buffer.byteLength).toBe(0);
  });
});

describe('write()', () => {
  test('holds text below the limit, sending nothing', () => {
    const { buffer, flushed } = recording(10);

    buffer.write('abc');
    buffer.write('def');
    expect(flushed).toStrictEqual([]);
    expect(buffer.byteLength).toBe(6);
  });

  test('flushes all the held text, as one string, once it reaches the limit', () => {
    const { buffer, flushed } = recording(10);

    buffer.write('abcd');
    buffer.write('efghij');
    expect(flushed).toStrictEqual(['abcdefghij']);
    expect(buffer.byteLength).toBe(0);

    buffer.write('a');
    buffer.write('0123456789xyz');
    expect(flushed).toStrictEqual(['abcdefghij', 'a0123456789xyz']);
  });

  test('ignores empty text, and requires a string', () => {
    const { buffer, flushed } = recording(1);

    buffer.write('');
    expect(flushed).toStrictEqual([]);
    expect(() => buffer.write(/** @type {*} */ (5)))
      .toThrow(FlanArgError);
  });

  test('flushes the held text first when a text would make it longer than a string can be', () => {
    StringUtil._testing_withMaxLength(10, () => {
      const { buffer, flushed } = recording(100);

      buffer.write('abc');
      buffer.write('defghij');
      expect(flushed).toStrictEqual([]);
      buffer.write('k');
      expect(flushed).toStrictEqual(['abcdefghij']);
      expect(buffer.byteLength).toBe(1);
    });
  });

  test.each`
    label           | char           | bytes
    ${'one-byte'}   | ${'a'}         | ${1}
    ${'two-byte'}   | ${'é'}         | ${2}
    ${'three-byte'} | ${'\u{6f22}'}  | ${3}
    ${'four-byte'}  | ${'\u{1f600}'} | ${4}
  `('counts a $label character as its bytes of UTF-8', ({ char, bytes }) => {
    const { buffer, flushed } = recording(bytes * 3);

    buffer.write(char);
    buffer.write(char);
    expect(buffer.byteLength).toBe(bytes * 2);
    expect(flushed).toStrictEqual([]);
    buffer.write(char);
    expect(buffer.byteLength).toBe(0);
    expect(flushed).toStrictEqual([char.repeat(3)]);

    // Two bytes short of the limit, and then up to it, by a single code unit.
    const { buffer: next, flushed: nextFlushed } = recording((bytes * 2) + 3);

    next.write(`${char}${char}a`);
    expect(nextFlushed).toStrictEqual([]);
    next.write('é');
    expect(nextFlushed).toStrictEqual([`${char}${char}aé`]);
  });

  test('flushes at once a text which reaches the limit by itself', () => {
    const { buffer, flushed } = recording(4);

    for (const text of ['abcd', 'abcdef', 'éé', '\u{1f600}', '\u{6f22}a']) {
      buffer.write(text);
      expect(flushed.pop()).toBe(text);
      expect(buffer.byteLength).toBe(0);
    }
  });
});

describe('flush()', () => {
  test('sends the held text, and does nothing with none held', () => {
    const { buffer, flushed } = recording(100);

    buffer.flush();
    expect(flushed).toStrictEqual([]);

    buffer.write('a');
    buffer.write('b');
    buffer.flush();
    buffer.flush();
    expect(flushed).toStrictEqual(['ab']);
  });

  test('empties the buffer before calling the sink, so text is never sent twice', () => {
    let   calls  = 0;
    const buffer = new OutputBuffer(() => {
      calls++;
      throw new Error('gone');
    }, 100);

    buffer.write('a');
    expect(() => buffer.flush()).toThrow('gone');
    expect(buffer.byteLength).toBe(0);
    buffer.flush();
    expect(calls).toBe(1);
  });
});
