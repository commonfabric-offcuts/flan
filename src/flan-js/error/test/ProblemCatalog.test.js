import {
  FlanRuntimeError, FlanSyntaxError, LineLocator, ProblemCatalog, SpanText,
  StandardPayloadProblem
} from '@this/error';

describe('ProblemCatalog', () => {
  test('renders `SliceEndBeforeStart` from its facts', () => {
    expect(ProblemCatalog.messageOf('SliceEndBeforeStart',
      { start: 3n, end: 1 }))
      .toBe('Slice end must not be less than its start (`3`); got `1`.');
  });

  test('renders `NotAccepted` for a named guard, a span, or neither', () => {
    const named = FlanRuntimeError.notAccepted('Int', 'String');
    const sited = FlanRuntimeError.notAcceptedAt(
      { path: 'app.flan', start: 10, length: 5 }, 'String');

    expect(named.catalogMessage)
      .toBe('The value must be accepted by `Int`; got a value of class `String`.');
    expect(sited.catalogMessage).toBe(
      'The value must be accepted by the guard made at `app.flan@10+5`; '
      + 'got a value of class `String`.');
    expect(ProblemCatalog.messageOf('NotAccepted', {
      guardName: 'Pos', span: { path: 'p', start: 1 }, className: 'Int'
    })).toBe('The value must be accepted by `Pos`; got a value of class `Int`.');
    expect(ProblemCatalog.messageOf('NotAccepted', {
      span: {}, className: 'Int'
    })).toBe('The value must be accepted by the guard; got a value of class `Int`.');
    expect(ProblemCatalog.messageOf('NotAccepted', {
      className: 'Int'
    })).toBe('The value must be accepted by the guard; got a value of class `Int`.');
  });

  test('has no problem of an unknown name', () => {
    expect(ProblemCatalog.messageOf('Nope', {})).toBeNull();
    expect(ProblemCatalog.fieldsOf('Nope')).toBeNull();
  });

  test('normalizes an `int` fact, whether a `number` or a `bigint`', () => {
    expect(ProblemCatalog.messageOf('ArgCount', {
      callee: 'method', name: 'm', min: 1, max: 1n, actual: 2
    })).toBe('Method `.m()` takes 1 argument; got 2.');
  });

  test('writes a method\'s or a getter\'s bare name as Flan does', () => {
    expect(ProblemCatalog.messageOf('ArgCount', {
      callee: 'method', name: 'get length', min: 0, max: 0, actual: 1
    })).toBe('Method `."get length"()` takes 0 arguments; got 1.');
    expect(ProblemCatalog.messageOf('ClassLacksGetter',
      { name: 'a b', className: 'Int' }))
      .toBe('Cannot get `."a b"` of a value of class `Int`.');
    expect(ProblemCatalog.messageOf('ClassLacksMethod',
      { name: 'a\tb', className: 'Int' }))
      .toBe('Cannot call `."a\\tb"()` on a value of class `Int`.');
    expect(ProblemCatalog.messageOf('ObjectLacksMethod',
      { form: 'method', objectName: 'stdout', name: 'op +' }))
      .toBe('Cannot call `."op +"()` on `stdout`: it has no such method.');
    expect(ProblemCatalog.messageOf('ObjectLacksMethod',
      { form: 'slice', objectName: 'stdout', name: 'op [..]' }))
      .toBe('Cannot slice `stdout`: it has no method `op [..]`.');
    expect(ProblemCatalog.messageOf('ArgWrongClass', {
      callee: 'method', name: 'op +', index: 1, expected: ['Int'],
      className: 'String'
    })).toBe('Argument 1 of `."op +"()` must be an `Int`; got a value of'
      + ' class `String`.');
    expect(ProblemCatalog.messageOf('KeywordUnknown',
      { callee: 'function', name: 'a b', keys: ['k'] }))
      .toBe('Function `"a b"` does not take the keyword argument `k`.');
  });

  test('lists every keyword of a keyword problem, in the order given', () => {
    expect(ProblemCatalog.messageOf('KeywordUnknown',
      { callee: 'method', name: 'map', keys: ['j', 'k'] }))
      .toBe('Method `.map()` does not take the keyword arguments `j` and `k`.');
    expect(ProblemCatalog.messageOf('KeywordUnknown',
      { callee: 'function', name: null, keys: ['a', 'j', 'k'] }))
      .toBe('Function does not take the keyword arguments `a`, `j`, and `k`.');
    expect(ProblemCatalog.messageOf('TemplateKeywordUnknown',
      { templateHole: 1, directive: 'quote', keys: ['k', 'j'] }))
      .toBe('Template hole 1: directive `quote` does not take the keyword arguments `k`'
        + ' and `j`.');
    expect(ProblemCatalog.messageOf('ThrowKeywordUnknown',
      { keys: ['j', 'k'] }))
      .toBe('Cannot use keywords `j` and `k` in a `throw`: it takes only'
        + ' `cause` and `stack`.');
  });

  test('marks the fields which may be absent', () => {
    const opt = ProblemCatalog.fieldsOf('ArgCount')
      ?.filter((f) => f.opt).map((f) => f.name);

    expect(opt).toEqual(['name', 'max']);
  });

  test('marks the fields which may not be empty: a list, and a text shown as it is', () => {
    const filledOf = (name) => ProblemCatalog.fieldsOf(name)
      ?.filter((f) => f.filled).map((f) => f.name);

    expect(filledOf('ArgWrongValue')).toEqual(['expected', 'actual']);
    expect(filledOf('ArgWrongClass')).toEqual(['expected']);
    expect(filledOf('PartWrongClass')).toEqual(['part', 'expected']);
    expect(filledOf('HashAlgorithmUnknown')).toEqual([]);
  });

  test('renders no message for a method with no `name`, which a method always has', () => {
    expect(ProblemCatalog.messageOf('ArgCount',
      { callee: 'method', min: 1, max: 1, actual: 2 })).toBeNull();
    expect(ProblemCatalog.messageOf('KeywordUnknown',
      { callee: 'method', keys: ['k'] })).toBeNull();
    expect(ProblemCatalog.messageOf('ObjectLacksMethod',
      { form: 'getter', objectName: 'stdout' })).toBeNull();
    expect(ProblemCatalog.messageOf('ArgCount',
      { callee: 'function', min: 1, max: 1, actual: 2 }))
      .toBe('Function takes 1 argument; got 2.');
    expect(ProblemCatalog.messageOf('ObjectLacksMethod',
      { form: 'call', objectName: 'stdout' }))
      .toBe('Cannot call `stdout`: it has no method `op ()`.');
  });

  test('renders no located message for a line with no column', () => {
    expect(ProblemCatalog.messageOf('NotWellFormed',
      { message: 'Oops.', line: 1 })).toBeNull();
    expect(ProblemCatalog.messageOf('NotWellFormed',
      { message: 'Oops.', line: 1, column: 2 })).toBe('1:2: Oops.');
  });

  test('lists the quant units it names as a sentence does, however many', () => {
    const textOf = (units) => ProblemCatalog.messageOf(
      'Fvj1QuantUnitUnsupported', { unit: 'x', units });

    expect(textOf(['a'])).toBe('Cannot write a `quant` with the unit `x` as'
      + ' FVJ1: FVJ1 has a form only for `a`.');
    expect(textOf(['a', 'b'])).toBe('Cannot write a `quant` with the unit `x`'
      + ' as FVJ1: FVJ1 has a form only for `a` and `b`.');
    expect(textOf(['a', 'b', 'c'])).toBe('Cannot write a `quant` with the'
      + ' unit `x` as FVJ1: FVJ1 has a form only for `a`, `b`, and `c`.');
  });

  test('gives the fields of a problem\'s payload', () => {
    expect(ProblemCatalog.fieldsOf('SliceEndBeforeStart')).toEqual([
      { name: 'start', kind: 'int', opt: false, filled: false },
      { name: 'end', kind: 'int', opt: false, filled: false }
    ]);
  });

  test('maps between names and tags', () => {
    const tag = ProblemCatalog.tagOf('SliceEndBeforeStart');

    expect(tag).toBe('core.problem.SliceEndBeforeStart@1');
    expect(ProblemCatalog.nameOfTag(tag)).toBe('SliceEndBeforeStart');
    expect(ProblemCatalog.nameOfTag('core.problem.Nope@1')).toBeNull();
    expect(ProblemCatalog.nameOfTag('core.problem.SliceEndBeforeStart@2'))
      .toBeNull();
    expect(ProblemCatalog.nameOfTag('my.SliceEndBeforeStart@1')).toBeNull();
  });
});

// The factories of the errors of values and calls, each called once, with
// the problem each makes.
/** @type {Array<[() => FlanRuntimeError, string]>} */
const VALUES_AND_CALLS = [
  [() => FlanRuntimeError.indexNotInt('String'), 'IndexNotInt'],
  [() => FlanRuntimeError.notIndexable('Int'), 'NotIndexable'],
  [() => FlanRuntimeError.recordKeyWrongClass('Int'), 'RecordKeyWrongClass'],
  [() => FlanRuntimeError.notSliceable('Int'), 'NotSliceable'],
  [() => FlanRuntimeError.sliceNotInt(2, 'Symbol'), 'SliceBoundNotInt'],
  [() => FlanRuntimeError.sliceStartNegative(-1n), 'SliceStartNegative'],
  [() => FlanRuntimeError.sliceEndBeforeStart(2n, 1n), 'SliceEndBeforeStart'],
  [() => FlanRuntimeError.argsHaveHole(3), 'ArgsHaveHole'],
  [() => FlanRuntimeError.partWrongClass('arguments', 'Array', 'Int'),
    'PartWrongClass'],
  [() => FlanRuntimeError.functionArgCount(null, 1, 2), 'ArgCount'],
  [() => FlanRuntimeError.functionArgCount('f', 2, 1), 'ArgCount'],
  [() => FlanRuntimeError.functionArgCountAtLeast('f', 1, 0), 'ArgCount'],
  [() => FlanRuntimeError.functionArgCountRange('f', 1, 2, 3), 'ArgCount'],
  [() => FlanRuntimeError.functionArgCountRange('f', 1, 4, 5), 'ArgCount'],
  [() => FlanRuntimeError.methodArgCount('m', 1, 0), 'ArgCount'],
  [() => FlanRuntimeError.methodArgCountRange('m', 0, 1, 2), 'ArgCount'],
  [() => FlanRuntimeError.functionNoKeyword(null, ['k']), 'KeywordUnknown'],
  [() => FlanRuntimeError.methodNoKeyword('m', ['j', 'k']), 'KeywordUnknown'],
  [() => FlanRuntimeError.functionMissingKeyword('f', 'k'),
    'KeywordMissing'],
  [() => FlanRuntimeError.methodArgsUnpaired('with', 3, true),
    'ArgsUnpaired'],
  [() => FlanRuntimeError.methodArgsUnpaired('record', 1), 'ArgsUnpaired'],
  [() => FlanRuntimeError.methodArgClass('m', 1, ['Symbol', 'String'], 'Int'),
    'ArgWrongClass'],
  [() => FlanRuntimeError.methodArgClass('m', 1, 'Function', 'Int'),
    'ArgWrongClass'],
  [() => FlanRuntimeError.methodArgClass('m', 1, 'A', 'B'),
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
  [() => FlanRuntimeError.functionFunctionResult('from', 'a `Boolean`', '`void`'),
    'GivenFunctionResult'],
  [() => FlanRuntimeError.methodResult('accepts', 'a `Boolean`', '`void`'),
    'MethodResult'],
  [() => FlanRuntimeError.voidFor('a method argument'), 'VoidUsed'],
  [() => FlanRuntimeError.voidResult(), 'VoidResult'],
  [() => FlanRuntimeError.notCallable('Int'), 'NotCallable'],
  [() => FlanRuntimeError.objectLacksMethod('getter', 'stdout', 'x'),
    'ObjectLacksMethod'],
  [() => FlanRuntimeError.objectLacksMethod('call', null, null),
    'ObjectLacksMethod'],
  [() => FlanRuntimeError.objectLacksMethod('slice', 'o', 'op [..]'),
    'ObjectLacksMethod'],
  [() => FlanRuntimeError.unsupportedGetter('x', 'Int'), 'ClassLacksGetter'],
  [() => FlanRuntimeError.unsupportedMethod('x', 'Int'), 'ClassLacksMethod'],
  [() => FlanRuntimeError.unboundVariable('stdout'), 'UnboundVariable'],
  [() => FlanRuntimeError.mutableGuard('G'), 'MutableGuard'],
  [() => FlanRuntimeError.notAVariable('x'), 'NotAVariable'],
  [() => FlanRuntimeError.breakerFinished('breaker', 'k'), 'BreakerFinished'],
  [() => FlanRuntimeError.breakerFinished('exit'), 'BreakerFinished']
];

// The factories of the errors of arithmetic, comparison, conversion and
// coercion, and templates, each called once, with the problem each makes
// and its message, exactly.
/** @type {Array<[() => FlanRuntimeError, string, string]>} */
const ARITHMETIC_AND_CONVERSION = [
  [() => FlanRuntimeError.divisionByZero(), 'DivisionByZero',
    'Division by zero.'],
  [() => FlanRuntimeError.negativeExponent(-2n), 'NegativeExponent',
    'Exponent must not be negative; got `-2`.'],
  [() => FlanRuntimeError.codePointOutOfRange(-2n), 'CodePointOutOfRange',
    'Code point out of range: `-2`.'],
  [() => FlanRuntimeError.cannotCombineClasses('add', 'Int', 'String'),
    'OperandClassesDiffer',
    'Cannot add a value of class `Int` and one of class `String`.'],
  [() => FlanRuntimeError.cannotCompareClasses('Int', 'Float'),
    'ComparedClassesDiffer',
    'Cannot compare a value of class `Int` with one of class `Float`.'],
  [() => FlanRuntimeError.cannotCompareUnits('m', 's'),
    'ComparedUnitsDiffer',
    'Cannot compare quants of different units: `m`, `s`.'],
  [() => FlanRuntimeError.cannotConvert('String', 'Int'),
    'NotConvertible',
    'Cannot convert a value of class `String` to class `Int`.'],
  [() => FlanRuntimeError.cannotConvert('A', 'B'),
    'NotConvertible',
    'Cannot convert a value of class `A` to class `B`.'],
  [
    () => FlanRuntimeError.cannotConvertExactly('Float', 'Int',
      '`1.5` is not integral'),
    'NotConvertibleExactly',
    'Cannot convert a value of class `Float` to class `Int`: `1.5` is not integral.'
  ],
  [
    () => FlanRuntimeError.cannotConvertExactly('Int', 'Float',
      'it is too large to be exact'),
    'NotConvertibleExactly',
    'Cannot convert a value of class `Int` to class `Float`: it is too large to be exact.'
  ],
  [() => FlanRuntimeError.coercionTargetNotClass('Int'),
    'AsTargetNotClass',
    'The target of an `as` must be a class; got a value of class `Int`.'],
  [
    () => FlanRuntimeError.coercionWrongResult('op as', 'Int', 'String'),
    'AsWrongResult',
    'The method `"op as"` converting to class `Int` produced a value of class'
      + ' `String`.'
  ],
  [
    () => FlanRuntimeError.coercionWrongResult('op as from', 'A',
      'B'),
    'AsWrongResult',
    'The method `"op as from"` converting to class `A` produced a value'
      + ' of class `B`.'
  ],
  [() => FlanRuntimeError.templateHoleCount(1, 1), 'TemplateHoleCount',
    'Method `.interpolate()` needs one more piece than holes; got 1 and 1.'],
  [() => FlanRuntimeError.templateKeyword(null, ['k'], 2),
    'TemplateKeywordUnknown',
    'Template hole 2: a hole without a directive does not take the keyword argument'
      + ' `k`.'],
  [() => FlanRuntimeError.templateKeyword('quote', ['j', 'k'], 2),
    'TemplateKeywordUnknown',
    'Template hole 2: directive `quote` does not take the keyword arguments `j` and'
      + ' `k`.'],
  [() => FlanRuntimeError.templateMaxBelowMin(2n, 5n, 2),
    'TemplateMaxBelowMin',
    'Template hole 2: keyword argument `maxWidth` must not be less than'
      + ' `minWidth` (`5`); got `2`.'],
  [() => FlanRuntimeError.templateQuoteNotString('C', 2),
    'TemplateQuoteNotString',
    'Template hole 2: directive `quote` needs a `String` or a `Char`; got a'
      + ' value of class `C`.'],
  [() => FlanRuntimeError.templateUnknownDirective('nope', 2),
    'TemplateUnknownDirective', 'Template hole 2: unknown directive `nope`.']
];

// The factories of the errors of the data formats' writing, hashing,
// options, streams, files, and reading, each called once, with the problem
// each makes and its message, exactly.
/** @type {Array<[() => FlanRuntimeError, string, string]>} */
const IO_FORMATS_AND_OPTIONS = [
  [
    () => FlanRuntimeError.fvj1BadPayload(
      StandardPayloadProblem.missingProperty('KeyPair@1', 'algorithm')),
    'Fvj1PayloadInvalid',
    'Cannot write a pickle tagged `KeyPair@1` as FVJ1: missing property'
      + ' `algorithm`.'
  ],
  [() => FlanRuntimeError.fvj1TagIsStandardType('Bytes@1'),
    'Fvj1TagIsStandardType',
    'Cannot write a pickle tagged `Bytes@1` as FVJ1: the tag conflicts with'
      + ' an FVJ1 standard type.'],
  [() => FlanRuntimeError.fvj1TagIsQuantForm('EpochDay@1', 'epochDay'),
    'Fvj1TagIsQuantForm',
    'Cannot write a pickle tagged `EpochDay@1` as FVJ1: the tag is FVJ1\'s'
      + ' form of a `quant`, written `#quant(epochDay: <int>)`.'],
  [() => FlanRuntimeError.fvj1QuantUnitNotEncodable('m', ['a', 'b', 'c']),
    'Fvj1QuantUnitUnsupported',
    'Cannot write a `quant` with the unit `m` as FVJ1: FVJ1 has a form only'
      + ' for `a`, `b`, and `c`.'],
  [() => FlanRuntimeError.fvj1QuantValueNotInt('epochDay', 'Float'),
    'Fvj1QuantValueNotInt',
    'Cannot write a `quant` with the unit `epochDay` as FVJ1: expected an'
      + ' `Int`; got a value of class `Float`.'],
  [() => FlanRuntimeError.fvj1TagNotEncodable('x'), 'TagNotWritable',
    'Cannot write the pickle tag `x` as FVJ1.'],
  [() => FlanRuntimeError.fvj1HashTagNotEncodable('x'), 'TagNotWritable',
    'Cannot write the hash tag `x` as FVJ1.'],
  [() => FlanRuntimeError.fval1HashTagNotWritable('x'), 'TagNotWritable',
    'Cannot write the hash tag `x` as FVAL1.'],
  [() => FlanRuntimeError.fval1PickleTagNotWritable('x'), 'TagNotWritable',
    'Cannot write the pickle tag `x` as FVAL1.'],
  [() => FlanRuntimeError.fval1QuantUnitNotWritable('a b'),
    'QuantUnitNotWritable', 'Cannot write the quant unit `a b` as FVAL1.'],
  [() => FlanRuntimeError.fval1CannotWriteClass('Iota'), 'ClassNotWritable',
    'Cannot write a value of class `Iota` as FVAL1.'],
  [() => FlanRuntimeError.fvj1CannotWriteClass('Iota'), 'ClassNotWritable',
    'Cannot write a value of class `Iota` as FVJ1.'],
  [() => FlanRuntimeError.jsonCannotWriteClass('Int'), 'ClassNotWritable',
    'Cannot write a value of class `Int` as JSON.'],
  [() => FlanRuntimeError.jsonCannotWriteFloat('nan'),
    'JsonFloatNotWritable', 'Cannot write the float `nan` as JSON.'],
  [() => FlanRuntimeError.cannotHashSplitSurrogatePair('fid1'),
    'SplitSurrogatePairNotHashable',
    'Cannot hash a string with a split surrogate pair with `fid1`.'],
  [() => FlanRuntimeError.cannotWriteSplitSurrogatePair('fvj1'),
    'SplitSurrogatePairNotWritable',
    'Cannot write a string with a split surrogate pair as FVJ1.'],
  [() => FlanRuntimeError.jsonCannotWriteHoles(), 'JsonHolesNotWritable',
    'Cannot write an array with holes as JSON.'],
  [() => FlanRuntimeError.cannotHashClass('String', 'sha256'), 'NotHashable',
    'Cannot hash a value of class `String` with `sha256`.'],
  [() => FlanRuntimeError.unknownHashAlgorithm('md5'),
    'HashAlgorithmUnknown', 'Unknown hash algorithm: `md5`.'],
  [() => FlanRuntimeError.cannotPrintUnpairedSurrogate(),
    'UnpairedSurrogateNotPrintable',
    'Cannot print a string with an unpaired surrogate.'],
  [() => FlanRuntimeError.streamClosed('stdin', true), 'StreamClosed',
    'Cannot read from `stdin`: it is closed.'],
  [() => FlanRuntimeError.streamClosed(null, false), 'StreamClosed',
    'Cannot write to an output stream: it is closed.'],
  [() => FlanRuntimeError.streamReadStopped('stdin', true), 'StreamReadStopped',
    'Cannot read from this reader of `stdin`: a read of it was stopped.'
    + ' Make a new one.'],
  [() => FlanRuntimeError.streamReadStopped(null, true), 'StreamReadStopped',
    'Cannot read from this reader: a read of it was stopped. Make a new one.'],
  [() => FlanRuntimeError.streamReadStopped('stdin', false),
    'StreamReadStopped',
    'Cannot read from this rewindable stream of `stdin`: a read of it was'
    + ' stopped. Make a new one.'],
  [() => FlanRuntimeError.streamReadStopped(null, false), 'StreamReadStopped',
    'Cannot read from this rewindable stream: a read of it was stopped.'
    + ' Make a new one.'],
  [() => FlanRuntimeError.ioFailed('open', 'ENOENT'), 'IoFailed',
    'Cannot open file: ENOENT.'],
  [() => FlanRuntimeError.ioFailed('open'), 'IoFailed',
    'Cannot open file.'],
  [() => FlanRuntimeError.ioFailed('stat', 'EACCES'), 'IoFailed',
    'Cannot get file status: EACCES.'],
  [() => FlanRuntimeError.ioFailed('stat'), 'IoFailed',
    'Cannot get file status.'],
  [() => FlanRuntimeError.ioFailed('read', 'EIO'), 'IoFailed',
    'Cannot read: EIO.'],
  [() => FlanRuntimeError.ioFailed('read', 'EIO', { path: 'a' }), 'IoFailed',
    'Cannot read from `a`: EIO.'],
  [() => FlanRuntimeError.ioFailed('write', 'EBADF', { objectName: 'stdout' }), 'IoFailed',
    'Cannot write to `stdout`: EBADF.'],
  [() => FlanRuntimeError.ioFailed('write', null, { path: 'a' }), 'IoFailed',
    'Cannot write to `a`.'],
  [() => FlanRuntimeError.ioFailed('write'), 'IoFailed',
    'Cannot write.'],
  [() => FlanRuntimeError.ioFailed('nope', 'EIO', { path: 'a' }), 'IoFailed',
    'Cannot do the operation `nope` on `a`: EIO.'],
  [() => FlanRuntimeError.optionNotForFormat('prefixed', 'json', 'keyword'),
    'OptionNotForFormat',
    'Cannot use the keyword argument `prefixed` with the format `json`.'],
  [() => FlanRuntimeError.optionNotForFormat('layout', 'json', 'print'),
    'OptionNotForFormat',
    'Cannot use the print option `layout` with the format `json`.'],
  [() => FlanRuntimeError.optionWithOption('indent', 'layout: @compact',
    'keyword'),
  'OptionExcluded',
  'Cannot use the keyword argument `indent` with `layout: @compact`.'],
  [() => FlanRuntimeError.optionClass('width', ['Int', 'Symbol'], 'String',
    'tty'),
  'OptionWrongClass',
  'The tty option `width` must be an `Int` or a `Symbol`; got a value of'
    + ' class `String`.'],
  [() => FlanRuntimeError.optionWrongValue('width', 'an integer', '5',
    'print'),
  'OptionWrongValue', 'Print option `width` must be an integer; got 5.'],
  [() => FlanRuntimeError.optionNotWellFormed('palette', 'a palette record',
    'Invalid color.', 'print'),
  'OptionNotWellFormed',
  'Print option `palette` must be a palette record: Invalid color.'],
  [() => FlanRuntimeError.keywordNotWellFormed('array', 'it has no `sep`.'),
    'OptionNotWellFormed',
    'Cannot use keyword argument `array`: it has no `sep`.'],
  [() => FlanRuntimeError.optionNegative('from', -1n, 'keyword'),
    'OptionNegative',
    'Keyword argument `from` must not be negative; got `-1`.'],
  [() => FlanRuntimeError.printBorderNeedsWidth(), 'BorderWithoutWidth',
    'Cannot use a `border` palette entry without a print option `width` of'
      + ' a number of columns.'],
  [() => FlanRuntimeError.unknownPrintColor('nope', 'print'), 'ColorUnknown',
    'Unknown print color: `nope`.'],
  [() => FlanRuntimeError.unknownPrintWidth('nope', 'keyword'),
    'WidthUnknown', 'Unknown width: `nope`.'],
  [() => FlanRuntimeError.unknownPrintFormat('nope'), 'PrintFormatUnknown',
    'Unknown print format: `nope`.'],
  [() => FlanRuntimeError.unknownPrintLayout('nope'), 'PrintLayoutUnknown',
    'Unknown print layout: `nope`.'],
  [() => FlanRuntimeError.unknownOption(['nope'], 'print'), 'OptionUnknown',
    'Unknown print option: `nope`.'],
  [() => FlanRuntimeError.unknownOption(['nope'], 'keyword'), 'OptionUnknown',
    'Unknown keyword argument: `nope`.'],
  [() => FlanRuntimeError.unknownOption(['j', 'k'], 'tty'), 'OptionUnknown',
    'Unknown tty options: `j` and `k`.'],
  [() => FlanRuntimeError.unknownReadSplit('nope'), 'ReadSplitUnknown',
    'Unknown read split: `nope`.']
];

describe('the errors of arithmetic, conversion, and templates', () => {
  test.each(ARITHMETIC_AND_CONVERSION)('%# is a problem the catalog renders',
    (make, name, message) => {
      const error   = make();
      const problem = /** @type {*} */ (error.problem);

      expect(problem?.name).toBe(name);
      expect(error.catalogMessage).toBe(message);
      expect(ProblemCatalog.messageOf(name, problem.facts)).toBe(message);
    });

  test('a template\'s problem has the number of the hole it is about', () => {
    const error = FlanRuntimeError.templateUnknownDirective('nope', 3);

    expect(error.problem?.facts).toEqual(
      { templateHole: 3, directive: 'nope' });
  });

  test('a problem may have no fields', () => {
    expect(ProblemCatalog.fieldsOf('DivisionByZero')).toEqual([]);
  });
});

describe('the errors of imports', () => {
  test.each([
    [() => FlanRuntimeError.importNoName('foo', 'core:base'), 'ImportNoName',
      'Cannot import `foo` from `core:base`: it has no `foo`.'],
    [() => FlanRuntimeError.importNoNamespaceName('ns.zip', 'zip', 'core:base'),
      'ImportNoNamespaceName',
      'Cannot import `ns.zip`: `core:base` has no `zip`.'],
    [() => FlanRuntimeError.importNoSource('nope:x'), 'ImportNoSource',
      'Cannot import from `nope:x`: no such source.'],
    [() => FlanRuntimeError.importNoModule('this:x', 'a.x', 'it is gone.'),
      'ImportNoModule',
      'Cannot import from `this:x` (`project:a.x`): it is gone.'],
    [() => FlanRuntimeError.importNoModule('project:a.x', 'a.x', 'it is gone.'),
      'ImportNoModule', 'Cannot import from `project:a.x`: it is gone.'],
    [() => FlanRuntimeError.importNoModule('this:x', null, 'it is gone.'),
      'ImportNoModule', 'Cannot import from `this:x`: it is gone.'],
    [() => FlanRuntimeError.exportNoModule('a.x', 'it is gone.'),
      'ExportNoModule', 'Cannot export the module `project:a.x`: it is gone.'],
    [() => FlanRuntimeError.notGrantedToModule('stdout'), 'NotGrantedToModule',
      'Unbound variable: `stdout`; a module is granted nothing.'],
    [() => FlanRuntimeError.moduleNotAddable('a', 'it is gone.'),
      'ModuleNotAddable', 'Cannot add `a`: it is gone.']
  ])('%# is a problem the catalog renders', (make, name, message) => {
    const error   = make();
    const problem = /** @type {*} */ (error.problem);

    expect(problem?.name).toBe(name);
    expect(error.catalogMessage).toBe(message);
    expect(ProblemCatalog.messageOf(name, problem.facts)).toBe(message);
  });

  test('each may say where it is, by a span', () => {
    expect(ProblemCatalog.fieldsOf('ImportNoSource')).toEqual([
      { name: 'source', kind: 'string', opt: false, filled: false },
      { name: 'span', kind: 'span', opt: true, filled: false }
    ]);
    expect(ProblemCatalog.messageOf('ImportNoSource',
      { source: 'nope:x', span: { path: 'p', start: 0, length: 3 } }))
      .toBe('Cannot import from `nope:x`: no such source.');
  });
});

describe('the unbound variable', () => {
  test('may say where it is, by a span, which its message does not', () => {
    const span  = { path: 'p', start: 3, length: 1 };
    const error = FlanRuntimeError.unboundVariable('x', span);

    expect(error.problem?.facts.span).toEqual(span);
    expect(error.message).toBe('Unbound variable: `x`.');
    expect(error.span).toBeNull();
    expect(FlanRuntimeError.unboundVariable('x').problem?.facts.span)
      .toBeNull();
  });
});

describe('the errors past the limits', () => {
  test.each([
    [() => FlanRuntimeError.arrayTooLong(4294967295), 'ArrayTooLong',
      'Array too long: more than 4294967295 elements.'],
    [() => FlanRuntimeError.blobTooLong(4294967295), 'BlobTooLong',
      'Blob too long: more than 4294967295 bytes.'],
    [() => FlanRuntimeError.cannotCompareTooDeep(512), 'ComparedTooDeep',
      'Cannot compare the values: nesting too deep: more than 512 levels.'],
    [() => FlanRuntimeError.cannotWriteTooDeep(512), 'WrittenTooDeep',
      'Cannot write the value: nesting too deep: more than 512 levels.'],
    [() => FlanRuntimeError.cannotWriteTooLong(99), 'WrittenTooLong',
      'Cannot write the value: its text would be more than 99 UTF-16 code'
        + ' units.'],
    [() => FlanRuntimeError.intTooLarge(524288), 'IntTooLarge',
      '`int` too large: more than 524288 bits.'],
    [() => FlanRuntimeError.textTooLong(99), 'TextTooLong',
      'Text too long: more than 99 UTF-16 code units.']
  ])('%# is a problem the catalog renders, which ends the run',
    (make, name, message) => {
      const error   = make();
      const problem = /** @type {*} */ (error.problem);

      expect(problem?.name).toBe(name);
      expect(error.catalogMessage).toBe(message);
      expect(ProblemCatalog.messageOf(name, problem.facts)).toBe(message);
      expect(ProblemCatalog.fieldsOf(name)).toEqual(
        [{ name: 'max', kind: 'int', opt: false, filled: false }]);
      expect(ProblemCatalog.endsRun(name)).toBe(true);
    });

  test.each([
    [() => FlanRuntimeError.throwWrongValue('Int', false),
      'ThrowWrongValue',
      'Cannot throw a value of class `Int`: a `throw` takes an `Error` or a'
        + ' pickle.'],
    [() => FlanRuntimeError.throwWrongValue('Error', true),
      'ThrowWrongValue',
      'Cannot throw a value of class `Error`: the problem of a braced'
        + ' `throw` must be a pickle.'],
    [() => FlanRuntimeError.throwCauseNotError('Int'),
      'ThrowCauseNotError',
      'The `cause` of a `throw` must be an `Error`; got a value of class `Int`.'],
    [() => FlanRuntimeError.throwStackNotArray('Point'),
      'ThrowStackNotArray',
      'The `stack` of a `throw` must be an `Array`; got a value of class'
        + ' `Point`.'],
    [() => FlanRuntimeError.throwStackNotWellFormed('it has a hole.'),
      'ThrowStackNotWellFormed',
      'Cannot use the `stack` of a `throw`: it has a hole.'],
    [() => FlanRuntimeError.throwKeyword(['extra']), 'ThrowKeywordUnknown',
      'Cannot use keyword `extra` in a `throw`: it takes only `cause` and'
        + ' `stack`.']
  ])('a `throw` of what it does not take is the problem %#, which ends the run',
    (make, name, message) => {
      const error = make();

      expect(error.problem?.name).toBe(name);
      expect(error.catalogMessage).toBe(message);
      expect(ProblemCatalog.endsRun(name)).toBe(true);
    });

  test('no other problem ends the run', () => {
    for (const name of ['SliceEndBeforeStart', 'DivisionByZero',
      'NotWellFormed', 'RecordKeyWrongClass', 'ClassNotWritable']) {
      expect(ProblemCatalog.endsRun(name)).toBe(false);
    }
  });
});

describe('the errors of formats, hashing, options, and I/O', () => {
  test.each(IO_FORMATS_AND_OPTIONS)('%# is a problem the catalog renders',
    (make, name, message) => {
      const error   = make();
      const problem = /** @type {*} */ (error.problem);

      expect(problem?.name).toBe(name);
      expect(error.catalogMessage).toBe(message);
      expect(ProblemCatalog.messageOf(name, problem.facts)).toBe(message);
    });

  test('a format, a tag, and a unit are facts of their own', () => {
    expect(FlanRuntimeError.fval1HashTagNotWritable('x').problem?.facts)
      .toEqual({ formatName: 'fval1', kind: 'hash', tag: 'x' });
    expect(FlanRuntimeError.streamClosed(null, true).problem?.facts)
      .toEqual({ objectName: null, kind: 'input' });
  });
});

describe('syntax errors, as a problem', () => {
  test('`NotWellFormed` renders as the syntax error\'s message', () => {
    const cases = [
      FlanSyntaxError.expected('a value',
        { path: 'text', line: 1, column: 2 }),
      FlanSyntaxError.expected('a value', { line: 3, column: 4 }),
      FlanSyntaxError.expected('a value', { line: null, column: null })
    ];

    for (const error of cases) {
      const facts = {
        formatName: 'fval1',
        message:    error.catalogMessage,
        path:       error.path,
        line:       error.line,
        column:     error.column
      };

      expect(ProblemCatalog.messageOf('NotWellFormed', facts))
        .toBe(error.message);
    }
  });

  test('`NotWellFormed`\'s message carries its own location', () => {
    expect(ProblemCatalog.isSelfLocated('NotWellFormed')).toBe(true);
    expect(ProblemCatalog.isSelfLocated('SliceEndBeforeStart')).toBe(false);
  });

  test('`NotWellFormed`\'s fields', () => {
    expect(ProblemCatalog.fieldsOf('NotWellFormed')?.map(
      (f) => `${f.name}${f.opt ? '?' : ''}:${f.kind}`))
      .toEqual(['formatName?:symbol', 'message:string', 'path?:string',
        'line?:int', 'column?:int']);
  });
});

describe('the errors of values and calls', () => {
  test.each(VALUES_AND_CALLS)('%# is a problem the catalog renders',
    (make, name) => {
      const error   = make();
      const problem = /** @type {*} */ (error.problem);

      expect(problem?.name).toBe(name);
      expect(ProblemCatalog.messageOf(name, problem.facts))
        .toBe(error.catalogMessage);
    });

  test('`forFunction()` makes the problem a function\'s', () => {
    const error = FlanRuntimeError.forFunction(
      FlanRuntimeError.methodArgClass('modeOf', 1, 'String', 'Int'), 'modeOf',
      'core:tty');

    expect(error.catalogMessage).toBe('Argument 1 of `modeOf()` must be a'
      + ' `String`; got a value of class `Int`.');
    expect(error.problem?.facts.callee).toBe('function');
    expect(ProblemCatalog.messageOf('ArgWrongClass', error.problem.facts))
      .toBe(error.catalogMessage);
  });

  test.each([
    ['another method\'s error', FlanRuntimeError.methodArgClass(
      'm', 1, 'String', 'Int')],
    ['an error which does not word the call', FlanRuntimeError.divisionByZero()]
  ])('`forFunction()` keeps the words of %s', (label_unused, error) => {
    const result = FlanRuntimeError.forFunction(error, 'modeOf', 'core:tty');

    expect(result.message).toBe(error.message);
    expect(result.problem).toBe(error.problem);
    expect(result.callee).toEqual({ name: 'modeOf', source: 'core:tty' });
  });

  test('`forFunction()` leaves an error which arose elsewhere as is', () => {
    const error = FlanRuntimeError.withSpan(
      FlanRuntimeError.divisionByZero(), { start: 1 });

    expect(FlanRuntimeError.forFunction(error, 'modeOf', 'core:tty'))
      .toBe(error);
    expect(FlanRuntimeError.forFunction('x', 'modeOf', 'core:tty')).toBe('x');
  });

  test('`unboundHintOf()` is the catalog\'s', () => {
    expect(FlanRuntimeError.unboundHintOf('core'))
      .toBe(ProblemCatalog.unboundHintOf('core'));
    expect(FlanRuntimeError.unboundHintOf('nope')).toBe('');

    // A name a vat grants has none: it is never unbound where it is granted.
    expect(FlanRuntimeError.unboundHintOf('stdout')).toBe('');
  });
});

describe('isOfCall()', () => {
  test.each([
    ['ArgCount', true], ['ArgsUnpaired', true], ['KeywordMissing', true],
    ['KeywordUnknown', true], ['ArgWrongClass', false], ['nope', false]
  ])('of %s is %s', (name, expected) => {
    expect(ProblemCatalog.isOfCall(name)).toBe(expected);
  });
});

describe('FlanRuntimeError, as problems', () => {
  test('`sliceEndBeforeStart()` is the catalogued problem', () => {
    const error = FlanRuntimeError.sliceEndBeforeStart(3n, 1n);

    expect(error.catalogMessage).toBe('Slice end must not be less than its start (`3`); got `1`.');
    expect(error.problem).toEqual(
      { name: 'SliceEndBeforeStart', facts: { start: 3n, end: 1n } });
    expect(error.value).toBeNull();
  });

  test('`withSpan()` keeps the problem', () => {
    const error = FlanRuntimeError.withSpan(
      FlanRuntimeError.divisionByZero(), { start: 2, length: 3 });

    expect(error.span).toEqual({ start: 2, length: 3 });
    expect(error.problem?.name).toBe('DivisionByZero');
  });

  test('`withSpan()` gives the frames of built-ins once', () => {
    const inner  = Object.freeze([
      Object.freeze({ span: { path: 'core:base' }, name: 'm', builtIn: true })
    ]);
    const error  = FlanRuntimeError.divisionByZero();
    const framed = FlanRuntimeError.withSpan(error, null, inner);

    expect(error.builtIns).toBeNull();
    expect(FlanRuntimeError.withSpan(error, null)).toBe(error);
    expect(framed.builtIns).toBe(inner);
    expect(framed.span).toBeNull();

    // An outer part gives the span which is still missing, but no frames.
    const located = FlanRuntimeError.withSpan(framed, { start: 2 }, []);

    expect(located.builtIns).toBe(inner);
    expect(located.span).toEqual({ start: 2 });
    expect(FlanRuntimeError.withSpan(located, { start: 3 }, [])).toBe(located);
  });

  test('`relocated()` replaces the span, and may leave none for good', () => {
    const error = FlanRuntimeError.withSpan(
      FlanRuntimeError.divisionByZero(), { start: 2 }, []);
    const there = FlanRuntimeError.relocated(error, { start: 5 });
    const none  = FlanRuntimeError.relocated(error, null);

    expect(there.span).toEqual({ start: 5 });
    expect(there.problem).toBe(error.problem);
    expect(none.span).toBeNull();
    expect(FlanRuntimeError.withSpan(none, { start: 7 })).toBe(none);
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
    ${null}         | ${null} | ${{ path: 'p', start: 3, length: 4 }} | ${'p@3+4'}
    ${null}         | ${'p'}  | ${{ start: 3, length: 4 }}            | ${'@3+4'}
    ${null}         | ${null} | ${{ start: 3 }}                       | ${'@3'}
    ${null}         | ${null} | ${{ path: 'p' }}                      | ${'p'}
    ${'ab'}         | ${'p'}  | ${{ path: 'p' }}                      | ${'p'}
    ${'ab'}         | ${'p'}  | ${{}}                                 | ${null}
    ${null}         | ${null} | ${{}}                                 | ${null}
    ${'ab\ncdef'}   | ${'p'}  | ${{ path: 'p', start: 3, length: 3 }} | ${'p:2:1-3'}
    ${'ab\ncdef'}   | ${'p'}  | ${{ start: 3, length: 3 }}            | ${'@3+3'}
    ${'ab\ncdef'}   | ${null} | ${{ start: 1, length: 4 }}            | ${'1:2-2:2'}
    ${'ab\ncdef'}   | ${'p'}  | ${{ path: 'q', start: 1 }}            | ${'q@1'}
    ${'ab\r\ncd'}   | ${'p'}  | ${{ path: 'p', start: 4, length: 1 }} | ${'p:2:1'}
    ${null}         | ${null} | ${{ path: 'a\x1b', start: 3 }}        | ${'a\\u{1b}@3'}
    ${'ab'}         | ${null} | ${{ path: '\u2028', start: 1 }}       | ${'\\u{2028}:1:2'}
  `('locates $span in $text at $path as $expected',
    ({ text, path, span, expected }) => {
      const locator = (text === null) ? null : new LineLocator(text);

      expect(SpanText.locationOf(locator, path, span)).toBe(expected);
    });

  test('lists its problems\' names in order', () => {
    const names = ProblemCatalog.names();

    expect(names).toContain('SliceEndBeforeStart');
    expect(names).toStrictEqual([...names].sort());
  });

  test('renders a template from facts as given, without normalizing', () => {
    expect(ProblemCatalog.templateTextOf('SliceEndBeforeStart',
      { start: '<s>', end: '<e>' }))
      .toBe('Slice end must not be less than its start (`<s>`); got `<e>`.');
    expect(ProblemCatalog.templateTextOf('Nope', {})).toBeNull();
  });
});

describe('quoting in messages', () => {
  // A key or a word, as itself: as a string's content, without the quotes,
  // every character which is not graphic in a `\u{...}` escape; a name of a
  // class, a function, a keyword argument, a method, or a getter, as a string
  // literal if it is not an identifier; and a phrase, or a variable's name
  // already so shown, as it is but for the characters which are not graphic.
  test.each`
    name                     | facts                                                          | expected
    ${'KeywordUnknown'}      | ${{ callee: 'method', name: 'map', keys: ['k\x1b\x9b\u2028\ufeff\t\ud800'] }} | ${'Method `.map()` does not take the keyword argument `"k\\e\\u{9b,2028,feff}\\t\\u{d800}"`.'}
    ${'KeywordUnknown'}      | ${{ callee: 'method', name: 'map', keys: ['a b', 'b\tc'] }}   | ${'Method `.map()` does not take the keyword arguments `"a b"` and `"b\\tc"`.'}
    ${'KeywordUnknown'}      | ${{ callee: 'function', name: 'f\x1b', keys: ['k'] }}         | ${'Function `"f\\e"` does not take the keyword argument `k`.'}
    ${'ClassLacksMethod'}    | ${{ name: 'a\x1bb', className: 'C"\\' }}                       | ${'Cannot call `."a\\eb"()` on a value of class `"C\\"\\\\"`.'}
    ${'ClassLacksGetter'}    | ${{ name: 'x\u2028', className: 'Int' }}                       | ${'Cannot get `."x\\u{2028}"` of a value of class `Int`.'}
    ${'TagNotWritable'}      | ${{ formatName: 'fval1', kind: 'pickle', tag: 'a\x9bb' }}      | ${'Cannot write the pickle tag `a\\u{9b}b` as FVAL1.'}
    ${'ImportNoName'}        | ${{ name: 'a b', source: 'core:\x1b' }}                        | ${'Cannot import `"a b"` from `core:\\e`: it has no `"a b"`.'}
    ${'UnboundVariable'}     | ${{ reference: '"a\\eb"' }}                                   | ${'Unbound variable: `"a\\eb"`.'}
    ${'UnboundVariable'}     | ${{ reference: 'a\x1bb' }}                                    | ${'Unbound variable: `a\\u{1b}b`.'}
    ${'ArgWrongValue'}       | ${{ callee: 'method', name: 'm', index: 1, expected: 'a `"x"`', actual: '`"\ufeff"`' }} | ${'Argument 1 of `.m()` must be a `"x"`; got `"\\u{feff}"`.'}
    ${'VatEnded'}            | ${{ reason: 'Oops\ud800' }}                                   | ${'The vat has ended: Oops\\u{d800}'}
    ${'CommandOptionUnknown'} | ${{ arg: '--a\x1b' }}                                        | ${'Unknown option: --a\\e'}
    ${'OptionUnknown'}       | ${{ subject: 't\x1b', keys: ['k'] }}                           | ${'Unknown t\\e option: `k`.'}
  `('renders $name from $facts as $expected', ({ name, facts, expected }) => {
    expect(ProblemCatalog.messageOf(name, facts)).toBe(expected);
  });
});
