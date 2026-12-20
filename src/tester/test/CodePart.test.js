import { CodePart } from 'flan-tester/site/CodePart.js';

/**
 * Describes parts, each as its prompts and its segments' texts, with `flan:`
 * before one which is Flan; or, for output, as just `out` and the text.
 *
 * @param {Array<CodePart>} parts The parts.
 * @returns {Array<Array<string>>} The descriptions.
 */
function describeParts(parts) {
  return parts.map((part) => {
    const texts = part.segments.map(({ text, languages }) =>
      (languages.length === 0) ? text : `${languages.join()}:${text}`);

    return part.isOutput
      ? ['out', ...texts]
      : [part.prompt, part.nextPrompt, ...texts];
  });
}

describe('allOfSession()', () => {
  test('takes an interactive session apart, output and blank lines too', () => {
    const output = ['> fn f() {', '|', '|   => 1', '| }', '> f()', '1', '| 2'];
    const lines  = ['$ flan', ...output, '', '$ ls', 'a'];
    const parts  = CodePart.allOfSession(lines, [
      { at: 0, text: 'flan', output, entries: ['fn f() {\n\n  => 1\n}', 'f()'] },
      { at: 9, text: 'ls', output: ['a'], entries: null }
    ]);

    expect(describeParts(parts)).toStrictEqual([
      ['$ ', '', 'flan'],
      ['> ', '| ', 'flan:fn f() {\n\n  => 1\n}'],
      ['> ', '| ', 'flan:f()'],
      ['out', '1\n| 2'],
      ['out', ''],
      ['$ ', '', 'ls'],
      ['out', 'a']
    ]);
  });

  test.each`
    command                              | expected
    ${'flan --eval \'1 + 2\' x'}         | ${['flan --eval \'', 'flan:1 + 2', '\' x']}
    ${'a | flan --eval=\'b\n c\'; echo'} | ${['a | flan --eval=\'', 'flan:b\n c', '\'; echo']}
    ${'flan --eval \'a\'\\\'\'b\''}      | ${['flan --eval \'a\'\\\'\'b\'']}
    ${'flan --eval "a"'}                 | ${['flan --eval "a"']}
    ${'fvi <<<\'1\''}                    | ${['fvi <<<\'1\'']}
  `('takes the command `$command` apart', ({ command, expected }) => {
    const lines = `$ ${command}`.split('\n');
    const parts = CodePart.allOfSession(
      lines, [{ at: 0, text: command, output: [], entries: null }]);

    expect(describeParts(parts)).toStrictEqual([['$ ', '', ...expected]]);
  });
});
