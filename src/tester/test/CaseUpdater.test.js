import { CaseFile } from 'flan-tester/conformance/CaseFile.js';
import { CaseUpdater } from 'flan-tester/conformance/CaseUpdater.js';
import { QuotedOutput } from 'flan-tester/conformance/QuotedOutput.js';

const encoder = new TextEncoder();
const bytes   = (text) => encoder.encode(text);
const values  = (t) => bytes(t.trim());

/**
 * A stand-in for `QuotedOutput.forLibrary()`'s `contentOf`, enough for a
 * single-line string whose escapes are ones JSON has too.
 *
 * @param {Uint8Array} b The bytes.
 * @returns {string} The content.
 */
function contentOf(b) {
  const text = new TextDecoder().decode(b).replace(/\n$/, '');

  if (!/^"(?:[^"\\\n]|\\.)*"$/.test(text)) {
    throw new Error('Not a single value');
  }

  return JSON.parse(text);
}

const quoted = { contentOf };

/** The case file every test starts from. */
const SOURCE = [
  '# A comment up top.',
  '',
  'in.txt:',
  '[1, 2]',
  '--',
  '',
  'raw.txt:',
  'no newline',
  '-- no-newline',
  '',
  '$ fvi < in.txt',
  '[',
  '  1,',
  '  2',
  ']',
  '--',
  '',
  '# A comment between commands.',
  '$ fvi --write-format=compact < in.txt',
  '[1,2]',
  '--',
  '',
  '$ fvi it < raw.txt',
  '-- < raw.txt',
  '',
  '$ fvi < bad.txt',
  '--',
  'stderr:',
  'fvi: bad.txt: No such file.',
  '--',
  'exit 1',
  '',
  '$ fvi it < in.txt | quote',
  '"""',
  '[1, 2]',
  '"""',
  '--',
  ''
].join('\n');

/**
 * Makes an observation.
 *
 * @param {string} stdout The stdout text.
 * @param {string} [stderr] The stderr text.
 * @param {?number} [status] The exit status; `null` for none.
 * @returns {{ status: ?number, stdout: Uint8Array, stderr: Uint8Array }} The
 *   observation.
 */
function ok(stdout, stderr = '', status = 0) {
  return { status, stdout: bytes(stdout), stderr: bytes(stderr) };
}

/** The observations which match the file as it stands. */
const MATCHING = [
  ok('[\n  1,\n  2\n]\n'),
  ok('[1,2]\n'),
  ok('no newline'),
  ok('', 'fvi: bad.txt: No such file.\n', 1),
  ok('"[1, 2]\\n"\n')
];

const parse = () => CaseFile.parse('a/a-1.case.txt', SOURCE, values);

describe('update()', () => {
  test('splices after the continuation lines of a continued command', () => {
    const source = [
      'in.txt:',
      '[1, 2]',
      '--',
      '',
      '$ fvi --write-format=compact \\',
      '  \'it.class; it.size\' \\',
      '  < in.txt',
      '"array"',
      '2',
      '--',
      ''
    ].join('\n');
    const file   = CaseFile.parse('a/a-1.case.txt', source, values);
    const same   = CaseUpdater.update(file, [ok('"array"\n2\n')], quoted);
    const result = CaseUpdater.update(file, [ok('"array"\n3\n')], quoted);

    expect(same.text).toBe(source);
    expect(same.changed).toBe(0);
    expect(result.changed).toBe(1);
    expect(result.text).toBe(source.replace('\n2\n--', '\n3\n--'));
  });

  test('changes nothing when every observation matches', () => {
    const result = CaseUpdater.update(parse(), MATCHING, quoted);

    expect(result.text).toBe(SOURCE);
    expect(result.changed).toBe(0);
    expect(result.kept).toStrictEqual([]);
  });

  test('replaces only the expectations that differ, and nothing else', () => {
    const observed = [...MATCHING];
    observed[1] = ok('[1,2,3]\n');
    observed[3] = ok('partial\n', 'fvi: bad.txt: Nope.\n', 2);

    const result = CaseUpdater.update(parse(), observed, quoted);

    expect(result.changed).toBe(2);
    expect(result.text).toBe(SOURCE
      .replace('[1,2]\n--', '[1,2,3]\n--')
      .replace('--\nstderr:\nfvi: bad.txt: No such file.\n--\nexit 1',
        'partial\n--\nstderr:\nfvi: bad.txt: Nope.\n--\nexit 2'));
  });

  test('drops stderr and exit when they go away, adds them when they appear', () => {
    const observed = [...MATCHING];
    observed[3] = ok('fine\n');
    observed[0] = ok('[\n  1,\n  2\n]\n', 'warning\n', 3);

    const result = CaseUpdater.update(parse(), observed, quoted);

    expect(result.changed).toBe(2);
    expect(result.text).toBe(SOURCE
      .replace('--\nstderr:\nfvi: bad.txt: No such file.\n--\nexit 1',
        'fine\n--')
      .replace(']\n--\n\n# A comment',
        ']\n--\nstderr:\nwarning\n--\nexit 3\n\n# A comment'));
  });

  test('writes `no-newline` and the empty block as observed', () => {
    const observed = [...MATCHING];
    observed[1] = ok('[1,2]');
    observed[0] = ok('');

    const result = CaseUpdater.update(parse(), observed, quoted);

    expect(result.text).toBe(SOURCE
      .replace('[1,2]\n--', '[1,2]\n-- no-newline')
      .replace('$ fvi < in.txt\n[\n  1,\n  2\n]\n--', '$ fvi < in.txt\n--'));
  });

  test('keeps a reference that no longer matches, and reports it', () => {
    const observed = [...MATCHING];
    observed[2] = ok('something else\n');

    const result = CaseUpdater.update(parse(), observed, quoted);

    expect(result.text).toBe(SOURCE);
    expect(result.changed).toBe(0);
    expect(result.kept.length).toBe(1);
    expect(result.kept[0].command.line).toBe(23);
    expect(result.kept[0].note).toBe('kept: stdout differs from `raw.txt`');
  });

  test('keeps a reference to a file in the case directory, matching or not', () => {
    const source = '$ fvi < x.fval\n-- < x.fval\n';
    const file   = CaseFile.parse('a/a-1/main.case.txt', source, values,
      [{ path: 'a/a-1/x.fval', text: '[1]\n' }]);
    const same   = CaseUpdater.update(file, [ok('[1]\n')], quoted);
    const result = CaseUpdater.update(file, [ok('[2]\n')], quoted);

    expect(same).toStrictEqual({ text: source, changed: 0, kept: [] });
    expect(result.text).toBe(source);
    expect(result.changed).toBe(0);
    expect(result.kept.map((k) => k.note))
      .toStrictEqual(['kept: stdout differs from `x.fval`']);
  });

  test('keeps a reference under `stderr:`, matching or not', () => {
    const source = 'e.txt:\noops\n--\n$ x\n--\nstderr:\n-- < e.txt\nexit 1\n';
    const file   = CaseFile.parse('a/a-1.case.txt', source, values);
    const same   =
      CaseUpdater.update(file, [ok('', 'oops\n', 1)], quoted);
    const stdout =
      CaseUpdater.update(file, [ok('new\n', 'oops\n', 1)], quoted);

    expect(same).toStrictEqual({ text: source, changed: 0, kept: [] });
    expect(stdout.text).toBe(source.replace('$ x\n', '$ x\nnew\n'));

    for (const stderr of ['other\n', '']) {
      const result = CaseUpdater.update(file, [ok('', stderr, 1)], quoted);

      expect(result.text).toBe(source);
      expect(result.changed).toBe(0);
      expect(result.kept.map((k) => k.note))
        .toStrictEqual(['kept: stderr differs from `e.txt`']);
    }
  });

  test('keeps what cannot be written, and reports it', () => {
    const observed = [...MATCHING];
    observed[1] = { status: 0, stdout: new Uint8Array([0xff]), stderr: bytes('') };
    observed[0] = ok('--\n');
    observed[4] = { status: null, stdout: bytes(''), stderr: bytes('') };

    const result = CaseUpdater.update(parse(), observed, quoted);

    expect(result.text).toBe(SOURCE);
    expect(result.kept.map((k) => k.note)).toStrictEqual([
      'kept: stdout cannot be written: a line reads as a terminator: --',
      'kept: stdout cannot be written: not UTF-8 text',
      'kept: the command did not exit normally'
    ]);
  });

  test('writes a `| quote` output as `QuotedOutput.expectationLines()` does', () => {
    const observed = [...MATCHING];
    const long     = 'word '.repeat(30);
    observed[4] = ok(`${JSON.stringify(`${long}\nend`)}\n`);

    const result = CaseUpdater.update(parse(), observed, quoted);
    const lines  = result.text.split('\n');
    const at     = lines.indexOf('$ fvi it < in.txt | quote') + 1;
    const block  = [];

    for (let i = at; lines[i] !== '--'; i++) {
      block.push(lines[i]);
    }

    expect(block).toStrictEqual(
      QuotedOutput.expectationLines(`${long}\nend`));
    expect(block.length).toBeGreaterThan(4);

    observed[4] = ok('"[1]"\n');
    expect(CaseUpdater.update(parse(), observed, quoted).text)
      .toBe(SOURCE.replace('"""\n[1, 2]\n"""', '"[1]"'));
  });

  test('keeps a `| quote` expectation whose output is not one string value', () => {
    const observed = [...MATCHING];
    observed[4] = ok('oops\n');

    const result = CaseUpdater.update(parse(), observed, quoted);

    expect(result.text).toBe(SOURCE);
    expect(result.kept.map((k) => k.note)).toStrictEqual([
      'kept: stdout cannot be written: not one string value: Not a single value'
    ]);
  });

  test('leaves a command which was not run as it is, and does not report it', () => {
    /** @type {Array<?ReturnType<typeof ok>>} */
    const observed = MATCHING.map(() => null);

    expect(CaseUpdater.update(parse(), observed, quoted))
      .toStrictEqual({ text: SOURCE, changed: 0, kept: [] });

    observed[1] = ok('[1, 2, 3]\n');

    expect(CaseUpdater.update(parse(), observed, quoted)).toStrictEqual({
      text:    SOURCE.replace('[1,2]\n--', '[1, 2, 3]\n--'),
      changed: 1,
      kept:    []
    });
  });

  test('requires one observation per command', () => {
    expect(() => CaseUpdater.update(parse(), MATCHING.slice(1), quoted))
      .toThrow('One observation per command');
  });
});
