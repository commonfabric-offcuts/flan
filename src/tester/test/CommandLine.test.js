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
      'fvi --write-format=compact \\\n  \'it.type; it.size\' \\\n'
      + '  "x\\\ny" < va\\\nlue.txt \\\n  | quote');

    expect(c.args).toStrictEqual(
      ['--write-format=compact', 'it.type; it.size', 'xy']);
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

  describe('with `$(cat <name>)` in a double-quoted word', () => {
    /**
     * Makes a stand-in for a case file, with the given sections.
     *
     * @param {Record<string, Uint8Array|string>} sections Each section's
     *   contents, by name.
     * @returns {{ fileNamed: (name: string) => ?{ bytes: Uint8Array } }} The
     *   stand-in.
     */
    function caseFile(sections) {
      return {
        fileNamed: (name) => {
          const contents = sections[name];

          if (contents === undefined) {
            return null;
          }

          return {
            bytes: (typeof contents === 'string')
              ? new TextEncoder().encode(contents)
              : contents
          };
        }
      };
    }

    test('puts the section\'s text there, less its final line breaks', () => {
      const file = caseFile({ 'p.fval': '{ a: "x y" }\n\n' });
      const c    = CommandLine.recognize(
        'fvi --tty="{ o: $(cat p.fval), w: 50 }" < v', file);

      expect(c?.args).toStrictEqual(['--tty={ o: { a: "x y" }, w: 50 }']);
      expect(c?.stdinFile).toBe('v');
    });

    test('keeps a line break inside the text', () => {
      const file = caseFile({ p: 'a\nb\n' });

      expect(CommandLine.recognize('fvi "$(cat p)"', file)?.args)
        .toStrictEqual(['a\nb']);
    });

    test('takes the text as it is, with no further expansion', () => {
      const file = caseFile({ p: '$(cat p) "q" \\ `x`' });

      expect(CommandLine.recognize('fvi "<$(cat p)>"', file)?.args)
        .toStrictEqual(['<$(cat p) "q" \\ `x`>']);
    });

    test('is empty text when no case file is given', () => {
      expect(recognized('fvi "a$(cat p.fval)b"').args).toStrictEqual(['ab']);
    });

    test('is not recognized for a section the case file lacks', () => {
      expect(CommandLine.recognize('fvi "$(cat q)"', caseFile({ p: 'x' })))
        .toBeNull();
    });

    test('is not recognized for a section which is not UTF-8', () => {
      const file = caseFile({ p: new Uint8Array([0xff, 0xfe]) });

      expect(CommandLine.recognize('fvi "$(cat p)"', file)).toBeNull();
    });

    test.each([
      'fvi $(cat p)',
      'fvi \'$(cat p)\' "$(cat  p)"',
      'fvi "$(cat p q)"',
      'fvi "$(cat ../p)"',
      'fvi "$(echo p)"',
      'fvi "$(cat p"'
    ])('is not recognized in `%s`', (text) => {
      expect(CommandLine.recognize(text, caseFile({ p: 'x' }))).toBeNull();
    });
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
