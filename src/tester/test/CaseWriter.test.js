import { CaseWriter } from 'fabrival-tester/conformance/CaseWriter.js';
import { CommandLine } from 'fabrival-tester/conformance/CommandLine.js';

describe('wrapCommand()', () => {
  test('leaves a line that fits alone', () => {
    expect(CaseWriter.wrapCommand('fvi --write-format=compact < v.txt'))
      .toStrictEqual(['$ fvi --write-format=compact < v.txt']);
  });

  test('breaks between words, never inside a quoted one', () => {
    const text  = 'fvi --read-format=fvj1 --write-format=compact '
      + '\'value.hashUsing("fid1"); value.hash\' < value.txt';
    const lines = CaseWriter.wrapCommand(text);

    expect(lines).toStrictEqual([
      '$ fvi --read-format=fvj1 --write-format=compact \\',
      '  \'value.hashUsing("fid1"); value.hash\' < value.txt'
    ]);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(80);
    }
  });

  test('reads back as the same command', () => {
    const text  = 'fvi --tty-color=on:ansi16 --tty-width=40 '
      + '--tty-color-palette=\'{ border: { background: "white" }, '
      + 'string: { color: "red" } }\' "a\\"b" < source-1.txt | quote';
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
