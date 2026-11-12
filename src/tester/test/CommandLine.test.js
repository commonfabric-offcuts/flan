import { CommandLine } from 'fabrival-tester/conformance/CommandLine.js';

/**
 * Recognizes a command line which must be recognized.
 *
 * @param {string} text The command line.
 * @returns {CommandLine} The result.
 */
function recognized(text) {
  const result = CommandLine.recognize(text);

  if (result === null) {
    throw new Error(`Not recognized: ${text}`);
  }

  return result;
}

describe('recognize()', () => {
  test('recognizes the plain shape', () => {
    const c = recognized('fvi --write-format=compact < value.txt');

    expect(c.args).toStrictEqual(['--write-format=compact']);
    expect(c.stdinFile).toBe('value.txt');
    expect(c.quoted).toBe(false);
    expect([...c.env]).toStrictEqual([]);
  });

  test('handles quoting, assignments, and the quote pipe', () => {
    const c = recognized(
      'TERM=xterm A=1 fvi \'value["a b"]\' "x\\"y" '
      + '--p=\'{ s: { color: "red" } }\' < f | quote');

    expect([...c.env]).toStrictEqual([['TERM', 'xterm'], ['A', '1']]);
    expect(c.args).toStrictEqual(
      ['value["a b"]', 'x"y', '--p={ s: { color: "red" } }']);
    expect(c.stdinFile).toBe('f');
    expect(c.quoted).toBe(true);
  });

  test('takes a backslash as an escape outside quotes', () => {
    expect(recognized('fvi a\\ b').args).toStrictEqual(['a b']);
  });

  test('joins a continued command as the shell does', () => {
    const c = recognized(
      'fvi --write-format=compact \\\n  \'value.type; value.size\' \\\n'
      + '  "x\\\ny" < va\\\nlue.txt \\\n  | quote');

    expect(c.args).toStrictEqual(
      ['--write-format=compact', 'value.type; value.size', 'xy']);
    expect(c.stdinFile).toBe('value.txt');
    expect(c.quoted).toBe(true);
  });

  test('keeps a backslash-newline inside single quotes', () => {
    expect(recognized('fvi \'a\\\nb\' < v').args).toStrictEqual(['a\\\nb']);
  });

  test('tells a continued command ends in quote', () => {
    expect(CommandLine.endsInQuote('cat x \\\n  | quote')).toBe(true);
    expect(CommandLine.endsInQuote('cat x \\\n  | wc')).toBe(false);
  });

  test.each([
    'cat f',
    'fvi < a < b',
    'fvi <',
    'fvi | quote extra',
    'fvi | cat',
    'fvi $HOME',
    'fvi "$x"',
    'fvi `x`',
    'fvi $\'a\\nb\'',
    'fvi x$\'y\'',
    'fvi a`b`',
    'fvi a; b',
    'fvi > out',
    'fvi "unbalanced',
    'fvi \'unbalanced',
    'fvi trailing\\',
    '"fvi" x'
  ])('does not recognize `%s`', (text) => {
    expect(CommandLine.recognize(text)).toBeNull();
  });
});
