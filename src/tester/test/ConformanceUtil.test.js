import { ConformanceUtil } from 'fabrival-tester/conformance/ConformanceUtil.js';

describe('isCaseFile()', () => {
  test.each`
    path                                  | expected
    ${'array/array-round-trips.txt'}      | ${true}
    ${'array/array-rejects.txt'}          | ${true}
    ${'array/array-1.txt'}                | ${true}
    ${'array/array-12.txt'}               | ${true}
    ${'array/array-conversions.txt'}      | ${true}
    ${'array/array-conversion.txt'}       | ${false}
    ${'x/y/array/array-1.txt'}            | ${true}
    ${'valueLiteral/array/array-1.txt'}   | ${true}
    ${'fvj1/core/core-1.txt'}             | ${true}
    ${'fvj1/labsFixture/labsFixture-rejects.txt'} | ${true}
    ${'keyPair/keyPair-1.txt'}            | ${true}
    ${'fvj1/core/other-1.txt'}            | ${false}
    ${'key-pair/key-pair-1.txt'}          | ${false}
    ${'KeyPair/KeyPair-1.txt'}            | ${false}
    ${'README.md'}                        | ${false}
    ${'array/README.md'}                  | ${false}
    ${'array/float-1.txt'}                | ${false}
    ${'array/array-1.md'}                 | ${false}
    ${'array-1.txt'}                      | ${false}
  `('returns $expected for $path', ({ path, expected }) => {
    expect(ConformanceUtil.isCaseFile(path)).toBe(expected);
  });
});

describe('parseFile()', () => {
  test('parses a round-trip file', () => {
    const text = '1\n\n[\n  1,\n  2\n]\n\n\n"x"\n';
    const got  = ConformanceUtil.parseFile('integer/integer-round-trips.txt', text);

    expect(got).toStrictEqual({
      path:  'integer/integer-round-trips.txt',
      area:  'integer',
      kind:  'round-trip',
      cases: [
        { line: 1, text: '1' },
        { line: 3, text: '[\n  1,\n  2\n]' },
        { line: 9, text: '"x"' }
      ]
    });
  });

  test('parses a reject file, tolerating leading blank lines and keeping `\\r`', () => {
    const text = '\n\n1 2\n\n]\r\n';
    const got  = ConformanceUtil.parseFile('syntax/syntax-rejects.txt', text);

    expect(got).toStrictEqual({
      path:  'syntax/syntax-rejects.txt',
      area:  'syntax',
      kind:  'reject',
      cases: [
        { line: 3, text: '1 2',  expectedError: null, readFormat: 'value-literal' },
        { line: 5, text: ']\r', expectedError: null, readFormat: 'value-literal' }
      ]
    });
  });

  test('parses a reject case with an expected error', () => {
    const text = '[1\n--> error: 1:3: Expected `,` or `]`.\n\n[1,\n  2\n--> error: 2:4: Expected `,` or `]`.\n\n]\n';
    const got  = ConformanceUtil.parseFile('array/array-rejects.txt', text);

    expect(got.cases).toStrictEqual([
      { line: 1, text: '[1',        expectedError: '1:3: Expected `,` or `]`.', readFormat: 'value-literal' },
      { line: 4, text: '[1,\n  2', expectedError: '2:4: Expected `,` or `]`.', readFormat: 'value-literal' },
      { line: 8, text: ']',         expectedError: null,                       readFormat: 'value-literal' }
    ]);
  });

  test('parses an access line whose result is stated as FVJ1 text', () => {
    const text = '<-- fvj1\nfvj1:[1]\n\nvalue[0] == fvj1:1\nvalue.length == 1\n';
    const got  = ConformanceUtil.parseFile('fvj1/core/core-1.txt', text);

    expect(got.readFormat).toBe('fvj1');
    expect(got.accesses).toStrictEqual([
      { line: 4, expr: 'value[0]', expected: null, expectedFvj1: 'fvj1:1', expectedError: null },
      { line: 5, expr: 'value.length', expected: '1', expectedFvj1: null, expectedError: null }
    ]);
  });

  test('parses the read format line of an access file', () => {
    const text = '<-- fvj1\nfvj1:1\n\nvalue.hash == (# fid1: AA #)\n';
    const got  = ConformanceUtil.parseFile('fvj1/core/core-1.txt', text);

    expect(got.readFormat).toBe('fvj1');
    expect(got.value).toStrictEqual({ line: 2, text: 'fvj1:1' });
    expect(got.accesses[0].line).toBe(4);
  });

  test.each`
    path                       | text                                              | problem
    ${'a/a-1.txt'}             | ${'<-- fvj1\n<-- fvj1\nfvj1:1\n\nvalue == 1\n'}      | ${'Duplicate read format'}
    ${'a/a-1.txt'}             | ${'<-- florp\n1\n\nvalue == 1\n'}                  | ${'Unknown read format: florp'}
    ${'a/a-rejects.txt'}       | ${'<-- florp\n[1\n'}                                | ${'Unknown read format: florp'}
    ${'a/a-conversions.txt'}   | ${'<-- florp\n1\n--> compact\n1\n'}                | ${'Unknown read format: florp'}
  `('rejects the header lines of $text', ({ path, text, problem }) => {
    expect(() => ConformanceUtil.parseFile(path, text)).toThrow(problem);
  });

  test('parses an access file', () => {
    const text = '{ a: 10,\n  b: true }\n\nvalue["a"] == 10\nerror value["c"]\nvalue.size == 2\n';
    const got  = ConformanceUtil.parseFile('record/record-1.txt', text);

    expect(got).toStrictEqual({
      path:        'record/record-1.txt',
      readFormat:  'value-literal',
      area:        'record',
      kind:        'access',
      value:       { line: 1, text: '{ a: 10,\n  b: true }' },
      accesses: [
        { line: 4, expr: 'value["a"]', expected: '10', expectedFvj1: null, expectedError: null },
        { line: 5, expr: 'value["c"]', expected: null, expectedFvj1: null, expectedError: null },
        { line: 6, expr: 'value.size', expected: '2',  expectedFvj1: null, expectedError: null }
      ]
    });
  });

  test('parses an `error` access line with an expected message', () => {
    const text = '[1]\n\nerror value[5] --> In step `[5]`: Index 5 out of range (length 1).\nerror value.tag\n';
    const got  = ConformanceUtil.parseFile('array/array-1.txt', text);

    expect(got.accesses).toStrictEqual([
      { line: 3, expr: 'value[5]',  expected: null, expectedFvj1: null, expectedError: 'In step `[5]`: Index 5 out of range (length 1).' },
      { line: 4, expr: 'value.tag', expected: null, expectedFvj1: null, expectedError: null }
    ]);
  });

  test('parses a conversions file with options on the format line', () => {
    const text = '[1, "x"]\n--> compact --tty-color=on:ansi16 --tty-color-palette={string: {color: "red"}, key: {}}\n[\\e[35m1\\e[0m,\\e[31m"x"\\e[0m]\\\\\n';
    const got  = ConformanceUtil.parseFile('color/color-conversions.txt', text);

    expect(got.cases).toStrictEqual([{
      line:       1,
      format:     'compact',
      options:    ['--tty-color=on:ansi16', '--tty-color-palette={string: {color: "red"}, key: {}}'],
      source:     '[1, "x"]',
      readFormat: 'value-literal',
      expected:   '[\x1b[35m1\x1b[0m,\x1b[31m"x"\x1b[0m]\\'
    }]);
  });

  test('rejects an unknown escape in the expected text of a case with options', () => {
    const text = '1\n--> compact --tty-color=on:ansi16\n\\x1b\n';

    expect(() => ConformanceUtil.parseFile('color/color-conversions.txt', text))
      .toThrow('Unknown escape in expected text: `\\x`');
  });

  test('parses a conversions file', () => {
    const text = '[ 1 ]\n--> simple-indented\n[\n  1\n]\n\n{ b: 1,\n  a: 2 }\n--> compact\n{a:2,b:1}\n';
    const got  = ConformanceUtil.parseFile('array/array-conversions.txt', text);

    expect(got).toStrictEqual({
      path:  'array/array-conversions.txt',
      area:  'array',
      kind:  'conversion',
      cases: [
        { line: 1, format: 'simple-indented', options: [], source: '[ 1 ]',             expected: '[\n  1\n]', readFormat: 'value-literal' },
        { line: 7, format: 'compact',         options: [], source: '{ b: 1,\n  a: 2 }', expected: '{a:2,b:1}', readFormat: 'value-literal' }
      ]
    });
  });

  test('splits an access line at the first ` == `', () => {
    const got = ConformanceUtil.parseFile('string/string-1.txt', '"a == b"\n\nvalue == "a == b"\n');

    expect(got.accesses).toStrictEqual([
      { line: 3, expr: 'value', expected: '"a == b"', expectedFvj1: null, expectedError: null }
    ]);
  });

  test.each`
    label                         | path                            | text
    ${'a non-case path'}          | ${'README.md'}                  | ${'x'}
    ${'an empty file'}            | ${'null/null-round-trips.txt'}  | ${'\n\n'}
    ${'an access file with no accesses'}  | ${'null/null-1.txt'}    | ${'null\n'}
    ${'an access file with a stray blank'} | ${'null/null-1.txt'}   | ${'null\n\nvalue == null\n\nvalue.type == "null"\n'}
    ${'a malformed access line'}  | ${'null/null-1.txt'}            | ${'null\n\nvalue.type: "null"\n'}
    ${'an access not on `value`'} | ${'null/null-1.txt'}            | ${'null\n\nx == 1\n'}
    ${'a conversion case with no format line'}   | ${'null/null-conversions.txt'} | ${'null\nnull\n'}
    ${'a conversion case with a bare `-->`'}     | ${'null/null-conversions.txt'} | ${'null\n-->\nnull\n'}
    ${'a conversion case with two format lines'} | ${'null/null-conversions.txt'} | ${'null\n--> compact\nnull\n--> compact\nnull\n'}
    ${'a conversion case with no value'}         | ${'null/null-conversions.txt'} | ${'--> compact\nnull\n'}
    ${'a conversion case with no expected text'} | ${'null/null-conversions.txt'} | ${'null\n--> compact\n'}
    ${'a reject case that is only an expected error'} | ${'null/null-rejects.txt'} | ${'--> error: 1:1: Expected a value.\n'}
  `('rejects $label', ({ path, text }) => {
    expect(() => ConformanceUtil.parseFile(path, text)).toThrow();
  });
});

describe('parseAll()', () => {
  test('parses case files and skips others', () => {
    const files = [
      { path: 'README.md',                    text: 'Hello.' },
      { path: 'null/null-1.txt',              text: 'null\n\nvalue == null\n' },
      { path: 'null/null-round-trips.txt',    text: 'null\n' }
    ];
    const got = ConformanceUtil.parseAll(files);

    expect(got.map((f) => f.kind)).toStrictEqual(['access', 'round-trip']);
  });
});
