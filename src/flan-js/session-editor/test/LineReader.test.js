import { LineEntry } from '#x/LineEntry';
import { LineReader } from '#x/LineReader';

/**
 * Reads some input, and flushes it.
 *
 * @param {Array<string>} chunks The input.
 * @returns {Array<string|Array<string>>} The keys: the name of each, or for one
 *   with text, both.
 */
function keysOf(...chunks) {
  const reader = new LineReader();
  const events = chunks.flatMap((chunk) => reader.read(chunk));

  return [...events, ...reader.flush()]
    .map(({ key, text }) => (text === '') ? key : [key, text]);
}

describe('LineReader', () => {
  test('reads lines as they are', () => {
    expect(keysOf('a\tb\n\n')).toEqual([['text', 'a\tb'], 'enter', 'enter']);
    expect(keysOf('1\r\n2\r', '\n3')).toEqual(
      [['text', '1'], 'enter', ['text', '2'], 'enter', ['text', '3']]);
    expect(keysOf('x\x1b[A\x07\n')).toEqual(
      [['text', 'x'], ['text', '\x1b[A\x07'], 'enter']);
  });

  test('reads `Opt-Enter`, however it is split', () => {
    expect(keysOf('a\x1b\nb')).toEqual([['text', 'a'], 'newLine', ['text', 'b']]);
    expect(keysOf('\x1b', '\r')).toEqual(['newLine']);
  });

  test('drops the terminal\'s replies, and takes a part of one as typed', () => {
    expect(keysOf('1\x1b]11;rgb:0/0/0\x07\x1b[?62;', '22c2\n')).toEqual(
      [['text', '1'], ['text', '2'], 'enter']);
    expect(keysOf('\x1b]11;rgb:')).toEqual([['text', '\x1b]11;rgb:']]);
  });
});

describe('LineEntry', () => {
  /**
   * Sends keys to an entry, starting a new one at Enter.
   *
   * @param {boolean} canAddLine Whether an entry may be of several lines.
   * @param {string} typed What to type.
   * @returns {{ sent: Array<string>, written: string }} The entries, and what
   *   was written.
   */
  function drive(canAddLine, typed) {
    const reader  = new LineReader();
    const sent    = [];
    let   written = '';
    const entry   = new LineEntry((text) => { written += text; }, canAddLine);

    entry.draw();

    for (const event of reader.read(typed)) {
      if (entry.apply(event) === 'enter') {
        sent.push(entry.next(true));
      }

      entry.draw();
    }

    return { sent, written };
  }

  test('writes a prompt for each entry, and for each line', () => {
    expect(drive(true, '1\n2 +\x1b\n3\n')).toEqual(
      { sent: ['1', '2 +\n3'], written: '> > | > ' });
    expect(drive(false, '1\x1b\n2\n')).toEqual(
      { sent: ['1', '2'], written: '> > > ' });
  });

  test('goes to the next row after an entry which is given up', () => {
    let   written = '';
    const entry   = new LineEntry((text) => { written += text; }, true);

    entry.apply({ key: 'text', text: 'a' });

    expect(entry.isEmpty).toBe(false);
    expect(entry.next(false)).toBe('a');
    expect(entry.isEmpty).toBe(true);
    expect(written).toBe('> \n');
  });
});
