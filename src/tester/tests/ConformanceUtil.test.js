import { ConformanceUtil } from 'fabrival-tester/conformance/ConformanceUtil.js';


describe('isCaseFile()', () => {
  test.each`
    path                                  | expected
    ${'array/array-round-trips.txt'}      | ${true}
    ${'array/array-rejects.txt'}          | ${true}
    ${'array/array-1.txt'}                | ${true}
    ${'array/array-12.txt'}               | ${true}
    ${'x/y/array/array-1.txt'}            | ${true}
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
        { line: 3, text: '1 2' },
        { line: 5, text: ']\r' }
      ]
    });
  });

  test('parses an access file', () => {
    const text = '{ a: 10,\n  b: true }\n\nvalue["a"] == 10\nerror value["c"]\nvalue.size == 2\n';
    const got  = ConformanceUtil.parseFile('record/record-1.txt', text);

    expect(got).toStrictEqual({
      path:     'record/record-1.txt',
      area:     'record',
      kind:     'access',
      value:    { line: 1, text: '{ a: 10,\n  b: true }' },
      accesses: [
        { line: 4, expr: 'value["a"]', expected: '10' },
        { line: 5, expr: 'value["c"]', expected: null },
        { line: 6, expr: 'value.size', expected: '2' }
      ]
    });
  });

  test('splits an access line at the first ` == `', () => {
    const got = ConformanceUtil.parseFile('string/string-1.txt', '"a == b"\n\nvalue == "a == b"\n');

    expect(got.accesses).toStrictEqual([{ line: 3, expr: 'value', expected: '"a == b"' }]);
  });

  test.each`
    label                         | path                            | text
    ${'a non-case path'}          | ${'README.md'}                  | ${'x'}
    ${'an empty file'}            | ${'null/null-round-trips.txt'}  | ${'\n\n'}
    ${'an access file with no accesses'}  | ${'null/null-1.txt'}    | ${'null\n'}
    ${'an access file with a stray blank'} | ${'null/null-1.txt'}   | ${'null\n\nvalue == null\n\nvalue.type == "null"\n'}
    ${'a malformed access line'}  | ${'null/null-1.txt'}            | ${'null\n\nvalue.type: "null"\n'}
    ${'an access not on `value`'} | ${'null/null-1.txt'}            | ${'null\n\nx == 1\n'}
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
