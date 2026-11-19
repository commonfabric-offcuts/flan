import { CaseWriter } from 'fabrival-tester/conformance/CaseWriter.js';
import { CommandLine } from 'fabrival-tester/conformance/CommandLine.js';

describe('wrapCommand()', () => {
  test('leaves a line that fits alone', () => {
    expect(CaseWriter.wrapCommand('fvi --write-format=compact < v.txt'))
      .toStrictEqual(['$ fvi --write-format=compact < v.txt']);
  });

  test('breaks between words, never inside a quoted one', () => {
    const text  = 'fvi --read-format=fvj1 --write-format=compact '
      + '\'it.hash("fid1"); it.hash; it.type\' < value.txt';
    const lines = CaseWriter.wrapCommand(text);

    expect(lines).toStrictEqual([
      '$ fvi --read-format=fvj1 --write-format=compact \\',
      '  \'it.hash("fid1"); it.hash; it.type\' < value.txt'
    ]);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(80);
    }
  });

  test('reads back as the same command', () => {
    const text  = 'fvi --write-format=compact --read-format=fval1 '
      + '--tty=\'{ color: @ansi16, width: 50, paletteOverrides: '
      + '{ border: { background: "white" }, string: { color: "red" } } }\' '
      + '"a\\"b" < source-1.txt | quote';
    const lines = CaseWriter.wrapCommand(text);
    const back  = CommandLine.recognize(lines.join('\n').slice(2));

    expect(lines.length).toBeGreaterThan(1);
    expect(back).not.toBeNull();
    expect(back?.args).toStrictEqual(CommandLine.recognize(text)?.args);
    expect(back?.quoted).toBe(true);
  });

  test('leaves a word that cannot fit on an overlong line of its own', () => {
    const word  = `'${'x'.repeat(90)}'`;
    const lines = CaseWriter.wrapCommand(`fvi ${word} < v.txt`);

    expect(lines).toStrictEqual(['$ fvi \\', `  ${word} \\`, '  < v.txt']);
  });

  test('honors a smaller width', () => {
    expect(CaseWriter.wrapCommand('fvi a b c < v', 12))
      .toStrictEqual(['$ fvi a b \\', '  c < v']);
  });
});

describe('comment()', () => {
  test('wraps long text at spaces within the line width, honoring newlines', () => {
    const writer = new CaseWriter();
    const long   = 'word '.repeat(30).trim();

    writer.comment(`${long}\nsecond paragraph`);

    const lines = writer.text.split('\n').filter((l) => l !== '');

    expect(lines[0]).toBe('#');
    expect(lines[lines.length - 1]).toBe('#');

    const inner = lines.slice(1, -1);

    expect(inner.every((l) => l.startsWith('# '))).toBe(true);
    expect(inner.every((l) => l.length <= CaseWriter.LINE_WIDTH)).toBe(true);
    expect(inner[inner.length - 1]).toBe('# second paragraph');
    expect(inner.slice(0, -1).join(' ').replace(/# /g, '')).toBe(long);
  });

  test('is bracketed by bare `#` lines, and comes first with no blank line', () => {
    const writer = new CaseWriter();

    writer.comment('Header.');
    writer.file('v.txt', '1\n');
    expect(writer.text).toBe('#\n# Header.\n#\n\nv.txt:\n1\n--\n');
  });
});
