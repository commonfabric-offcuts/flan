import { Buffer } from 'node:buffer';
import { setTimeout as delay } from 'node:timers/promises';

import { ReplInputFilter } from '#p/ReplInputFilter';

/**
 * Feeds chunks through a `ReplInputFilter` and collects the emitted events.
 *
 * @param {Array<string|Uint8Array>} chunks Input chunks.
 * @returns {Array<string>} Emitted events (`'ADD_LINE'` or forwarded strings).
 */
function runFilter(chunks) {
  /** @type {Array<string>} */
  const events = [];
  const filter = new ReplInputFilter(
    (text) => events.push(text),
    () => events.push('ADD_LINE'));

  for (const chunk of chunks) {
    filter.push(chunk);
  }

  filter.dispose();
  return events;
}

describe('ReplInputFilter', () => {
  test('passes ordinary text and arrow keys through unchanged', () => {
    expect(runFilter(['const x = 1\r'])).toEqual(['const x = 1\r']);
    expect(runFilter(['\x1b[A\x1b[B\x1b[C\x1b[D']))
      .toEqual(['\x1b', '[A', '\x1b', '[B', '\x1b', '[C', '\x1b', '[D']);
  });

  test('recognizes Opt-Enter and Shift-Enter encodings as ADD_LINE', () => {
    for (const seq of [
      '\x1b\r',
      '\x1b\n',
      '\x1b[13;3u',
      '\x1b[13;2u',
      '\x1b[27;3;13~',
      '\x1b[27;2;13~'
    ]) {
      expect(runFilter([`a${seq}b\r`])).toEqual(['a', 'ADD_LINE', 'b\r']);
    }
  });

  test('reassembles escape sequences split across chunks', () => {
    expect(runFilter(['a\x1b', '\rb'])).toEqual(['a', 'ADD_LINE', 'b']);
    expect(runFilter(['\x1b[27;', '3;13~'])).toEqual(['ADD_LINE']);
    expect(runFilter(['\x1b[20', '0~x\ny\x1b[20', '1~']))
      .toEqual(['x', 'ADD_LINE', 'y']);
  });

  test('turns embedded newlines inside bracketed paste into ADD_LINE and tabs into spaces', () => {
    expect(runFilter(['\x1b[200~line1\r\nline2\n\tline3\x1b[201~']))
      .toEqual(['line1', 'ADD_LINE', 'line2', 'ADD_LINE', '  line3']);
  });

  test('drops the terminal\'s replies to the background query whole, leaving what was typed around them', () => {
    const osc = '\x1b]11;rgb:1e1e/1e1e/1e1e\x07';
    const st  = '\x1b]11;rgb:f/f/f\x1b\\';
    const da1 = '\x1b[?62;22c';

    expect(runFilter([`10 * ${osc}${da1}1 + 1\r`]))
      .toEqual(['10 * ', '1 + 1\r']);
    expect(runFilter([`${st}x${da1}y`])).toEqual(['x', 'y']);
    expect(runFilter([`${da1}/exit\r`])).toEqual(['/exit\r']);
    // A terminated OSC 11 reply without a color is still a reply.
    expect(runFilter(['a\x1b]11;\x07b'])).toEqual(['a', 'b']);
  });

  test('drops a reply split across chunks', () => {
    expect(runFilter([
      'ab\x1b', ']11;rgb:1e', '1e/1e1e/1e1e\x1b', '\\\x1b[?6', '2;22c', 'cd'
    ])).toEqual(['ab', 'cd']);
  });

  test('takes a reply inside a bracketed paste as pasted text', () => {
    expect(runFilter(['\x1b[200~x\x1b]11;rgb:0/0/0\x07y\x1b[201~']))
      .toEqual(['x', '\x1b', ']11;rgb:0/0/0\x07y']);
  });

  test('forwards what is not a reply as it is', () => {
    // Another OSC, a DA1 reply with something other than parameters, and an
    // OSC 11 reply cut off by another escape sequence.
    expect(runFilter(['\x1b]2;title\x07'])).toEqual(['\x1b', ']2;title\x07']);
    expect(runFilter(['\x1b[?6x'])).toEqual(['\x1b', '[?6x']);
    expect(runFilter(['\x1b]11;rgb\x1b[A']))
      .toEqual(['\x1b', ']11;rgb', '\x1b', '[A']);
    // An OSC 11 reply longer than 64 characters, whole and split.
    const long = `\x1b]11;${'x'.repeat(60)}\x07`;

    expect(runFilter([long])).toEqual(['\x1b', long.slice(1)]);
    expect(runFilter([long.slice(0, 40), long.slice(40)]).join(''))
      .toBe(long);
    // The start of a reply which nothing completes.
    expect(runFilter(['a\x1b]11;rgb:'])).toEqual(['a', '\x1b]11;rgb:']);
  });

  test('forwards the start of a reply as it is when the rest is slow to come', async () => {
    /** @type {Array<string>} */
    const events = [];
    const filter = new ReplInputFilter(
      (text) => events.push(text),
      () => events.push('ADD_LINE'));

    filter.push('\x1b]11;rgb:1e');
    await delay(100);
    filter.push('1e/1e1e/1e1e\x07x');
    filter.dispose();

    expect(events).toEqual(['\x1b]11;rgb:1e', '1e/1e1e/1e1e\x07x']);
  });

  test('decodes split multi-byte UTF-8 characters across Buffer chunks', () => {
    const bytes = Buffer.from('"\u{1f36e}"', 'utf-8');

    expect(runFilter([bytes.subarray(0, 3), bytes.subarray(3)]).join(''))
      .toBe('"\u{1f36e}"');
  });
});
