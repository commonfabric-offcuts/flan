import { CliBenchCase } from 'fabrival-tester/bench/CliBenchCase.js';

/**
 * Gets a case of the matrix by name.
 *
 * @param {string} name The name.
 * @returns {CliBenchCase} The case.
 */
function caseNamed(name) {
  const result = CliBenchCase.matrix(['node', 'sea'])
    .find((c) => c.name === name);

  if (result === undefined) {
    throw new Error(`No case: ${name}`);
  }

  return result;
}

/** The paths the command lines in these tests name. */
const PATHS = Object.freeze({
  fvi:    ['/usr/bin/node', '/out/bin/fvi.js'],
  input:  '/out/in.txt',
  output: '/out/output.txt',
  time:   []
});

describe('matrix()', () => {
  test('makes each executable\'s cases, the startup run first', () => {
    const names = CliBenchCase.matrix(['node', 'sea']).map((c) => c.name);

    expect(names.slice(0, 15)).toStrictEqual([
      'node/startup',
      'node/stream/file-null/indented',
      'node/stream/file-file/indented',
      'node/stream/pipe-pipe/indented',
      'node/stream/readfrom-null/indented',
      'node/stream/file-file/compact',
      'node/stream-fvj1/file-null/indented',
      'node/records/file-null/indented',
      'node/records/file-file/compact',
      'node/stream/file-file/indented-incremental',
      'node/stream/file-file/compact-incremental',
      'node/records/file-file/indented',
      'node/records/file-file/indented-incremental',
      'node/records/file-file/compact-incremental',
      'sea/startup'
    ]);
    expect(names.length).toBe(28);
    expect(new Set(names).size).toBe(28);
  });

  test('gives each case its parts and arguments', () => {
    const fvj1 = caseNamed('sea/stream-fvj1/file-null/indented');

    expect([fvj1.executable, fvj1.input, fvj1.from, fvj1.to])
      .toStrictEqual(['sea', 'stream-fvj1', 'file', 'null']);
    expect(fvj1.args).toStrictEqual(['--read-format=fvj1']);
    expect(caseNamed('node/records/file-file/compact').args)
      .toStrictEqual(['--write-format=compact']);
    expect(caseNamed('node/records/file-file/compact-incremental').args)
      .toStrictEqual(['--write-format=compact', '--incremental-writes=on']);
    expect(caseNamed('node/stream/file-file/indented-incremental').args)
      .toStrictEqual(['--incremental-writes=on']);

    const startup = caseNamed('node/startup');

    expect([startup.input, startup.from]).toStrictEqual([null, null]);
    expect(startup.args).toStrictEqual(['--no-read', '1']);
  });
});

describe('commandText()', () => {
  test.each`
    name                                    | expected
    ${'node/stream/file-null/indented'}     | ${'/usr/bin/node /out/bin/fvi.js < /out/in.txt > /dev/null'}
    ${'node/stream/file-file/compact'}      | ${'/usr/bin/node /out/bin/fvi.js --write-format=compact < /out/in.txt > /out/output.txt'}
    ${'node/stream/pipe-pipe/indented'}     | ${'cat /out/in.txt | /usr/bin/node /out/bin/fvi.js | cat > /dev/null'}
    ${'node/stream/readfrom-null/indented'} | ${'/usr/bin/node /out/bin/fvi.js --read-from=/out/in.txt > /dev/null'}
    ${'node/startup'}                       | ${'/usr/bin/node /out/bin/fvi.js --no-read 1 > /dev/null'}
  `('makes the command line of $name', ({ name, expected }) => {
    expect(caseNamed(name).commandText(PATHS)).toBe(expected);
  });

  test('runs `fvi` alone under the timing command', () => {
    const text = caseNamed('node/stream/pipe-pipe/indented').commandText({
      ...PATHS, time: ['/usr/bin/time', '-l', '-o', '/out/time.txt']
    });

    expect(text).toBe('cat /out/in.txt | /usr/bin/time -l -o /out/time.txt '
      + '/usr/bin/node /out/bin/fvi.js | cat > /dev/null');
  });

  test('quotes the words that need it', () => {
    const text = caseNamed('node/stream/readfrom-null/indented').commandText({
      ...PATHS, fvi: ['/my dir/fvi'], input: '/it\'s/in.txt'
    });

    expect(text).toBe('\'/my dir/fvi\' \'--read-from=/it\'\\\'\'s/in.txt\' '
      + '> /dev/null');
  });

  test('needs an input file for a case that reads one', () => {
    expect(() => caseNamed('node/stream/file-null/indented')
      .commandText({ ...PATHS, input: null })).toThrow();
  });
});

describe('selected()', () => {
  const cases = CliBenchCase.matrix(['node', 'sea']);

  test('selects every case for the empty string', () => {
    expect(CliBenchCase.selected(cases, '')).toStrictEqual(cases);
  });

  test('selects by any part of the name, in order', () => {
    expect(CliBenchCase.selected(cases, 'sea/records/').map((c) => c.name))
      .toStrictEqual(
        ['sea/records/file-null/indented', 'sea/records/file-file/compact',
          'sea/records/file-file/indented',
          'sea/records/file-file/indented-incremental',
          'sea/records/file-file/compact-incremental']);
    expect(CliBenchCase.selected(cases, 'file-file/compact').length).toBe(8);
    expect(CliBenchCase.selected(cases, 'nothing')).toStrictEqual([]);
  });
});

describe('inputsOf()', () => {
  const cases = CliBenchCase.matrix(['node']);

  test('gives the inputs read, in order, once each', () => {
    expect(CliBenchCase.inputsOf(cases))
      .toStrictEqual(['stream', 'stream-fvj1', 'records']);
    expect(CliBenchCase.inputsOf(CliBenchCase.selected(cases, '/records/')))
      .toStrictEqual(['records']);
  });

  test('gives none for cases that read nothing', () => {
    expect(CliBenchCase.inputsOf(CliBenchCase.selected(cases, 'startup')))
      .toStrictEqual([]);
  });
});

describe('constructor', () => {
  const parts = Object.freeze({
    name: 'x', executable: 'x', input: 'stream', from: 'file', to: 'null',
    args: []
  });

  test.each`
    change                       | why
    ${{ input: null }}           | ${'an input without a way in'}
    ${{ from: null }}            | ${'a way in without an input'}
    ${{ from: 'socket' }}        | ${'an unknown way in'}
    ${{ to: 'tty' }}             | ${'an unknown way out'}
  `('throws for $why', ({ change }) => {
    expect(() => new CliBenchCase({ ...parts, ...change })).toThrow();
  });
});
