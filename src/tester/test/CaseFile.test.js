import { CaseFile } from 'fabrival-tester/conformance/CaseFile.js';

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
    path                                     | expected
    ${'array/array-1.txt'}                   | ${true}
    ${'array/array-round-trips.txt'}         | ${true}
    ${'x/y/array/array-anything.txt'}        | ${true}
    ${'labs/fvj1Fixture/fvj1Fixture-12.txt'} | ${true}
    ${'fvj1/core/other-1.txt'}               | ${false}
    ${'key-pair/key-pair-1.txt'}             | ${false}
    ${'README.md'}                           | ${false}
    ${'array/array-1.md'}                    | ${false}
    ${'array-1.txt'}                         | ${false}
  `('returns $expected for $path', ({ path, expected }) => {
    expect(CaseFile.isCaseFile(path)).toBe(expected);
  });
});

describe('parse()', () => {
  test('parses every form of the format', () => {
    const file = CaseFile.parse('a/a-1.txt', [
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
      'fvi: stdin:1:1: Boom.',
      '--',
      'exit 1',
      '$ cat in.txt',
      '-- < in.txt',
      '$ true',
      '--',
      'exit 0',
      ''
    ].join('\n'), values);

    expect(file.path).toBe('a/a-1.txt');
    expect(file.files.map((f) => f.name))
      .toStrictEqual(['in.txt', 'raw.txt', 'bytes.bin']);
    expect(text(section(file, 'in.txt').bytes)).toBe('[1,\n\n2]\n');
    expect(section(file, 'in.txt').line).toBe(3);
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
    expect(text(c2.stderr)).toBe('fvi: stdin:1:1: Boom.\n');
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
      'a/a-1.txt', 'f.txt:\n]\r\n--\n$ fvi < f.txt\n--', values);

    expect(text(section(file, 'f.txt').bytes)).toBe(']\r\n');
    expect(file.commands.length).toBe(1);
  });

  test.each`
    body                                           | message
    ${'f.txt:\nabc\n'}                             | ${'a/a-1.txt:1: Unterminated file section (no `--` line).'}
    ${'$ fvi\nout\n'}                              | ${'a/a-1.txt:1: Unterminated expected output (no `--` line).'}
    ${'$ fvi\n--\nstderr:\nerr\n'}                 | ${'a/a-1.txt:3: Unterminated expected stderr (no `--` line).'}
    ${'$ fvi\n-- < nope\n'}                        | ${'a/a-1.txt:2: No file section named `nope` before this line.'}
    ${'f.txt:\n-- < g\n$ fvi\n--\n'}                 | ${'a/a-1.txt:2: A file section cannot be terminated with `-- < <name>`.'}
    ${'f.txt:\nx\n--\n$ fvi\nout\n-- < f.txt\n'}   | ${'a/a-1.txt:6: A `-- < <name>` terminator must end an empty block.'}
    ${'$ fvi\n--\nexit\n'}                         | ${'a/a-1.txt:3: Expected `exit <status>`: exit'}
    ${'$ fvi\n--\nexit one\n'}                     | ${'a/a-1.txt:3: Expected `exit <status>`: exit one'}
    ${'stray\n$ fvi\n--\n'}                        | ${'a/a-1.txt:1: Expected a file section, a command, a comment, or a blank line: stray'}
    ${'f.txt:\nx\n--\nf.txt:\ny\n--\n$ fvi\n--\n'} | ${'a/a-1.txt:4: Duplicate file section: f.txt'}
    ${'stderr:\nx\n--\n$ fvi\n--\n'}               | ${'a/a-1.txt:1: A file section may not be named `stderr`.'}
    ${'f.txt:\nx\n--\n'}                           | ${'a/a-1.txt: No commands.'}
    ${'b: values\n1\n--\n$ fvi\n--\n'}             | ${'a/a-1.txt:1: In the values of `b`: Not a blob or a string.'}
  `('throws for a malformed file: $message', ({ body, message }) => {
    const decode = (t) => {
      if (t.trim() === '1') {
        throw new Error('Not a blob or a string.');
      }
      return values(t);
    };
    expect(() => CaseFile.parse('a/a-1.txt', body, decode)).toThrow(message);
  });

  test('gathers continuation lines of a command', () => {
    const file = CaseFile.parse('a/a-1.txt', [
      'v.txt:',
      '1',
      '--',
      '$ fvi --write-format=compact \\',
      '  \'value.type\' \\',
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
      'fvi --write-format=compact \\\n  \'value.type\' \\\n  < v.txt');
    expect(text(first.stdout)).toBe('"int"\n');
    expect(first.span).toStrictEqual({ start: 6, end: 8 });
    expect(second.line).toBe(9);
    expect(second.span).toStrictEqual({ start: 9, end: 10 });
  });

  test('throws for a command continued past the end of the file', () => {
    expect(() => CaseFile.parse('a/a-1.txt', 'v.txt:\n1\n--\n$ fvi \\\n', values))
      .toThrow('a/a-1.txt:4: The command continues past the end of the file.');
  });

  test('ignores non-case files in parseAll()', () => {
    const files = [
      { path: 'README.md', text: 'nope' },
      { path: 'a/a-1.txt', text: '$ true\n--\n' }
    ];
    expect(CaseFile.parseAll(files, values).map((f) => f.path))
      .toStrictEqual(['a/a-1.txt']);
  });
});

describe('isKnownOtherFile()', () => {
  test.each`
    path                         | expected
    ${'README.md'}               | ${true}
    ${'fval1/README.md'}         | ${true}
    ${'labs/fvj1-fixture.json'}  | ${true}
    ${'labs/hash-fixture.json'}  | ${true}
    ${'labs/provenance.json'}    | ${true}
    ${'readme.md'}               | ${false}
    ${'labs/other.json'}         | ${false}
    ${'fvj1-fixture.json'}       | ${false}
    ${'x/labs/provenance.json'}  | ${false}
    ${'array/array-1.txt'}       | ${false}
  `('returns $expected for $path', ({ path, expected }) => {
    expect(CaseFile.isKnownOtherFile(path)).toBe(expected);
  });
});

describe('parseAll()', () => {
  const CASE = '$ true\n--\n';

  test('passes over every kind of known other file', () => {
    const files = [
      { path: 'README.md',                     text: 'x' },
      { path: 'fval1/README.md',               text: 'x' },
      { path: 'fval1/types/array/array-1.txt', text: CASE },
      { path: 'labs/fvj1-fixture.json',        text: '{}' },
      { path: 'labs/hash-fixture.json',        text: '{}' },
      { path: 'labs/provenance.json',          text: '{}' }
    ];
    expect(CaseFile.parseAll(files, values).map((f) => f.path))
      .toStrictEqual(['fval1/types/array/array-1.txt']);
  });

  test.each`
    path                               | why
    ${'fval1/BigArea/BigArea-1.txt'}   | ${'an area that is not lowerCamel'}
    ${'fval1/key-pair/key-pair-1.txt'} | ${'an area that is not an identifier'}
    ${'fvj1/core/other-1.txt'}         | ${'a name that does not repeat the area'}
    ${'fvj1/core/core.txt'}            | ${'a name with no `-<what>`'}
    ${'fvj1/core/core-1.md'}           | ${'a name not ending in `.txt`'}
    ${'core-1.txt'}                    | ${'no area directory'}
    ${'fval1/types/types-1.txt'}       | ${'a file directly in a grouping directory'}
    ${'labs/other.json'}               | ${'a `labs` file other than the copies'}
    ${'fval1/.DS_Store'}               | ${'a hidden file'}
  `('throws for $why: $path', ({ path }) => {
    const files = [
      { path: 'fval1/types/array/array-1.txt', text: CASE },
      { path: 'fvj1/core/core-1.txt',          text: CASE },
      { path,                                  text: CASE }
    ];
    expect(() => CaseFile.parseAll(files, values)).toThrow(
      `${path}: Not a case file path: expected <area>/<area>-<what>.txt, with <area> a lowerCamel directory holding no other area.`);
  });
});
