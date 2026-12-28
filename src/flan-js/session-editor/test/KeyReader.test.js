import { KeyReader } from '#x/KeyReader';

/**
 * Reads some input, and flushes it.
 *
 * @param {Array<string>} chunks The input.
 * @returns {Array<string|Array<string>>} The keys: the name of each, or for one
 *   with text, both.
 */
function keysOf(...chunks) {
  const reader = new KeyReader();
  const events = chunks.flatMap((chunk) => reader.read(chunk));

  return [...events, ...reader.flush()]
    .map(({ key, text }) => (text === '') ? key : [key, text]);
}

/**
 * Splits a text in two at each place in turn.
 *
 * @param {string} text The text.
 * @returns {Array<[string, string]>} The halves.
 */
function splits(text) {
  return Array.from({ length: text.length - 1 }, (_unused, i) =>
    [text.slice(0, i + 1), text.slice(i + 1)]);
}

describe('KeyReader', () => {
  test('reads a run of text as one, and the keys around it', () => {
    expect(keysOf('13\x1b[D2\r')).toEqual(
      [['text', '13'], 'left', ['text', '2'], 'enter']);
    expect(keysOf('a👩‍🚀é\x7f')).toEqual([['text', 'a👩‍🚀é'], 'backspace']);
  });

  test.each([
    ['\x01 \x1b[H \x1bOH \x1b[1~ \x1b[7~',                      'lineStart'],
    ['\x05 \x1b[F \x1bOF \x1b[4~ \x1b[8~',                      'lineEnd'],
    ['\x02 \x1b[D \x1bOD',                                      'left'],
    ['\x06 \x1b[C \x1bOC',                                      'right'],
    ['\x10 \x1b[A \x1bOA',                                      'up'],
    ['\x0e \x1b[B \x1bOB',                                      'down'],
    ['\x1bb \x1b[1;3D \x1b[1;5D',                               'wordStart'],
    ['\x1bf \x1b[1;3C \x1b[1;5C',                               'wordEnd'],
    ['\x08 \x7f',                                               'backspace'],
    ['\x1b[3~',                                                 'delete'],
    ['\x17 \x1b\x7f \x1b\x08',                                  'deleteWordBefore'],
    ['\x0b',                                                    'deleteToLineEnd'],
    ['\x15',                                                    'deleteToLineStart'],
    ['\x04',                                                    'deleteOrEnd'],
    ['\x03',                                                    'interrupt'],
    ['\x1a',                                                    'suspend'],
    ['\x0c',                                                    'clearScreen'],
    ['\r \n',                                                   'enter'],
    ['\x1b\r \x1b\n \x1b[13;2u \x1b[13;3u \x1b[27;2;13~ \x1b[27;3;13~', 'newLine']
  ])('reads each of %j as `%s`, however it is split', (sequences, key) => {
    for (const sequence of sequences.split(' ')) {
      expect(keysOf(`a${sequence}b`)).toEqual([['text', 'a'], key, ['text', 'b']]);

      for (const [before, after] of splits(sequence)) {
        expect(keysOf(before, after)).toEqual([key]);
      }
    }
  });

  test('drops a key which has no meaning', () => {
    // Tab, `Ctrl-G`, F1, F5, Insert, Shift-Left, `Opt-x`, and `Opt-🍮`.
    for (const sequence of [
      '\t', '\x07', '\x1bOP', '\x1b[15~', '\x1b[2~', '\x1b[1;2D', '\x1bx',
      '\x1b🍮'
    ]) {
      expect(keysOf(`a${sequence}b`)).toEqual([['text', 'a'], ['text', 'b']]);
    }
  });

  test('reads a carriage return and a line feed as one `enter`', () => {
    expect(keysOf('1\r\n2\r\n')).toEqual(
      [['text', '1'], 'enter', ['text', '2'], 'enter']);
    expect(keysOf('\r', '\n')).toEqual(['enter']);
    expect(keysOf('\r\r\n\n')).toEqual(['enter', 'enter', 'enter']);
  });

  test('reads a paste as it is but for its line breaks', () => {
    const paste = '\x1b[200~a\r\nb\rc\nd\t\x03\x1b[A\x1b]11;rgb:0/0/0\x07\x1b[201~';
    const text  = 'a\nb\nc\nd\t\x03\x1b[A\x1b]11;rgb:0/0/0\x07';

    expect(keysOf(`${paste}\r`)).toEqual([['paste', text], 'enter']);

    for (const [before, after] of splits(paste)) {
      const keys = keysOf(before, after);

      expect(keys.every(([key]) => key === 'paste')).toBe(true);
      expect(keys.map(([, part]) => part).join('')).toBe(text);
    }
  });

  test('drops the terminal\'s replies whole, however they are split', () => {
    for (const reply of [
      '\x1b]11;rgb:1e1e/1e1e/1e1e\x07', '\x1b]11;rgb:f/f/f\x1b\\', '\x1b]11;\x07',
      '\x1b[?62;22c'
    ]) {
      expect(keysOf(`10 * ${reply}1`)).toEqual([['text', '10 * '], ['text', '1']]);

      for (const [before, after] of splits(reply)) {
        expect(keysOf(before, after)).toEqual([]);
      }
    }
  });

  test('takes as typed what is like a reply but is not one', () => {
    const long = `]11;${'x'.repeat(60)}`;

    expect(keysOf(`\x1b${long}\x07`)).toEqual([['text', long]]);
    expect(keysOf(`\x1b${long.slice(0, 40)}`, `${long.slice(40)}\x07`))
      .toEqual([['text', long]]);
    expect(keysOf('\x1b]2;title\x07')).toEqual([['text', ']2;title']]);
    expect(keysOf('\x1b[?6x')).toEqual([['text', '[?6x']]);
    expect(keysOf('\x1b]11;rgb\x1b[A')).toEqual([['text', ']11;rgb'], 'up']);
  });

  test('is waiting only where what is held may be all there is', () => {
    const reader = new KeyReader();

    for (const [text, isWaiting, flushed] of /** @type {Array<*>} */ ([
      ['a',            false, []],
      ['\x1b',         true,  []],
      ['\x1b[',        true,  ['[']],
      ['\x1bO',        true,  ['O']],
      ['\x1b]11;rgb:', true,  [']11;rgb:']],
      ['\x1b[?62;',    true,  ['[?62;']],
      ['\x1b[20',      false, ['[20']],
      ['\x1b[200~\x1b[20', false, []]
    ])) {
      reader.read(text);

      expect(reader.isWaiting).toBe(isWaiting);

      if (!text.includes('~')) {
        expect(reader.flush().map((e) => e.text)).toEqual(flushed);
        expect(reader.isWaiting).toBe(false);
      }
    }
  });

  test('is replying only where what is held is surely the start of a reply', () => {
    for (const [text, isReplying] of /** @type {Array<*>} */ ([
      ['a',           false],
      ['\x1b',        false],
      ['\x1b[',       false],
      ['\x1b]11',     false],
      ['\x1b]11;',    true],
      ['\x1b]11;rgb', true],
      ['\x1b[?',      true],
      ['\x1b[?62;1',  true],
      ['\x1b[?62;1c', false]
    ])) {
      const reader = new KeyReader();

      reader.read(text);
      expect(reader.isReplying).toBe(isReplying);
      reader.flush();
      expect(reader.isReplying).toBe(false);
    }
  });
});
