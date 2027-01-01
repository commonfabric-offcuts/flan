import { CaseFile } from 'flan-tester/conformance/CaseFile.js';

const encoder = new TextEncoder();
const text    = (bytes) => new TextDecoder().decode(bytes);
const values  = (t) => encoder.encode(`<${t.trim()}>`);

/**
 * Gets a file section which must exist.
 *
 * @param {CaseFile} file The case file.
 * @param {string} name The section name.
 * @returns {object} The section.
 */
function section(file, name) {
  const result = file.fileNamed(name);

  if (result === null) {
    throw new Error(`No section: ${name}`);
  }

  return result;
}

describe('isCaseFile()', () => {
  test.each`
    path                                               | expected
    ${'array/array-1.case.txt'}                        | ${true}
    ${'array/array-round-trips.case.txt'}              | ${true}
    ${'x/y/array/array-anything.case.txt'}             | ${true}
    ${'array/array-1/main.case.txt'}                   | ${true}
    ${'array/array-round-trips/main.case.txt'}         | ${true}
    ${'x/y/array/array-anything/main.case.txt'}        | ${true}
    ${'labs/fvj1Fixture/fvj1Fixture-12/main.case.txt'} | ${true}
    ${'array/array-1.txt'}                             | ${false}
    ${'array/array-1.case'}                            | ${false}
    ${'array/array-1.CASE.txt'}                        | ${false}
    ${'array/array-1.x.case.txt'}                      | ${false}
    ${'array/array-1/main.txt'}                        | ${false}
    ${'array/array-1/Main.case.txt'}                   | ${false}
    ${'array/array-1/x.case.txt'}                      | ${false}
    ${'array/array-1/array-1.case.txt'}                | ${false}
    ${'array/array-1/x.txt'}                           | ${false}
    ${'array/array-1/main.case.txt/x.fval'}            | ${false}
    ${'array/array-1/b/b-1/main.case.txt'}             | ${false}
    ${'array/array-1/b/b-1.case.txt'}                  | ${false}
    ${'array/main.case.txt'}                           | ${false}
    ${'fvj1/core/other-1.case.txt'}                    | ${false}
    ${'fvj1/core/other-1/main.case.txt'}               | ${false}
    ${'key-pair/key-pair-1.case.txt'}                  | ${false}
    ${'key-pair/key-pair-1/main.case.txt'}             | ${false}
    ${'array-1.case.txt'}                              | ${false}
    ${'array-1/main.case.txt'}                         | ${false}
    ${'main.case.txt'}                                 | ${false}
    ${'README.md'}                                     | ${false}
  `('returns $expected for $path', ({ path, expected }) => {
    expect(CaseFile.isCaseFile(path)).toBe(expected);
  });
});

describe('nameOf()', () => {
  test.each`
    path                               | expected             | isDirectory
    ${'x/array/array-1.case.txt'}      | ${'x/array/array-1'} | ${false}
    ${'x/array/array-1/main.case.txt'} | ${'x/array/array-1'} | ${true}
  `('returns `$expected` for $path', ({ path, expected, isDirectory }) => {
    expect(CaseFile.nameOf(path)).toBe(expected);
    expect(CaseFile.isDirectoryForm(path)).toBe(isDirectory);
    expect(CaseFile.directoryFormOf(expected) === path).toBe(isDirectory);
  });
});

describe('isCaseDirectoryFile()', () => {
  test.each`
    path                                        | expected
    ${'array/array-1/x.fval'}                   | ${true}
    ${'array/array-1/x.fval1'}                  | ${true}
    ${'array/array-1/x.flan'}                   | ${true}
    ${'array/array-1/x.fvj1'}                   | ${true}
    ${'array/array-1/x.json'}                   | ${true}
    ${'array/array-1/x.jsonc'}                  | ${true}
    ${'array/array-1/x.txt'}                    | ${true}
    ${'fval1/types/array/array-a-b/x.y-2.fval'} | ${true}
    ${'array/array-1/array-1.txt'}              | ${true}
    ${'array/array-1/main.txt'}                 | ${true}
    ${'array/array-1/main.case.txt'}            | ${false}
    ${'array/array-1/MAIN.case.txt'}            | ${false}
    ${'array/array-1/x.case.txt'}               | ${false}
    ${'array/array-1/x.CASE.txt'}               | ${false}
    ${'array/array-1.txt'}                      | ${false}
    ${'array/array-1.case.txt'}                 | ${false}
    ${'array/x.fval'}                           | ${false}
    ${'array/other-1/x.fval'}                   | ${false}
    ${'key-pair/key-pair-1/x.fval'}             | ${false}
    ${'array/array-1/sub/x.fval'}               | ${false}
    ${'array/array-1/b/b-1/x.fval'}             | ${false}
    ${'array/array-1/README.md'}                | ${false}
    ${'array/array-1/x'}                        | ${false}
    ${'array/array-1/.fval'}                    | ${false}
    ${'array/array-1/a b.fval'}                 | ${false}
    ${'array/array-1/a:b.fval'}                 | ${false}
    ${'array/array-1/#a.fval'}                  | ${false}
    ${'README.md'}                              | ${false}
  `('returns $expected for $path', ({ path, expected }) => {
    expect(CaseFile.isCaseDirectoryFile(path)).toBe(expected);
  });
});

describe('fragilityOf()', () => {
  test.each`
    content
    ${'x\n'}
    ${'x\n\n  y\n'}
    ${'--\n'}
    ${'\u{e9}\u{1f600}\n'}
  `('returns `null` for $content', ({ content }) => {
    expect(CaseFile.fragilityOf(content)).toBeNull();
  });

  test.each`
    content          | expected
    ${''}            | ${'it is empty'}
    ${'\ufeffx\n'}   | ${'it begins with a byte-order mark'}
    ${'x'}           | ${'it does not end with a newline'}
    ${'x\ny'}        | ${'it does not end with a newline'}
    ${'\n'}          | ${'it begins with a blank line'}
    ${'\nx\n'}       | ${'it begins with a blank line'}
    ${'x\n\n'}       | ${'it ends with a blank line'}
    ${'x\ty\n'}      | ${'it has a tab'}
    ${'x\r\n'}       | ${'it has a control character'}
    ${'x\u001b[\n'}  | ${'it has a control character'}
    ${'x\u0085y\n'}  | ${'it has a control character'}
    ${'x \ny\n'}     | ${'it has whitespace at the end of a line'}
    ${'x\n  \ny\n'}  | ${'it has whitespace at the end of a line'}
    ${'x\u00a0\n'}   | ${'it has whitespace at the end of a line'}
  `('returns `$expected` for such a text', ({ content, expected }) => {
    expect(CaseFile.fragilityOf(content)).toBe(expected);
  });
});

describe('parse()', () => {
  test('parses every form of the format', () => {
    const file = CaseFile.parse('a/a-1.case.txt', [
      '# A comment.',
      '',
      'in.txt:',
      '[1,',
      '',
      '2]',
      '--',
      'raw.txt:',
      'no newline here',
      '-- no-newline',
      'bytes.bin: values',
      '#0x [0102] "x"',
      '--',
      '$ fvi < in.txt',
      '# not a comment',
      'out',
      '--',
      '$ fvi --read=one-value < raw.txt',
      '--',
      'stderr:',
      'fvi: (stdin):1:1: Boom.',
      '--',
      'exit 1',
      '$ cat in.txt',
      '-- < in.txt',
      '$ true',
      '--',
      'exit 0',
      ''
    ].join('\n'), values);

    expect(file.path).toBe('a/a-1.case.txt');
    expect(file.name).toBe('a/a-1');
    expect(file.files.map((f) => f.name))
      .toStrictEqual(['in.txt', 'raw.txt', 'bytes.bin']);
    expect(text(section(file, 'in.txt').bytes)).toBe('[1,\n\n2]\n');
    expect(section(file, 'in.txt').line).toBe(3);
    expect(section(file, 'in.txt').span).toStrictEqual({ start: 2, end: 7 });
    expect(section(file, 'raw.txt').span).toStrictEqual({ start: 7, end: 10 });
    expect(section(file, 'bytes.bin').span)
      .toStrictEqual({ start: 10, end: 13 });
    expect(text(section(file, 'raw.txt').bytes)).toBe('no newline here');
    expect(text(section(file, 'bytes.bin').bytes))
      .toBe('<#0x [0102] "x">');
    expect(file.fileNamed('nope')).toBeNull();

    const [c1, c2, c3, c4] = file.commands;

    expect(file.commands.length).toBe(4);
    expect(c1.line).toBe(14);
    expect(c1.text).toBe('fvi < in.txt');
    expect(text(c1.stdout)).toBe('# not a comment\nout\n');
    expect(text(c1.stderr)).toBe('');
    expect(c1.status).toBe(0);

    expect(c2.text).toBe('fvi --read=one-value < raw.txt');
    expect(text(c2.stdout)).toBe('');
    expect(text(c2.stderr)).toBe('fvi: (stdin):1:1: Boom.\n');
    expect(c2.status).toBe(1);

    expect(c3.text).toBe('cat in.txt');
    expect(text(c3.stdout)).toBe('[1,\n\n2]\n');
    expect(c3.status).toBe(0);

    expect(c4.text).toBe('true');
    expect(text(c4.stdout)).toBe('');
    expect(c4.status).toBe(0);
  });

  test('keeps a `\\r` in content, and takes a file with no final newline', () => {
    const file = CaseFile.parse(
      'a/a-1.case.txt', 'f.txt:\n]\r\n--\n$ fvi < f.txt\n--', values);

    expect(text(section(file, 'f.txt').bytes)).toBe(']\r\n');
    expect(file.commands.length).toBe(1);
  });

  test.each`
    body                                           | message
    ${'f.txt:\nabc\n'}                             | ${'a/a-1.case.txt:1: Unterminated file section (no `--` line).'}
    ${'$ fvi\nout\n'}                              | ${'a/a-1.case.txt:1: Unterminated expected output (no `--` line).'}
    ${'$ fvi\n--\nstderr:\nerr\n'}                 | ${'a/a-1.case.txt:3: Unterminated expected stderr (no `--` line).'}
    ${'$ fvi\n-- < nope\n'}                        | ${'a/a-1.case.txt:2: No file named `nope` in the case directory or in a file section before this line.'}
    ${'f.txt:\n-- < g\n$ fvi\n--\n'}                 | ${'a/a-1.case.txt:2: A file section cannot be terminated with `-- < <name>`.'}
    ${'f.txt:\nx\n--\n$ fvi\nout\n-- < f.txt\n'}   | ${'a/a-1.case.txt:6: A `-- < <name>` terminator must end an empty block.'}
    ${'$ fvi\n--\nexit\n'}                         | ${'a/a-1.case.txt:3: Expected `exit <status>`: exit'}
    ${'$ fvi\n--\nexit one\n'}                     | ${'a/a-1.case.txt:3: Expected `exit <status>`: exit one'}
    ${'stray\n$ fvi\n--\n'}                        | ${'a/a-1.case.txt:1: Expected a file section, a command, a comment, or a blank line: stray'}
    ${'f.txt:\nx\n--\nf.txt:\ny\n--\n$ fvi\n--\n'} | ${'a/a-1.case.txt:4: Duplicate file section: f.txt'}
    ${'stderr:\nx\n--\n$ fvi\n--\n'}               | ${'a/a-1.case.txt:1: A file section may not be named `stderr`.'}
    ${'main.case.txt:\nx\n--\n$ fvi\n--\n'}            | ${'a/a-1.case.txt:1: Cannot use the name `main.case.txt`: only a case file may end with `.case.txt`, and it must be <area>/<area>-<what>.case.txt or <area>/<area>-<what>/main.case.txt.'}
    ${'f.txt:\nx\n--\n'}                           | ${'a/a-1.case.txt: No commands.'}
    ${'../f.txt:\nx\n--\n$ fvi\n--\n'}             | ${'a/a-1.case.txt:1: The name of a file must be of ASCII letters, digits, `.`, `_`, and `-`, and begin with a letter or digit; got `../f.txt`.'}
    ${'\u00e9.txt:\nx\n--\n$ fvi\n--\n'}           | ${'a/a-1.case.txt:1: The name of a file must be of ASCII letters, digits, `.`, `_`, and `-`, and begin with a letter or digit; got `\u00e9.txt`.'}
    ${'$ fvi\n--\n\nexit 1\n'}                     | ${'a/a-1.case.txt:4: Expected a file section, a command, a comment, or a blank line: exit 1'}
    ${'$ fvi\n--\nexit 1\nstderr:\nx\n--\n'}       | ${'a/a-1.case.txt:4: A file section may not be named `stderr`.'}
    ${'requires\n$ fvi\n--\n'}                     | ${'a/a-1.case.txt:1: Expected the name of a need: `nonUtf8Args` and `readOnlyStdoutErrors` are the ones there are.'}
    ${'requires nope\n$ fvi\n--\n'}                | ${'a/a-1.case.txt:1: Unknown need: `nope`. There are `nonUtf8Args` and `readOnlyStdoutErrors`.'}
    ${'requires nonUtf8Args nonUtf8Args\n$ fvi\n--\n'} | ${'a/a-1.case.txt:1: Duplicate need: `nonUtf8Args`.'}
    ${'requires nonUtf8Args\n\n$ fvi\n--\n'}        | ${'a/a-1.case.txt:1: A `requires` line must be directly before the `$` line of a command.'}
    ${'$ fvi\n--\nrequires nonUtf8Args\n'}         | ${'a/a-1.case.txt:3: A `requires` line must be directly before the `$` line of a command.'}
    ${'b: values\n1\n--\n$ fvi\n--\n'}             | ${'a/a-1.case.txt:1: In the values of `b`: Not a blob or a string.'}
  `('throws for a malformed file: $message', ({ body, message }) => {
    const decode = (t) => {
      if (t.trim() === '1') {
        throw new Error('Not a blob or a string.');
      }
      return values(t);
    };
    expect(() => CaseFile.parse('a/a-1.case.txt', body, decode)).toThrow(message);
  });

  test('has what a command requires of its host, from the line before it', () => {
    const { commands, files } = CaseFile.parse('a/a-1.case.txt', [
      'requires:', 'x', '--', '', '$ one', '--', '',
      'requires readOnlyStdoutErrors nonUtf8Args', '$ two', '--', 'exit 1', ''
    ].join('\n'), values);

    expect(files.map((f) => f.name)).toStrictEqual(['requires']);
    expect(commands.map((c) => [c.text, c.line, [...c.needs]])).toStrictEqual([
      ['one', 5, []],
      ['two', 9, ['readOnlyStdoutErrors', 'nonUtf8Args']]
    ]);
  });

  test('gathers continuation lines of a command', () => {
    const file = CaseFile.parse('a/a-1.case.txt', [
      'v.txt:',
      '1',
      '--',
      '$ fvi --write-format=compact \\',
      '  \'it.class\' \\',
      '  < v.txt',
      '"int"',
      '--',
      '$ fvi < v.txt',
      '-- < v.txt',
      ''
    ].join('\n'), values);
    const [first, second] = file.commands;

    expect(first.line).toBe(4);
    expect(first.text).toBe(
      'fvi --write-format=compact \\\n  \'it.class\' \\\n  < v.txt');
    expect(text(first.stdout)).toBe('"int"\n');
    expect(first.span).toStrictEqual({ start: 6, end: 8 });
    expect(second.line).toBe(9);
    expect(second.span).toStrictEqual({ start: 9, end: 10 });
  });

  test('takes only exact terminators as ones', () => {
    const file = CaseFile.parse('a/a-1.case.txt',
      'f.txt:\n---\n-- x\n-- \n --\n--  < a\n-- < a b\n--\n$ fvi\n--\n', values);

    expect(text(section(file, 'f.txt').bytes))
      .toBe('---\n-- x\n-- \n --\n--  < a\n-- < a b\n');
  });

  test('records the names that expectations refer to', () => {
    const { commands } = CaseFile.parse('a/a-1.case.txt',
      'e.txt:\nx\n--\n$ a\n--\nstderr:\n-- < e.txt\n$ b\n-- < e.txt\nstderr:\nx\n--\n$ c\n--\n',
      values);

    expect(commands.map((c) => [c.stdoutReference, c.stderrReference]))
      .toStrictEqual([[null, 'e.txt'], ['e.txt', null], [null, null]]);
    expect(text(commands[0].stderr)).toBe('x\n');
  });

  test('throws for a command continued past the end of the file', () => {
    expect(() => CaseFile.parse('a/a-1.case.txt', 'v.txt:\n1\n--\n$ fvi \\\n', values))
      .toThrow('a/a-1.case.txt:4: The command continues past the end of the file.');
  });

  test('ignores non-case files in parseAll()', () => {
    const files = [
      { path: 'README.md',      text: 'nope' },
      { path: 'a/a-1.case.txt', text: '$ true\n--\n' }
    ];
    expect(CaseFile.parseAll(files, values).map((f) => f.path))
      .toStrictEqual(['a/a-1.case.txt']);
  });
});

describe('parse(), with a case directory', () => {
  const file = (name, t) => ({ path: `g/a/a-1/${name}`, text: t });

  test('takes the files of the directory as files of the case', () => {
    const parsed = CaseFile.parse('g/a/a-1/main.case.txt',
      'in.txt:\nx\n--\n$ fvi < b.fval\n--\n', values,
      [file('b.fval', '[1]\n'), file('c.flan', '--\n')]);

    expect(parsed.files.map((f) => f.name))
      .toStrictEqual(['in.txt', 'b.fval', 'c.flan']);
    expect(text(section(parsed, 'b.fval').bytes)).toBe('[1]\n');
    expect(text(section(parsed, 'c.flan').bytes)).toBe('--\n');
    expect(section(parsed, 'b.fval').sourcePath).toBe('g/a/a-1/b.fval');
    expect(section(parsed, 'b.fval').line).toBeNull();
    expect(section(parsed, 'b.fval').span).toBeNull();
    expect(section(parsed, 'in.txt').sourcePath).toBeNull();
    expect(section(parsed, 'in.txt').line).toBe(1);
  });

  test('resolves a reference to either kind of file', () => {
    const { commands } = CaseFile.parse('g/a/a-1/main.case.txt',
      '$ one\n-- < b.fval\nin.txt:\nx\n--\n$ two\n-- < in.txt\n', values,
      [file('b.fval', '[1]\n')]);

    expect(commands.map((c) => text(c.stdout))).toStrictEqual(['[1]\n', 'x\n']);
    expect(commands[0].stdoutReference).toBe('b.fval');
  });

  test('throws for a reference to a file section after it', () => {
    expect(() => CaseFile.parse('g/a/a-1/main.case.txt',
      '$ one\n-- < in.txt\nin.txt:\nx\n--\n', values,
      [file('b.fval', '[1]\n')])).toThrow(
      'g/a/a-1/main.case.txt:2: No file named `in.txt` in the case directory or in a file section before this line.');
  });

  test('throws for a name that is also a file section\'s', () => {
    expect(() => CaseFile.parse('g/a/a-1/main.case.txt',
      '$ one\n--\nb.fval:\nx\n--\n', values, [file('b.fval', '[1]\n')]))
      .toThrow('g/a/a-1/main.case.txt:3: Duplicate file: `b.fval` is also in the case directory.');
  });

  const SUFFIXES = 'The name of a file in a case directory must end with one of `.fval`, `.fval1`, `.flan`, `.fvj1`, `.json`, `.jsonc`, `.txt`.';

  test.each`
    name           | content      | message
    ${'s/b.fval'}  | ${'1\n'}     | ${'Cannot have a subdirectory in a case directory.'}
    ${'b c.fval'}  | ${'1\n'}     | ${'The name of a file must be of ASCII letters, digits, `.`, `_`, and `-`, and begin with a letter or digit; got `b c.fval`.'}
    ${'b\\c.fval'} | ${'1\n'}     | ${'The name of a file must be of ASCII letters, digits, `.`, `_`, and `-`, and begin with a letter or digit; got `b\\c.fval`.'}
    ${'.fval'}     | ${'1\n'}     | ${'The name of a file must be of ASCII letters, digits, `.`, `_`, and `-`, and begin with a letter or digit; got `.fval`.'}
    ${'b.md'}      | ${'1\n'}     | ${SUFFIXES}
    ${'README.md'} | ${'1\n'}     | ${SUFFIXES}
    ${'stderr'}    | ${'1\n'}     | ${SUFFIXES}
    ${'b.fval'}    | ${null}      | ${'Not a regular file of valid UTF-8. Bytes which are not text must be in a `values` section of the case file.'}
    ${'b.fval'}    | ${'1'}       | ${'Cannot be a file of its own: it does not end with a newline. It must be a file section of the case file.'}
  `('throws for a file that may not be there: $name: $message', ({ name, content, message }) => {
    expect(() => CaseFile.parse('g/a/a-1/main.case.txt', '$ one\n--\n', values,
      [file(name, content)])).toThrow(`g/a/a-1/${name}: ${message}`);
  });

  test.each`
    name
    ${'main.case.txt'}
    ${'Main.case.txt'}
    ${'x.case.txt'}
    ${'x.y.Case.TXT'}
  `('throws for a name with the suffix of a case file: $name', ({ name }) => {
    const message = `Cannot use the name \`${name}\`: only a case file may end with \`.case.txt\`, and it must be <area>/<area>-<what>.case.txt or <area>/<area>-<what>/main.case.txt.`;

    expect(() => CaseFile.parse('g/a/a-1/main.case.txt', '$ one\n--\n', values,
      [file(name, '1\n')])).toThrow(`g/a/a-1/${name}: ${message}`);
    expect(() => CaseFile.parse('g/a/a-1.case.txt',
      `${name}:\n1\n--\n$ one\n--\n`, values))
      .toThrow(`g/a/a-1.case.txt:1: ${message}`);
  });

  test('throws for a file beside the case file of a single-file case', () => {
    expect(() => CaseFile.parse('g/a/a-1.case.txt', '$ one\n--\n', values,
      [file('b.fval', '1\n')]))
      .toThrow('g/a/a-1/b.fval: Not in the case directory of g/a/a-1.case.txt.');
  });

  test.each`
    inline         | directory       | problem
    ${'P.fval'}    | ${['p.fval']}   | ${'`p.fval` and `P.fval`'}
    ${'a.fval'}    | ${[]}           | ${'`a.FVAL` and `a.fval`'}
  `('throws for names which differ only by case: $problem', ({ inline, directory, problem }) => {
    expect(() => CaseFile.parse('g/a/a-1/main.case.txt',
      `a.FVAL:\n1\n--\n${inline}:\n1\n--\n$ one\n--\n`, values,
      directory.map((name) => file(name, '1\n')))).toThrow(
      `g/a/a-1/main.case.txt:4: The names of a case's files must differ by more than case; got ${problem}.`);
  });

  test('throws for names in the case directory which differ only by case', () => {
    expect(() => CaseFile.parse('g/a/a-1/main.case.txt', '$ one\n--\n', values,
      [file('P.fval', '1\n'), file('p.fval', '1\n')])).toThrow(
      'g/a/a-1/p.fval: The names of a case\'s files must differ by more than case; got `P.fval` and `p.fval`.');
  });

  test('throws for a file of another case directory', () => {
    expect(() => CaseFile.parse('g/a/a-2/main.case.txt', '$ one\n--\n', values,
      [file('b.fval', '1\n')]))
      .toThrow('g/a/a-1/b.fval: Not in the case directory of g/a/a-2/main.case.txt.');
  });

  test('throws for a case file which has no text', () => {
    expect(() => CaseFile.parse('g/a/a-2/main.case.txt', null, values))
      .toThrow('g/a/a-2/main.case.txt: Not a regular file of valid UTF-8.');
  });
});

describe('parseEach()', () => {
  const CASE = '$ true\n--\n';

  test('gives each case its own files, in any order of the files', () => {
    const results = CaseFile.parseEach([
      { path: 'a/a-1/x.fval',          text: '1\n' },
      { path: 'a/a-1-b/main.case.txt', text: CASE },
      { path: 'a/a-1/main.case.txt',   text: CASE },
      { path: 'a/a-1-b/x.fval',        text: '2\n' },
      { path: 'a/a-1-b/y.fval',        text: '3\n' },
      { path: 'a/a-1-c.case.txt',      text: CASE },
      { path: 'a/a-2/main.case.txt',   text: CASE },
      { path: 'README.md',             text: null }
    ], values);

    expect(results.map(({ path, error }) => [path, error])).toStrictEqual([
      ['a/a-1-b/main.case.txt', null],
      ['a/a-1/main.case.txt', null],
      ['a/a-1-c.case.txt', null],
      ['a/a-2/main.case.txt', null]
    ]);
    expect(results.map(({ caseFile }) => caseFile?.name))
      .toStrictEqual(['a/a-1-b', 'a/a-1', 'a/a-1-c', 'a/a-2']);
    expect(results.map(
      ({ caseFile }) => caseFile?.files.map((f) => text(f.bytes))))
      .toStrictEqual([['2\n', '3\n'], ['1\n'], [], []]);
  });

  test('reports both case files of a case, and leaves its files out', () => {
    const single    = 'a/a-1.case.txt';
    const directory = 'a/a-1/main.case.txt';
    const results   = CaseFile.parseEach([
      { path: single,             text: CASE },
      { path: directory,          text: CASE },
      { path: 'a/a-1/x.fval',     text: '1\n' },
      { path: 'a/a-10.case.txt',  text: CASE }
    ], values);

    expect(results.map(({ path, error }) => [path, error?.message ?? null]))
      .toStrictEqual([
        ...[single, directory].map((path) => [path,
          `${path}: A case must have only one case file; got ${single} and ${directory}.`]),
        ['a/a-10.case.txt', null]
      ]);
  });

  test('reports a single-file case whose directory has files', () => {
    const results = CaseFile.parseEach([
      { path: 'a/a-1.case.txt', text: CASE },
      { path: 'a/a-1/main.txt', text: CASE }
    ], values);

    expect(results.map(({ error }) => error?.message)).toStrictEqual([
      'a/a-1.case.txt: The case file of a case with a directory must be in it: a/a-1/main.case.txt',
      'a/a-1/main.txt: A case directory must have a case file: a/a-1/main.case.txt'
    ]);
  });

  test('accepts a directory with only a case file', () => {
    const [{ caseFile }] = CaseFile.parseEach(
      [{ path: 'a/a-1/main.case.txt', text: CASE }], values);

    expect(caseFile?.files).toStrictEqual([]);
  });

  test('reports a misplaced case once, and leaves it and its files out', () => {
    const results = CaseFile.parseEach([
      { path: 'g/types/array/array-1.case.txt', text: CASE },
      { path: 'g/types/types-1/main.case.txt',  text: CASE },
      { path: 'g/types/types-1/x.fval',         text: '1\n' }
    ], values);

    expect(results.map(({ path, caseFile }) => [path, caseFile !== null]))
      .toStrictEqual([
        ['g/types/types-1/main.case.txt', false],
        ['g/types/array/array-1.case.txt', true]
      ]);
    expect(results[0].error?.message)
      .toMatch(/^g\/types\/types-1\/main\.case\.txt: Not where a file of a case may be: /);
  });

  test('reports each problem, and parses the cases that have none', () => {
    const results = CaseFile.parseEach([
      { path: 'a/a-1/main.case.txt',       text: CASE },
      { path: 'a/a-1/README.md',           text: 'x\n' },
      { path: 'a/a-2.case.txt',            text: 'stray\n' },
      { path: 'a/a-3/main.case.txt',       text: CASE },
      { path: 'a/a-3/b/b-1/main.case.txt', text: CASE },
      { path: 'a/a-4/x.fval',              text: '1\n' },
      { path: 'a/a-5.case.txt',            text: CASE },
      { path: 'a/notes.txt',               text: 'x\n' }
    ], values);

    expect(results.map(({ path, caseFile }) => [path, caseFile !== null]))
      .toStrictEqual([
        ['a/notes.txt', false],
        ['a/a-4/x.fval', false],
        ['a/a-1/main.case.txt', false],
        ['a/a-2.case.txt', false],
        ['a/a-3/main.case.txt', false],
        ['a/a-5.case.txt', true]
      ]);

    const messages = results.map(({ error }) => error?.message ?? null);

    expect(messages[0]).toMatch(/^a\/notes\.txt: Not where a file of a case may be: /);
    expect(messages[1]).toBe('a/a-4/x.fval: A case directory must have a case file: a/a-4/main.case.txt');
    expect(messages[2]).toMatch(/^a\/a-1\/README\.md: The name of a file /);
    expect(messages[3]).toMatch(/^a\/a-2\.case\.txt:1: Expected /);
    expect(messages[4]).toBe('a/a-3/b/b-1/main.case.txt: Cannot have a subdirectory in a case directory. A case file must be <area>/<area>-<what>.case.txt or <area>/<area>-<what>/main.case.txt.');
    expect(messages[5]).toBeNull();
  });
});

describe('isKnownOtherFile()', () => {
  test.each`
    path                         | expected
    ${'README.md'}               | ${true}
    ${'fval1/README.md'}         | ${true}
    ${'array/array-1/README.md'} | ${false}
    ${'labs/fvj1-fixture.json'}  | ${true}
    ${'labs/hash-fixture.json'}  | ${true}
    ${'labs/provenance.json'}    | ${true}
    ${'readme.md'}               | ${false}
    ${'labs/other.json'}         | ${false}
    ${'fvj1-fixture.json'}       | ${false}
    ${'x/labs/provenance.json'}  | ${false}
    ${'array/array-1.case.txt'}  | ${false}
  `('returns $expected for $path', ({ path, expected }) => {
    expect(CaseFile.isKnownOtherFile(path)).toBe(expected);
  });
});

describe('parseAll()', () => {
  const CASE = '$ true\n--\n';

  test('passes over every kind of known other file', () => {
    const files = [
      { path: 'README.md',                          text: 'x' },
      { path: 'fval1/README.md',                    text: 'x' },
      { path: 'fval1/types/array/array-1.case.txt', text: CASE },
      { path: 'labs/fvj1-fixture.json',             text: '{}' },
      { path: 'labs/hash-fixture.json',             text: '{}' },
      { path: 'labs/provenance.json',               text: '{}' }
    ];
    expect(CaseFile.parseAll(files, values).map((f) => f.path))
      .toStrictEqual(['fval1/types/array/array-1.case.txt']);
  });

  test.each`
    path                                         | why
    ${'fval1/BigArea/BigArea-1.case.txt'}        | ${'an area that is not lowerCamel'}
    ${'fval1/key-pair/key-pair-1/main.case.txt'} | ${'an area that is not an identifier'}
    ${'fvj1/core/other-1.case.txt'}              | ${'a name that does not repeat the area'}
    ${'fvj1/core/other-1/main.case.txt'}         | ${'a directory that does not repeat the area'}
    ${'fvj1/core/core.case.txt'}                 | ${'a name with no `-<what>`'}
    ${'fvj1/core/core-a_b.case.txt'}             | ${'a name with another character'}
    ${'fvj1/core/main.case.txt'}                 | ${'a directory\'s case file directly in an area'}
    ${'fvj1/core/core-1.md'}                     | ${'a file directly in an area'}
    ${'fvj1/core/core-1.CASE.txt'}               | ${'a suffix in another case'}
    ${'core-1.case.txt'}                         | ${'no area directory'}
    ${'core-1/main.case.txt'}                    | ${'a directory in no area directory'}
    ${'core-1.txt'}                              | ${'a file in no directory'}
    ${'fval1/types/types-1.case.txt'}            | ${'a case directly in a grouping directory'}
    ${'fval1/types/types-1/main.case.txt'}       | ${'a case directory directly in a grouping directory'}
    ${'labs/other.json'}                         | ${'a `labs` file other than the copies'}
    ${'fval1/.hidden'}                           | ${'a hidden file'}
  `('throws for $why: $path', ({ path }) => {
    const files = [
      { path: 'fval1/types/array/array-1.case.txt', text: CASE },
      { path: 'fvj1/core/core-2/main.case.txt',     text: CASE },
      { path,                                       text: CASE }
    ];
    expect(() => CaseFile.parseAll(files, values)).toThrow(
      `${path}: Not where a file of a case may be: expected <area>/<area>-<what>.case.txt or <area>/<area>-<what>/main.case.txt for a case file, or <area>/<area>-<what>/<name> for another file of the case, with <area> a lowerCamel directory holding no other area.`);
  });

  test('states the path of a case file which has just `.txt`', () => {
    expect(() => CaseFile.parseAll(
      [{ path: 'fvj1/core/core-1.txt', text: CASE }], values)).toThrow(
      'fvj1/core/core-1.txt: A case file must end with `.case.txt`: fvj1/core/core-1.case.txt');
  });

  test('parses a case with the files of its case directory', () => {
    const files = [
      { path: 'fvj1/core/core-1/main.case.txt', text: '$ true\n-- < x.fval\n' },
      { path: 'fvj1/core/core-1/x.fval',        text: '1\n' }
    ];
    const [parsed] = CaseFile.parseAll(files, values);

    expect(text(parsed.commands[0].stdout)).toBe('1\n');
  });

  test('throws for a case directory with no case file, before parsing any', () => {
    const files = [
      { path: 'fvj1/core/core-1.case.txt', text: 'stray\n' },
      { path: 'fvj1/core/core-2/x.fval',   text: '1\n' }
    ];
    expect(() => CaseFile.parseAll(files, values)).toThrow(
      'fvj1/core/core-2/x.fval: A case directory must have a case file: fvj1/core/core-2/main.case.txt');
  });
});
