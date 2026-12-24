import { CaseFile } from 'flan-tester/conformance/CaseFile.js';
import { SyntaxInputs } from 'flan-tester/conformance/SyntaxInputs.js';

/**
 * Gets the skip reasons of the texts in a syntax, by name, for one case file.
 *
 * @param {string} syntax The syntax.
 * @param {string} names The names of its file sections, separated by spaces.
 * @param {Array<[string, number, string]>} commands The commands: the command
 *   line, the exit status, and the first line of stderr (empty for none).
 * @returns {object} For each text, `null`, `'rejected'`, or `'unread'`.
 */
function reasons(syntax, names, commands) {
  const sections = names.split(' ').map((name) => `${name}:\nx\n--\n`);
  const cases    = commands.map(([text, status, stderr]) => {
    const err  = (stderr === '') ? '' : `stderr:\n${stderr}\n--\n`;
    const exit = (status === 0) ? '' : `exit ${status}\n`;
    return `$ ${text}\n--\n${err}${exit}`;
  });

  const file   = CaseFile.parse('a/a-b.case.txt',
    [...sections, ...cases].join('\n'), () => new Uint8Array(0));
  const result = {};

  for (const { path, skipReason } of SyntaxInputs.of([file], syntax)) {
    const short = /another file/.test(skipReason ?? '') ? 'unread' : 'rejected';
    result[path.replace('a/a-b/', '')] = skipReason && short;
  }

  return result;
}

describe('of()', () => {
  test('rejects an unknown syntax', () => {
    expect(() => SyntaxInputs.of([], 'florp')).toThrow(/Unknown syntax: florp/);
  });

  test('gets the texts by suffix, with their paths and content', () => {
    const file = CaseFile.parse('g/a/a-b.case.txt', [
      'x.flan:', 'one', '--',
      'x.fval:', 'two', '-- no-newline',
      'x.fval1:', 'three', '--',
      'x.txt:', 'four', '--',
      '$ fvi', '--', ''
    ].join('\n'), () => new Uint8Array(0));
    const get = (syntax) => SyntaxInputs.of([file], syntax)
      .map(({ path, bytes }) => [path, new TextDecoder().decode(bytes)]);

    expect(get('flan')).toEqual([['g/a/a-b/x.flan', 'one\n']]);
    expect(get('fval1')).toEqual([
      ['g/a/a-b/x.fval', 'two'],
      ['g/a/a-b/x.fval1', 'three\n']
    ]);
  });

  test('covers the files of a case directory like the inline ones', () => {
    const file = CaseFile.parse('a/a-b/main.case.txt', [
      'in.flan:', '1', '--',
      '$ flan in.flan', '1', '--',
      '$ flan bad.flan', '--',
      'stderr:', 'bad.flan:1:1: Expected a value.', '--', 'exit 1', ''
    ].join('\n'), () => new Uint8Array(0), [
      { path: 'a/a-b/bad.flan', text: '(\n' },
      { path: 'a/a-b/child.flan', text: '2\n' }
    ]);

    expect(SyntaxInputs.of([file], 'flan')
      .map(({ path, skipReason }) => [path, skipReason === null])).toEqual([
      ['a/a-b/in.flan', true],
      ['a/a-b/bad.flan', false],
      ['a/a-b/child.flan', true]
    ]);
  });

  test.each([
    ['a program file', 'flan p.flan', 'p.flan'],
    ['a program on stdin', 'flan - < p.flan', '(stdin)'],
    ['`--load-from`', 'fvi --no-read --load-from=p.flan', 'p.flan'],
    ['`flan-code` from stdin', 'fvi --read-format=flan-code < p.flan', '(stdin)'],
    ['`flan-code` from a file',
      'fvi --read-format=flan-code --read-from=p.flan', 'p.flan'],
    ['a program which reads stdin as Flan',
      'flan --eval \'flanCode.read(stdin)\' < p.flan', '(stdin)'],
    ['a pipeline', 'flan --debug-ast p.flan | cat', 'p.flan'],
    ['a program which opens it', 'flan --eval \'run("p.flan")\'', 'p.flan']
  ])('skips a program with an expected syntax error: %s', (_unused, text, path) => {
    const stderr = `${path}:1:2: Expected a value.`;
    expect(reasons('flan', 'p.flan', [[text, 1, stderr]]))
      .toEqual({ 'p.flan': 'rejected' });
  });

  test.each([
    ['a runtime error', 'flan p.flan', 'p.flan:1:2-5: Cannot do that.'],
    ['an unbound one-letter variable', 'flan p.flan',
      'p.flan:1:2: Unbound variable: `x`.'],
    ['a usage error', 'flan p.flan', 'flan: No.'],
    ['an error in it as FVAL1', 'fvi < p.flan', '(stdin):1:2: Unexpected word.'],
    ['an error in it as FVAL1, by name', 'fvi --read-from=p.flan',
      'p.flan:1:2: Unexpected word.'],
    ['an error in it in a format a pipeline does not tell',
      'fvi --read-from=p.flan | cat', 'p.flan:1:2: Unexpected word.'],
    ['an error in its input', 'fvi --load-from=p.flan', '(stdin):1:2: No.'],
    ['an error in a file with a longer name', 'flan p.flan2',
      'p.flan2:1:2: Expected a value.']
  ])('keeps a program in spite of %s', (_unused, text, stderr) => {
    expect(reasons('flan', 'p.flan', [[text, 1, stderr]]))
      .toEqual({ 'p.flan': null });
  });

  test('keeps a program which no command names', () => {
    expect(reasons('flan', 'p.flan child.flan', [['flan p.flan', 0, '']]))
      .toEqual({ 'p.flan': null, 'child.flan': null });
  });

  test.each([
    ['stdin', 'fvi < v.fval', '(stdin):1:2: No.'],
    ['a file', 'fvi --read-from=v.fval', 'v.fval:1:2: No.'],
    ['the `--tty` record', 'fvi --tty=@v.fval', 'fvi: --tty: v.fval:1:2: No.']
  ])('skips an FVAL1 text with an expected syntax error: %s',
    (_unused, text, stderr) => {
      expect(reasons('fval1', 'v.fval', [[text, 1, stderr]]))
        .toEqual({ 'v.fval': 'rejected' });
    });

  test('reads a `.fval1` program as FVAL1', () => {
    const error = 'p.fval1:1:2: No.';
    expect(reasons('fval1', 'p.fval1', [['flan p.fval1', 1, error]]))
      .toEqual({ 'p.fval1': 'rejected' });
  });

  test('keeps a text which another command reads without an error', () => {
    /** @type {[string, number, string]} */
    const whole = ['fvi --read-format=fval1:whole-file < v.fval', 1,
      '(stdin):1:3: Unexpected token `2` after the value.'];
    /** @type {[string, number, string]} */
    const ok    = ['fvi < v.fval', 0, ''];

    expect(reasons('fval1', 'v.fval', [whole, ok])).toEqual({ 'v.fval': null });
    expect(reasons('fval1', 'v.fval', [ok, whole])).toEqual({ 'v.fval': null });
  });

  test('does not count a success in another format', () => {
    expect(reasons('fval1', 'v.fval', [
      ['fvi < v.fval', 1, '(stdin):1:2: No.'],
      ['fvi --read-format=string < v.fval', 0, '']
    ])).toEqual({ 'v.fval': 'rejected' });
  });

  test('skips a text only where an error in another file comes first', () => {
    const text  = 'fvi --read-from=a.fval --read-from=b.fval '
      + '--read-from=c.fval';
    const error = 'b.fval:1:2: No.';

    expect(reasons('fval1', 'a.fval b.fval c.fval', [[text, 1, error]]))
      .toEqual({ 'a.fval': null, 'b.fval': 'rejected', 'c.fval': 'unread' });
    expect(reasons('fval1', 'a.fval b.fval c.fval',
      [[text, 1, error], ['cat c.fval', 0, '']]))
      .toEqual({ 'a.fval': null, 'b.fval': 'rejected', 'c.fval': null });
  });
});
