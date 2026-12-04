import { FabricInt } from '@this/data-model';
import { FabrivalError, FabrivalRuntimeError } from '@this/error';
import { Environment, FlanRuntime } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/**
 * Parses the text of an expression, from a source named `p`, and prepares it
 * for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof FlanRuntime.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  FlanRuntime.prepareExpression(FlanParser.parseExpression(text, 'p'));

describe('FabrivalRuntimeError', () => {
  test('factories make instances of the class', () => {
    const error = FabrivalRuntimeError.indexOutOfRange(5n, 2);

    expect(error).toBeInstanceOf(FabrivalRuntimeError);
    expect(error).toBeInstanceOf(FabrivalError);
    expect(error.message).toBe('Index 5 out of range (length 2).');
  });

  test('`withSpan()` gives a span to an error which has none', () => {
    const span  = { path: 'p', start: 3, length: 4 };
    const cause = FabrivalRuntimeError.unsupportedGetter('length', 'int');
    const error = FabrivalRuntimeError.withSpan(cause, span);

    expect(error.message).toBe('p@3+4: Cannot get `.length` of a value of type `int`.');
    expect(error.catalogMessage).toBe(cause.message);
    expect(error.span).toStrictEqual(span);
    expect(error.cause).toBe(cause);
  });

  test('`withSpan()` keeps an error which has a span, or gets none', () => {
    const span  = { path: 'p', start: 3, length: 4 };
    const inner = FabrivalRuntimeError.withSpan(
      FabrivalRuntimeError.noSuchKey('k'), span);
    const plain = FabrivalRuntimeError.noSuchKey('k');

    expect(FabrivalRuntimeError.withSpan(inner, { path: 'p', start: 0, length: 9 }))
      .toBe(inner);
    expect(FabrivalRuntimeError.withSpan(plain, null)).toBe(plain);
    expect(plain.span).toBe(null);
    expect(plain.catalogMessage).toBe(plain.message);
  });

  test('`atArg()` locates an error at a method\'s argument, if it is not yet', () => {
    const plain   = FabrivalRuntimeError.cannotConvert('int', null, '`array`');
    const located = FabrivalRuntimeError.atArg(plain, 'concat', 2);
    const spanned = FabrivalRuntimeError.withSpan(plain, { path: 'p', start: 0 });
    const other   = new Error('x');

    expect(located).toBeInstanceOf(FabrivalRuntimeError);
    expect(located.message).toBe(plain.message);
    expect(located.arg).toStrictEqual({ method: 'concat', index: 2 });
    expect(located.cause).toBe(plain);
    expect(FabrivalRuntimeError.atArg(located, 'f', 1)).toBe(located);
    expect(FabrivalRuntimeError.atArg(spanned, 'f', 1)).toBe(spanned);
    expect(FabrivalRuntimeError.atArg(other, 'f', 1)).toBe(other);
  });

  test('`inComparedPart()` puts a step before a mismatch\'s path', () => {
    const inner = FabrivalRuntimeError.cannotCompareTypes('int', 'string');
    const one   = FabrivalRuntimeError.inComparedPart(inner, '[1]');
    const two   = FabrivalRuntimeError.inComparedPart(one, '[@a]');

    expect(inner.message).toBe('Cannot compare values of different types: `int`, `string`.');
    expect(one.message).toBe('At `[1]`: Cannot compare values of different types: `int`, `string`.');
    expect(two.message).toBe('At `[@a][1]`: Cannot compare values of different types: `int`, `string`.');
    expect(two.catalogMessage).toBe(two.message);
    expect(two.cause).toBe(one);
  });

  test.each([
    ['cannotCompareClasses', ['A', 'B']],
    ['cannotCompareKeySets', ['k']],
    ['cannotCompareLengths', [1, 2]],
    ['cannotCompareTags', ['T@1', 'U@1']],
    ['cannotCompareTypes', ['int', 'float']],
    ['cannotCompareUnits', ['m', 's']]
  ])('`inComparedPart()` gives `%s` a path', (name, args) => {
    const inner = FabrivalRuntimeError[name](...args);
    const outer = FabrivalRuntimeError.inComparedPart(inner, '.payload');

    expect(outer.message).toBe(`At \`.payload\`: ${inner.message}`);
  });

  test('`inComparedPart()` keeps any other error as it is', () => {
    const deep  = FabrivalRuntimeError.cannotCompareTooDeep(512);
    const other = FabrivalRuntimeError.noSuchKey('k');
    const js    = new Error('x');

    expect(FabrivalRuntimeError.inComparedPart(deep, '[0]')).toBe(deep);
    expect(FabrivalRuntimeError.inComparedPart(other, '[0]')).toBe(other);
    expect(FabrivalRuntimeError.inComparedPart(js, '[0]')).toBe(js);
  });

  test('a message gives as much of a span\'s location as there is', () => {
    const cause     = FabrivalRuntimeError.noSuchKey('k');
    const messageOf = (/** @type {*} */ span) =>
      FabrivalRuntimeError.withSpan(cause, span).message;

    expect(messageOf({ start: 3 })).toBe(`@3: ${cause.message}`);
    expect(messageOf({ start: 3, length: 2 })).toBe(`@3+2: ${cause.message}`);
    expect(messageOf({ path: 'p', start: 3, length: 0 }))
      .toBe(`p@3: ${cause.message}`);
    expect(messageOf({ path: 'p', start: 3, length: 2 }))
      .toBe(`p@3+2: ${cause.message}`);
    expect(messageOf({ path: 'p' })).toBe(`p: ${cause.message}`);
  });

  test('`partWrongType()` names the part, capitalized', () => {
    expect(FabrivalRuntimeError.partWrongType('hole count', 'int', 'string').message)
      .toBe('Hole count must be a value of type `int`; got `string`.');
  });

  test('`partWrongType()` names each type a part may have', () => {
    expect(FabrivalRuntimeError.partWrongType('record key', ['symbol', 'string'], 'int').message)
      .toBe('Record key must be a value of type `symbol` or `string`; got `int`.');
  });

  test('`recordKeyWrongType()` names both key types', () => {
    expect(FabrivalRuntimeError.recordKeyWrongType('int').message)
      .toBe('Record key must be a `symbol` or `string`; got a value of type `int`.');
  });

  test('`cannotOpenFile()` gives the host\'s code, or none', () => {
    expect(FabrivalRuntimeError.cannotOpenFile('ENOENT').message)
      .toBe('Cannot open file: ENOENT.');
    expect(FabrivalRuntimeError.cannotOpenFile(null).message)
      .toBe('Cannot open file.');
    expect(FabrivalRuntimeError.cannotOpenFile().message)
      .toBe('Cannot open file.');
  });

  test('`methodArgRange()` says the range and locates the argument', () => {
    const error = FabrivalRuntimeError.methodArgRange('break', 1, 0n, 255n, 256n);

    expect(error.message)
      .toBe('Argument 1 of `.break()` must be from 0 to 255; got `256`.');
    expect(error.arg).toStrictEqual({ method: 'break', index: 1 });
  });

  test.each([
    ['break return', 'Cannot return: its function call has finished.'],
    ['break break', 'Cannot `break`: its loop has finished.'],
    ['break continue', 'Cannot `continue`: its loop has finished.'],
    ['break k', 'Cannot `break`: its block has finished.'],
    ['exit', 'Cannot exit: the program has finished.'],
    [null, 'Cannot `break`: its block has finished.']
  ])('`breakerFinished(%p)` words by the breaker\'s name', (name, message) => {
    expect(FabrivalRuntimeError.breakerFinished(name).message).toBe(message);
  });

  test('the runtime gives the error the span of where it arose', () => {
    let caught = null;

    try {
      prepare('value[1]')
        .evaluate(Environment.EMPTY.with('value', new FabricInt(1n)));
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FabrivalRuntimeError);
    expect(caught.cause).toBeInstanceOf(FabrivalRuntimeError);
    // The call's span is all its text, `value[1]`.
    expect(caught.message).toBe('p@0+8: Cannot index a value of type `int`.');
  });
});
