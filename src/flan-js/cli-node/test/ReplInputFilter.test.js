import { Buffer } from 'node:buffer';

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

  test('decodes split multi-byte UTF-8 characters across Buffer chunks', () => {
    const bytes = Buffer.from('"\u{1f36e}"', 'utf-8');

    expect(runFilter([bytes.subarray(0, 3), bytes.subarray(3)]).join(''))
      .toBe('"\u{1f36e}"');
  });
});
