import { FlanRuntimeError, ProblemCatalog, SpanText } from '@this/error';

describe('ProblemCatalog', () => {
  test('renders `IndexOutOfRange` from its facts', () => {
    expect(ProblemCatalog.messageOf('IndexOutOfRange',
      { index: 5n, length: 1 }))
      .toBe('Index 5 out of range (length 1).');
  });

  test('has no problem of an unknown name', () => {
    expect(ProblemCatalog.messageOf('Nope', {})).toBeNull();
    expect(ProblemCatalog.fieldsOf('Nope')).toBeNull();
  });

  test('normalizes an `int` fact, whether a `number` or a `bigint`', () => {
    expect(ProblemCatalog.messageOf('ArgCount', {
      callee: 'method', name: 'm', least: 1, most: 1n, actual: 2
    })).toBe('Method `.m()` takes 1 argument; got 2.');
  });

  test('writes a method\'s or a getter\'s bare name as Flan does', () => {
    expect(ProblemCatalog.messageOf('ArgCount', {
      callee: 'method', name: 'get length', least: 0, most: 0, actual: 1
    })).toBe('Method `."get length"()` takes 0 arguments; got 1.');
    expect(ProblemCatalog.messageOf('TypeLacksGetter',
      { name: 'a b', type: 'int' }))
      .toBe('Cannot get `."a b"` of a value of type `int`.');
    expect(ProblemCatalog.messageOf('TypeLacksMethod',
      { name: 'a\tb', type: 'int' }))
      .toBe('Cannot call `."a\\tb"()` on a value of type `int`.');
    expect(ProblemCatalog.messageOf('ObjectLacksMethod',
      { form: 'method', object: 'stdout', name: 'op +' }))
      .toBe('Cannot call `."op +"()` on `stdout`: it has no such method.');
    expect(ProblemCatalog.messageOf('ObjectLacksMethod',
      { form: 'slice', object: 'stdout', name: 'op [..]' }))
      .toBe('Cannot slice `stdout`: it has no method `op [..]`.');
    expect(ProblemCatalog.messageOf('ArgWrongType', {
      callee: 'method', name: 'op +', index: 1, expected: ['int'],
      got: 'string'
    })).toBe('Argument 1 of `."op +"()` must be a value of type `int`; got'
      + ' `string`.');
    expect(ProblemCatalog.messageOf('KeywordUnknown',
      { callee: 'function', name: 'a b', key: 'k' }))
      .toBe('Function `a b` takes no keyword argument `k`.');
  });

  test('marks the fields which may be absent', () => {
    const optional = ProblemCatalog.fieldsOf('ArgCount')
      ?.filter((f) => f.optional).map((f) => f.name);

    expect(optional).toEqual(['name', 'most']);
  });

  test('gives the fields of a problem\'s payload', () => {
    expect(ProblemCatalog.fieldsOf('IndexOutOfRange')).toEqual([
      { name: 'index', kind: 'int', optional: false },
      { name: 'length', kind: 'int', optional: false }
    ]);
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

// The factories of the errors of values and calls, each called once, with
// the problem each makes.
/** @type {Array<[() => FlanRuntimeError, string]>} */
const VALUES_AND_CALLS = [
  [() => FlanRuntimeError.indexIsHole(2n), 'IndexIsHole'],
  [() => FlanRuntimeError.indexNotInt('string'), 'IndexNotInt'],
  [() => FlanRuntimeError.notIndexable('int'), 'NotIndexable'],
  [() => FlanRuntimeError.noSuchKey('k'), 'NoSuchKey'],
  [() => FlanRuntimeError.recordKeyWrongType('int'), 'RecordKeyWrongType'],
  [() => FlanRuntimeError.notSliceable('int'), 'NotSliceable'],
  [() => FlanRuntimeError.sliceNotInt('op [..]', 2, 'symbol'),
    'SliceBoundNotInt'],
  [() => FlanRuntimeError.sliceStartNegative('op [..]', -1n),
    'SliceStartNegative'],
  [() => FlanRuntimeError.sliceEndBeforeStart('op [..]', 2n, 1n),
    'SliceEndBeforeStart'],
  [() => FlanRuntimeError.argsHaveHole(3), 'ArgsHaveHole'],
  [() => FlanRuntimeError.partWrongType('arguments', 'array', 'int'),
    'PartWrongType'],
  [() => FlanRuntimeError.functionArgCount(null, 1, 2), 'ArgCount'],
  [() => FlanRuntimeError.functionArgCount('f', 2, 1), 'ArgCount'],
  [() => FlanRuntimeError.functionArgCountAtLeast('f', 1, 0), 'ArgCount'],
  [() => FlanRuntimeError.functionArgCountRange('f', 1, 2, 3), 'ArgCount'],
  [() => FlanRuntimeError.functionArgCountRange('f', 1, 4, 5), 'ArgCount'],
  [() => FlanRuntimeError.methodArgCount('m', 1, 0), 'ArgCount'],
  [() => FlanRuntimeError.methodArgCountRange('m', 0, 1, 2), 'ArgCount'],
  [() => FlanRuntimeError.functionNoKeyword(null, 'k'), 'KeywordUnknown'],
  [() => FlanRuntimeError.methodNoKeyword('m', 'k'), 'KeywordUnknown'],
  [() => FlanRuntimeError.functionMissingKeyword('f', 'k'),
    'KeywordMissing'],
  [() => FlanRuntimeError.methodArgsUnpaired('with', 3, true),
    'ArgsUnpaired'],
  [() => FlanRuntimeError.methodArgsUnpaired('record', 1), 'ArgsUnpaired'],
  [() => FlanRuntimeError.methodArgType('m', 1, ['symbol', 'string'], 'int'),
    'ArgWrongType'],
  [() => FlanRuntimeError.methodArgClass('m', 1, 'Function', 'int', null),
    'ArgWrongClass'],
  [() => FlanRuntimeError.methodArgClass('m', 1, 'A', 'object', 'B'),
    'ArgWrongClass'],
  [() => FlanRuntimeError.methodArgNegative('m', 1, -1n), 'ArgNegative'],
  [() => FlanRuntimeError.methodArgRange('m', 1, 0n, 255n, 256n),
    'ArgOutOfRange'],
  [() => FlanRuntimeError.methodArgHole('m', 1, 2), 'ArgHasHole'],
  [() => FlanRuntimeError.methodArgValue('m', 1, 'a thing', 'a no-thing'),
    'ArgWrongValue'],
  [() => FlanRuntimeError.methodArgProblem('m', 2, 'a color', 'Nope.'),
    'ArgNotWellFormed'],
  [() => FlanRuntimeError.methodFunctionResult('map', 'an `int`', '`void`'),
    'GivenFunctionResult'],
  [() => FlanRuntimeError.voidFor('a method argument'), 'VoidUsed'],
  [() => FlanRuntimeError.notCallable('int'), 'NotCallable'],
  [() => FlanRuntimeError.objectLacksMethod('getter', 'stdout', 'x'),
    'ObjectLacksMethod'],
  [() => FlanRuntimeError.objectLacksMethod('call', null, null),
    'ObjectLacksMethod'],
  [() => FlanRuntimeError.objectLacksMethod('slice', 'o', 'op [..]'),
    'ObjectLacksMethod'],
  [() => FlanRuntimeError.unsupportedGetter('x', 'int'), 'TypeLacksGetter'],
  [() => FlanRuntimeError.unsupportedMethod('x', 'int'), 'TypeLacksMethod'],
  [() => FlanRuntimeError.unboundVariable('stdout'), 'UnboundVariable'],
  [() => FlanRuntimeError.notAVariable('x'), 'NotAVariable'],
  [() => FlanRuntimeError.breakerFinished(), 'BreakerFinished'],
  [() => FlanRuntimeError.breakerFinished('break return'),
    'BreakerFinished']
];

describe('the errors of values and calls', () => {
  test.each(VALUES_AND_CALLS)('%# is a problem the catalog renders',
    (make, name) => {
      const error   = make();
      const problem = /** @type {*} */ (error.problem);

      expect(problem?.name).toBe(name);
      expect(ProblemCatalog.messageOf(name, problem.facts))
        .toBe(error.catalogMessage);
    });

  test('`forArg()` keeps the problem', () => {
    const error = FlanRuntimeError.forArg(
      FlanRuntimeError.noSuchKey('k'), 'm', 2);

    expect(error.arg).toEqual({ method: 'm', index: 2 });
    expect(error.problem?.name).toBe('NoSuchKey');
  });

  test('`forFunction()` makes the problem a function\'s', () => {
    const error = FlanRuntimeError.forFunction(
      FlanRuntimeError.methodArgType('modeOf', 1, 'string', 'int'), 'modeOf');

    expect(error.catalogMessage).toBe('Argument 1 of `modeOf()` must be a'
      + ' value of type `string`; got `int`.');
    expect(error.problem?.facts.callee).toBe('function');
    expect(ProblemCatalog.messageOf('ArgWrongType', error.problem.facts))
      .toBe(error.catalogMessage);
  });

  test('`forFunction()` leaves another method\'s error as is', () => {
    const error = FlanRuntimeError.methodArgType('m', 1, 'string', 'int');

    expect(FlanRuntimeError.forFunction(error, 'other')).toBe(error);
  });

  test('`importHintOf()` is the catalog\'s', () => {
    expect(FlanRuntimeError.importHintOf('stdout'))
      .toBe(ProblemCatalog.importHintOf('stdout'));
    expect(FlanRuntimeError.importHintOf('nope')).toBe('');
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
