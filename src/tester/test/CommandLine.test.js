import { CaseFile } from 'flan-tester/conformance/CaseFile.js';
import { CommandLine } from 'flan-tester/conformance/CommandLine.js';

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
      'TERM=xterm A=1 fvi \'it["a b"]\' "x\\"y" '
      + '--p=\'{ s: { color: "red" } }\' < f | quote');

    expect([...c.env]).toStrictEqual([['TERM', 'xterm'], ['A', '1']]);
    expect(c.args).toStrictEqual(
      ['it["a b"]', 'x"y', '--p={ s: { color: "red" } }']);
    expect(c.stdinFile).toBe('f');
    expect(c.quoted).toBe(true);
  });

  test('takes a backslash as an escape outside quotes', () => {
    expect(recognized('fvi a\\ b').args).toStrictEqual(['a b']);
  });

  test('joins a continued command as the shell does', () => {
    const c = recognized(
      'fvi --write-format=compact \\\n  \'it.class; it.size\' \\\n'
      + '  "x\\\ny" < va\\\nlue.txt \\\n  | quote');

    expect(c.args).toStrictEqual(
      ['--write-format=compact', 'it.class; it.size', 'xy']);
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

  describe('given the case which the command is of', () => {
    const file = CaseFile.parse('area/area-what.case.txt', [
      'p.flan:', 'const x = "$HOME"', '', '=> x', '', '', '--',
      'bytes.txt: values', '#0x[ff]', '--',
      'nul.txt: values', '#0x[00]', '--',
      'q.flan:', 'fn f() => 1', '--',
      '$ flan p.flan', '--', ''
    ].join('\n'), (text) => Uint8Array.of(text.includes('ff') ? 0xff : 0x00));

    test.each([
      ['flan --eval "$(cat p.flan)"', []],
      ['flan --eval \\\n  "$(cat p.flan)"', []],
      ['A=1 flan --eval "$(cat p.flan)" a \'b c\' < p.flan | quote', ['a', 'b c']]
    ])('takes `cat` of a file as the program in `%s`', (text, rest) => {
      // The newlines at the end go, and nothing in the text is expanded.
      expect(CommandLine.recognize(text, file)?.args).toStrictEqual(
        ['--eval', 'const x = "$HOME"\n\n=> x', ...rest]);
    });

    test('joins the texts of several files', () => {
      // Only the newlines at the very end go.
      expect(CommandLine
        .recognize('flan --eval "$(cat q.flan p.flan q.flan)"', file)?.args)
        .toStrictEqual(['--eval',
          'fn f() => 1\nconst x = "$HOME"\n\n=> x\n\n\nfn f() => 1']);
    });

    test.each([
      'flan --eval "$(cat other.flan)"',
      'flan --eval "$(cat bytes.txt)"',
      'flan --eval "$(cat nul.txt)"',
      'flan --eval "$(cat p.flan other.flan)"',
      'flan --eval "$(cat p.flan bytes.txt)"',
      'flan --eval "$(cat p.flan  q.flan)"',
      'flan --eval "$(cat p.flan )"',
      'flan --eval "$(cat)"',
      'flan --eval "$(cat p.flan; cat q.flan)"',
      'flan --eval "$(cat  p.flan)"',
      'flan --eval "$(cat ./p.flan)"',
      'flan --eval "$(cat p.flan) "',
      'flan --eval "$(cat p.flan)"x',
      'flan --eval x"$(cat p.flan)"',
      'flan --eval $(cat p.flan)',
      'flan --eval -- "$(cat p.flan)"',
      'flan "$(cat p.flan)"',
      'flan < "$(cat p.flan)"',
      'fvi "$(cat p.flan)"',
      'fvi --eval "$(cat p.flan)"',
      '"$(cat p.flan)"'
    ])('does not recognize the expansion in `%s`', (text) => {
      expect(CommandLine.recognize(text, file)).toBeNull();
    });
  });

  test.each([
    'flan --eval "$(cat p)"',
    'fvi $(cat p)',
    'fvi "$(cat p)"',
    'fvi "a$(cat p.fval)b"',
    'fvi "$(echo p)"',
    'fvi "$x"'
  ])('does not recognize the expansion in `%s`', (text) => {
    expect(CommandLine.recognize(text)).toBeNull();
  });

  test.each([
    'cat f',
    'fvi < a < b',
    'fvi <',
    'flan - < <(fvi it)',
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
