import { TextInput } from '@this/cli-common';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { Utf8 } from '@this/util';
import { hostError } from 'flan-tester/unit/hostError.js';

/**
 * Makes an open input of some bytes, each read of which gives as many as the
 * buffer holds, or fewer: the next of the given sizes, while they last.
 *
 * @param {Uint8Array} bytes The bytes.
 * @param {Array<number>} [sizes] The most bytes each read gives, in turn.
 * @returns {{ read: (buffer: Uint8Array) => number, close: () => void,
 *   closed: boolean }} The input.
 */
function inputOf(bytes, sizes = []) {
  let at    = 0;
  let reads = 0;

  return {
    closed: false,
    read(buffer) {
      const size = Math.min(
        buffer.length, bytes.length - at, sizes[reads++] ?? Infinity);

      buffer.set(bytes.subarray(at, at + size));
      at += size;

      return size;
    },
    close() {
      this.closed = true;
    }
  };
}

/**
 * Gets the message of what reading some bytes throws.
 *
 * @param {Uint8Array} bytes The bytes.
 * @param {Array<number>} [sizes] The most bytes each read gives, in turn.
 * @returns {string} The message.
 */
function messageOf(bytes, sizes = []) {
  try {
    TextInput.readText(inputOf(bytes, sizes), 'in.flan');
  } catch (e) {
    expect(e).toBeInstanceOf(FlanSyntaxError);
    return /** @type {Error} */ (e).message;
  }

  throw new Error('Expected a throw.');
}

/**
 * Gets the message of the error which `Utf8.decode()` throws for some bytes
 * taken whole.
 *
 * @param {Uint8Array} bytes The bytes.
 * @returns {string} The message.
 */
function wholeMessageOf(bytes) {
  try {
    Utf8.decode(bytes, 'in.flan');
  } catch (e) {
    return /** @type {Error} */ (e).message;
  }

  throw new Error('Expected a throw.');
}

/**
 * @type {string} Text with every length of UTF-8 sequence and every kind of
 * line break.
 */
const SAMPLE_TEXT = 'ab\r\ncé€\u{1f389}\rx\n\u{10ffff}y';

describe('TextInput.readText()', () => {
  test('reads the text, split at every offset or a byte at a time, and closes the input', () => {
    const bytes = Utf8.encode(SAMPLE_TEXT);

    for (let split = 0; split <= bytes.length; split++) {
      const input = inputOf(bytes, [split || 1]);

      expect(TextInput.readText(input, 'in.flan')).toBe(SAMPLE_TEXT);
      expect(input.closed).toBe(true);
    }

    const oneByOne = new Array(bytes.length).fill(1);

    expect(TextInput.readText(inputOf(bytes, oneByOne), 'in.flan'))
      .toBe(SAMPLE_TEXT);
  });

  test('reads a text of many chunks', () => {
    const text = `${'line\r\n'.repeat(50_000)}end`;

    expect(TextInput.readText(inputOf(Utf8.encode(text)), 'in.flan'))
      .toBe(text);
  });

  test('locates an invalid sequence as the whole is located, split anywhere', () => {
    /** @type {Array<[string, string, number, number]>} */
    const cases = [
      ['at the very start', '', 1, 1],
      ['after `\\r`', '1\r', 2, 1],
      ['after `\\r\\r`', '1\r\r', 3, 1],
      ['after `\\r\\n`', '1\r\n', 2, 1],
      ['after `\\r\\n` and a character', '1\r\nb', 2, 2],
      ['after `\\n\\r`', '1\n\r', 3, 1],
      ['after a pair of surrogates', 'a\u{1f389}', 1, 3]
    ];

    for (const [label, prefix, line, column] of cases) {
      const head  = Utf8.encode(prefix);
      const bytes = new Uint8Array([...head, 0xff, 0x61]);
      const want  = `in.flan:${line}:${column}: Invalid UTF-8 byte sequence at byte ${head.length}.`;

      expect([label, wholeMessageOf(bytes)]).toStrictEqual([label, want]);

      for (let split = 1; split <= bytes.length; split++) {
        expect([label, split, messageOf(bytes, [split])])
          .toStrictEqual([label, split, want]);
      }
    }
  });

  test('locates a truncated sequence at the end, split anywhere', () => {
    const bytes = Utf8.encode('a\r\nb\u{1f389}').subarray(0, -1);
    const want  = 'in.flan:2:2: Invalid UTF-8 byte sequence at byte 4.';

    for (let split = 1; split <= bytes.length; split++) {
      expect(messageOf(bytes, [split])).toBe(want);
    }
  });

  test('locates an invalid sequence deep in a long input of every kind of line break', () => {
    // 30,000 lines of `abé`, ending in `\n`, `\r\n`, and `\r` in turn, so that
    // chunk boundaries fall in every kind of break, then `xy` and the invalid
    // byte, at line 30,001, column 3.
    const breaks = ['\n', '\r\n', '\r'];
    const lines  = [];

    for (let i = 0; i < 30_000; i++) {
      lines.push(`ab\u00e9${breaks[i % 3]}`);
    }

    const head  = Utf8.encode(`${lines.join('')}xy`);
    const bytes = new Uint8Array([...head, 0xff]);
    const want  = `in.flan:30001:3: Invalid UTF-8 byte sequence at byte ${head.length}.`;

    expect(wholeMessageOf(bytes)).toBe(want);
    expect(messageOf(bytes)).toBe(want);

    // Chunks of odd sizes, so that boundaries fall everywhere in a line.
    expect(messageOf(bytes, new Array(bytes.length).fill(4093))).toBe(want);
  });

  test('closes the input when its bytes are not well-formed', () => {
    const input = inputOf(new Uint8Array([0x61, 0xff]));

    expect(() => TextInput.readText(input, 'in.flan'))
      .toThrow(FlanSyntaxError);
    expect(input.closed).toBe(true);
  });

  test('fails for an input which can\'t be closed, though it was read', () => {
    const input = {
      ...inputOf(new Uint8Array([0x61])), close: () => { throw hostError('EIO'); }
    };

    expect(() => TextInput.readText(input, 'in.flan'))
      .toThrow(FlanRuntimeError.ioFailed('close', 'EIO'));
  });

  test('fails for what was wrong first, if the input can\'t be closed either', () => {
    const close = () => { throw hostError('EIO'); };
    const read  = () => { throw hostError('EISDIR'); };

    expect(() => TextInput.readText({ read, close }, 'in.flan'))
      .toThrow(FlanRuntimeError.ioFailed('read', 'EISDIR'));
    expect(() => TextInput.readText(
      { ...inputOf(new Uint8Array([0xff])), close }, 'in.flan'))
      .toThrow(FlanSyntaxError);
  });
});
