import { FlanArgError } from '@this/error';

import { ColorMode } from '#x/ColorMode';
import { TerminalReply } from '#x/TerminalReply';

/**
 * Makes bytes from a string, one byte per code unit (each 0 through 255).
 *
 * @param {string} text The string.
 * @returns {Uint8Array} The bytes.
 */
function bytesOf(text) {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

/**
 * Makes a string from bytes, one code unit per byte.
 *
 * @param {Uint8Array} bytes The bytes.
 * @returns {string} The string.
 */
function textOf(bytes) {
  return Array.from(bytes, (b) => String.fromCharCode(b)).join('');
}

/**
 * Scans a string of bytes, with the input as a string, for comparison.
 *
 * @param {string} text The bytes, as a string.
 * @returns {{ complete: boolean, color: ?object, input: string }} The scan.
 */
function scanText(text) {
  const { complete, color, input } = TerminalReply.scan(bytesOf(text));

  return { complete, color, input: textOf(input) };
}

const OSC_BEL = '\x1b]11;rgb:1e1e/2f2f/3030\x07';
const OSC_ST  = '\x1b]11;rgb:1e1e/2f2f/3030\x1b\\';
const COLOR   = { r: 0x1e, g: 0x2f, b: 0x30 };
const DA1     = '\x1b[?62;22c';

describe('TerminalReply', () => {
  test('sends the background query, then the DA1 sentinel', () => {
    expect(TerminalReply.DA1_QUERY).toBe('\x1b[c');
    expect(TerminalReply.QUERY).toBe(`${ColorMode.QUERY}\x1b[c`);
  });

  test.each([
    ['an OSC 11 reply ended by BEL', `${OSC_BEL}${DA1}`],
    ['an OSC 11 reply ended by `ESC \\`', `${OSC_ST}${DA1}`]
  ])('finds the color in %s, then the sentinel', (name_unused, text) => {
    expect(scanText(text))
      .toStrictEqual({ complete: true, color: COLOR, input: '' });
  });

  test.each([
    '\x1b[?62;22c', '\x1b[?1;2c', '\x1b[?6c', '\x1b[?c'
  ])('is complete without a color on the DA1 reply %j alone', (text) => {
    // A terminal without OSC 11 support answers only the sentinel.
    expect(scanText(text))
      .toStrictEqual({ complete: true, color: null, input: '' });
  });

  test('is incomplete with nothing read', () => {
    expect(scanText(''))
      .toStrictEqual({ complete: false, color: null, input: '' });
  });

  test('keeps the user\'s input before, between, and after the replies', () => {
    expect(scanText(`[1,${OSC_BEL} 2${DA1}]\n`))
      .toStrictEqual({ complete: true, color: COLOR, input: '[1, 2]\n' });
    expect(scanText(`abc${DA1}def`))
      .toStrictEqual({ complete: true, color: null, input: 'abcdef' });
  });

  test('keeps the user\'s escape sequences that are not replies', () => {
    // Up arrow, F1, and a bare escape: none is either reply.
    const typed = '\x1b[A\x1bOP\x1b';

    expect(scanText(`${typed}${OSC_BEL}${DA1}`))
      .toStrictEqual({ complete: true, color: COLOR, input: typed });
  });

  test('takes an OSC 11 reply after the sentinel\'s as input', () => {
    // The terminal answers in order, so it cannot be the reply.
    expect(scanText(`${DA1}${OSC_BEL}`))
      .toStrictEqual({ complete: true, color: null, input: OSC_BEL });
  });

  test('leaves out an OSC 11 reply that is not of the `rgb:` form', () => {
    expect(scanText(`x\x1b]11;#1e2f30\x07y${DA1}`))
      .toStrictEqual({ complete: true, color: null, input: 'xy' });
  });

  test.each([
    ['ended by BEL', OSC_BEL],
    ['ended by `ESC \\`', OSC_ST]
  ])('handles replies (%s) split anywhere across reads', (name_unused, osc) => {
    // Every prefix of the bytes is what a read could have stopped at. Until
    // the sentinel's reply is whole, the scan is incomplete, has the color
    // once the OSC 11 reply is whole, and never takes part of a reply as
    // input.
    const before = 'ab';
    const after  = 'cd';
    const text   = `${before}${osc}${DA1}${after}`;
    const oscEnd = before.length + osc.length;
    const da1End = oscEnd + DA1.length;

    for (let length = 0; length <= text.length; length++) {
      const got = scanText(text.slice(0, length));

      expect(got.complete).toBe(length >= da1End);
      expect(got.color).toStrictEqual((length >= oscEnd) ? COLOR : null);
      expect(got.input).toBe(
        before.slice(0, length) + after.slice(0, Math.max(0, length - da1End)));
    }
  });

  test('keeps input after an OSC 11 reply when the sentinel never comes', () => {
    // A terminal that answers OSC 11 but not DA1, or a timeout between the
    // two replies; the reply ended by `ESC \` must not be mistaken for a
    // partial one that runs on to the end.
    expect(scanText(`a${OSC_ST}b`))
      .toStrictEqual({ complete: false, color: COLOR, input: 'ab' });
  });

  test('keeps bytes of every value, in order', () => {
    const all = Array.from({ length: 256 }, (v_unused, i) => i)
      .filter((b) => b !== 0x1b);
    const raw = String.fromCharCode(...all);

    expect(scanText(`${raw}${OSC_BEL}${raw}${DA1}`))
      .toStrictEqual({ complete: true, color: COLOR, input: `${raw}${raw}` });
  });

  test('handles a lot of input', () => {
    const lots = 'x'.repeat(50000);

    expect(scanText(`${lots}${OSC_BEL}${lots}${DA1}${lots}`))
      .toStrictEqual({
        complete: true, color: COLOR, input: `${lots}${lots}${lots}`
      });
  });

  test('returns a new array', () => {
    const bytes  = bytesOf('abc');
    const result = TerminalReply.scan(bytes);

    expect(result.input).not.toBe(bytes);
    expect(textOf(result.input)).toBe('abc');
  });

  test.each([
    ['\x03', 'SIGINT'],
    ['\x1a', 'SIGTSTP'],
    ['\x1c', 'SIGQUIT'],
    ['\x04', null],
    ['c',    null],
    ['\x1b', null]
  ])('`signalOfKey()` of %j is %j', (key, expected) => {
    expect(TerminalReply.signalOfKey(key.charCodeAt(0))).toBe(expected);
  });

  test.each([
    ['', [], ''],
    ['ab\n', [], 'ab\n'],
    [`a${OSC_BEL}b${DA1}`, [], `a${OSC_BEL}b${DA1}`],
    ['\x03', ['SIGINT'], ''],
    ['a\x1ab\x1c\x03c', ['SIGTSTP', 'SIGQUIT', 'SIGINT'], 'abc'],
    // After the start of a reply which was cut off.
    ['\x1b]11;rgb:12\x03', ['SIGINT'], '\x1b]11;rgb:12']
  ])('`takeSignalKeys()` takes the keys for signals out of %j', (text, signals, rest) => {
    const bytes  = bytesOf(text);
    const result = TerminalReply.takeSignalKeys(bytes);

    expect(result.signals).toStrictEqual(signals);
    expect(textOf(result.rest)).toBe(rest);
    expect(textOf(bytes)).toBe(text);
  });

  test('`takeSignalKeys()` checks its argument', () => {
    // @ts-expect-error: a string for a `Uint8Array`, on purpose
    expect(() => TerminalReply.takeSignalKeys('abc')).toThrow(FlanArgError);
  });

  test('checks its argument', () => {
    // @ts-expect-error: a string for a `Uint8Array`, on purpose
    expect(() => TerminalReply.scan('abc')).toThrow(FlanArgError);
    // @ts-expect-error: `null` for a `Uint8Array`, on purpose
    expect(() => TerminalReply.scan(null)).toThrow(FlanArgError);
  });
});
