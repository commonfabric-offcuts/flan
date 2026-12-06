import { FlanRuntimeError, ProblemCatalog, SpanText } from '@this/error';

describe('ProblemCatalog', () => {
  test('renders `IndexOutOfRange` from its facts', () => {
    expect(ProblemCatalog.messageOf('IndexOutOfRange',
      { index: 5n, length: 1 }))
      .toBe('Index 5 out of range (length 1).');
  });

  test('has no other problem yet', () => {
    expect(ProblemCatalog.messageOf('Nope', {})).toBeNull();
    expect(ProblemCatalog.fieldsOf('Nope')).toBeNull();
  });

  test('gives the fields of a problem\'s payload', () => {
    expect(ProblemCatalog.fieldsOf('IndexOutOfRange'))
      .toEqual(['index', 'length']);
  });

  test('maps between names and tags', () => {
    const tag = ProblemCatalog.tagOf('IndexOutOfRange');

    expect(tag).toBe('core.problem.IndexOutOfRange@1');
    expect(ProblemCatalog.nameOfTag(tag)).toBe('IndexOutOfRange');
    expect(ProblemCatalog.nameOfTag('core.problem.Nope@1')).toBeNull();
    expect(ProblemCatalog.nameOfTag('core.problem.IndexOutOfRange@2'))
      .toBeNull();
    expect(ProblemCatalog.nameOfTag('my.IndexOutOfRange@1')).toBeNull();
  });
});

describe('FlanRuntimeError, as problems', () => {
  test('`indexOutOfRange()` is the catalogued problem', () => {
    const error = FlanRuntimeError.indexOutOfRange(5n, 1);

    expect(error.catalogMessage).toBe('Index 5 out of range (length 1).');
    expect(error.problem).toEqual(
      { name: 'IndexOutOfRange', facts: { index: 5n, length: 1 } });
    expect(error.value).toBeNull();
  });

  test('`withSpan()` keeps the problem', () => {
    const error = FlanRuntimeError.withSpan(
      FlanRuntimeError.indexOutOfRange(5n, 1), { start: 2, length: 3 });

    expect(error.span).toEqual({ start: 2, length: 3 });
    expect(error.problem?.name).toBe('IndexOutOfRange');
  });

  test('`withSpan()` leaves an error which carries a value as it is', () => {
    const value = Object.freeze({});
    const error = FlanRuntimeError.carrying('m', null, value);

    expect(FlanRuntimeError.withSpan(error, { start: 1 })).toBe(error);
    expect(error.value).toBe(value);
    expect(error.span).toBeNull();
  });

  test('a carrier has its message and span', () => {
    const error = FlanRuntimeError.carrying('m', { path: 'p', start: 1 },
      Object.freeze({}));

    expect(error.catalogMessage).toBe('m');
    expect(error.message).toBe('p@1: m');
  });
});

describe('SpanText', () => {
  test.each`
    text            | path    | span                                  | expected
    ${null}         | ${'p'}  | ${{ start: 3, length: 4 }}            | ${'p@3+4'}
    ${null}         | ${null} | ${{ start: 3 }}                       | ${'@3'}
    ${null}         | ${'p'}  | ${{}}                                 | ${'p'}
    ${null}         | ${null} | ${{}}                                 | ${null}
    ${'ab\ncdef'}   | ${'p'}  | ${{ start: 3, length: 3 }}            | ${'p:2:1-3'}
    ${'ab\ncdef'}   | ${null} | ${{ start: 1, length: 4 }}            | ${'1:2-2:2'}
    ${'ab\ncdef'}   | ${'p'}  | ${{ path: 'q', start: 1 }}            | ${null}
    ${'ab\r\ncd'}   | ${'p'}  | ${{ start: 4, length: 1 }}            | ${'p:2:1'}
  `('locates $span in $text at $path as $expected',
    ({ text, path, span, expected }) => {
      expect(SpanText.locationOf(text, path, span)).toBe(expected);
    });
});
