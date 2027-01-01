import { FabricInt } from '@this/data-model';
import { FlanError, FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { hostError } from 'flan-tester/unit/hostError.js';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Parses the text of an expression, from a source named `p`, and prepares it
 * for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  coreVat.prepareExpression(FlanParser.parseExpression(text, 'p'));

describe('FlanRuntimeError', () => {
  test('factories make instances of the class', () => {
    const error = FlanRuntimeError.divisionByZero();

    expect(error).toBeInstanceOf(FlanRuntimeError);
    expect(error).toBeInstanceOf(FlanError);
    expect(error.message).toBe('Division by zero.');
  });

  test('`withSpan()` gives a span to an error which has none', () => {
    const span  = { path: 'p', start: 3, length: 4 };
    const cause = FlanRuntimeError.unsupportedGetter('length', 'Int');
    const error = FlanRuntimeError.withSpan(cause, span);

    expect(error.message).toBe('p@3+4: Cannot get `.length` of a value of class `Int`.');
    expect(error.catalogMessage).toBe(cause.message);
    expect(error.span).toStrictEqual(span);
    expect(error.cause).toBe(cause);
  });

  test('`withSpan()` keeps an error which has a span, or gets none', () => {
    const span  = { path: 'p', start: 3, length: 4 };
    const inner = FlanRuntimeError.withSpan(
      FlanRuntimeError.divisionByZero(), span);
    const plain = FlanRuntimeError.divisionByZero();

    expect(FlanRuntimeError.withSpan(inner, { path: 'p', start: 0, length: 9 }))
      .toBe(inner);
    expect(FlanRuntimeError.withSpan(plain, null)).toBe(plain);
    expect(plain.span).toBe(null);
    expect(plain.catalogMessage).toBe(plain.message);
  });

  test('`withSpan()` gives a syntax error its call\'s span', () => {
    const span  = { path: 'p', start: 3, length: 4 };
    const error = FlanSyntaxError.expected('a value', { line: 1, column: 2 });

    expect(FlanRuntimeError.withSpan(error, span)).toBe(error);
    expect(error.callSpan).toBe(span);
  });

  test('`withSpan()` keeps an error marked `unlocated()`, and only one with no span', () => {
    const span    = { path: 'p', start: 3, length: 4 };
    const settled = FlanRuntimeError.divisionByZero();
    const located = FlanRuntimeError.withSpan(
      FlanRuntimeError.divisionByZero(), span);

    FlanRuntimeError.unlocated(settled);
    FlanRuntimeError.unlocated(located);

    expect(FlanRuntimeError.withSpan(settled, span)).toBe(settled);
    expect(settled.span).toBe(null);
    expect(FlanRuntimeError.withSpan(located, null)).toBe(located);
    expect(located.span).toStrictEqual(span);

    // A wrapper of a located error still takes no other span.
    expect(FlanRuntimeError.withSpan(located, { path: 'p', start: 0 }))
      .toBe(located);
  });

  test('a message gives as much of a span\'s location as there is', () => {
    const cause     = FlanRuntimeError.divisionByZero();
    const messageOf = (/** @type {*} */ span) =>
      FlanRuntimeError.withSpan(cause, span).message;

    expect(messageOf({ start: 3 })).toBe(`@3: ${cause.message}`);
    expect(messageOf({ start: 3, length: 2 })).toBe(`@3+2: ${cause.message}`);
    expect(messageOf({ path: 'p', start: 3, length: 0 }))
      .toBe(`p@3: ${cause.message}`);
    expect(messageOf({ path: 'p', start: 3, length: 2 }))
      .toBe(`p@3+2: ${cause.message}`);
    expect(messageOf({ path: 'p' })).toBe(`p: ${cause.message}`);
  });

  test('`partWrongClass()` names the part, capitalized', () => {
    expect(FlanRuntimeError.partWrongClass('hole count', 'Int', 'String').message)
      .toBe('Hole count must be an `Int`; got a value of class `String`.');
  });

  test('`partWrongClass()` names each class a part may be of', () => {
    expect(FlanRuntimeError.partWrongClass('record key', ['Symbol', 'String'], 'Int').message)
      .toBe('Record key must be a `Symbol` or a `String`; got a value of class `Int`.');
  });

  test('`recordKeyWrongClass()` names both key classes', () => {
    expect(FlanRuntimeError.recordKeyWrongClass('Int').message)
      .toBe('Record key must be a `Symbol` or a `String`; got a value of class `Int`.');
  });

  test('`ioFailed()` gives the operation, what it was on, and the host\'s code, or none', () => {
    /** @type {(operation: string, code?: ?string, what?: object) => string} */
    const messageOf = (operation, code, what) =>
      FlanRuntimeError.ioFailed(operation, code, what).message;

    expect([
      messageOf('open', 'ENOENT', { path: 'x' }),
      messageOf('open'),
      messageOf('stat', 'EACCES', { path: 'x' }),
      messageOf('stat', null),
      messageOf('read', 'EIO', { path: 'x' }),
      messageOf('read', 'EIO'),
      messageOf('write', 'ENOSPC', { objectName: 'stdout' }),
      messageOf('write', null, { objectName: 'stdout' })
    ]).toStrictEqual([
      'Cannot open file: ENOENT.', 'Cannot open file.',
      'Cannot get file status: EACCES.', 'Cannot get file status.',
      'Cannot read from `x`: EIO.', 'Cannot read: EIO.',
      'Cannot write to `stdout`: ENOSPC.', 'Cannot write to `stdout`.'
    ]);
  });

  test('`ioFailureOf()` gives a host\'s error as `IoFailed`, with its `code` if that is one', () => {
    for (const [thrown, code] of [
      [hostError('EIO'), 'EIO'], [new Error('EIO'), null], ['EIO', null],
      [null, null], [{ code: 5 }, null], [{ code: '' }, null]
    ]) {
      expect(FlanRuntimeError.ioFailureOf('read', thrown, { path: 'x' }).problem)
        .toStrictEqual({
          name:  'IoFailed',
          facts: { operation: 'read', code, path: 'x', objectName: null }
        });
    }
  });

  test('`ioFailureOf()` gives an `IoFailed` which has no name what the operation was on', () => {
    const unnamed = FlanRuntimeError.ioFailed('open', 'EACCES');
    const named   = FlanRuntimeError.ioFailureOf('open', unnamed, { path: 'x' });

    expect(named.problem.facts.path).toBe('x');

    // One of something else is as it was.
    expect(FlanRuntimeError.ioFailureOf('read', unnamed, { path: 'x' }))
      .toBe(unnamed);
    expect(FlanRuntimeError.ioFailureOf('open', named, { path: 'y' }))
      .toBe(named);
  });

  test('`ioFailureOf()` gives any other `FlanError`, or the engine\'s own error, as it is', () => {
    for (const thrown of [
      FlanRuntimeError.streamClosed('x', true),
      new RangeError('Maximum call stack size exceeded')
    ]) {
      expect(FlanRuntimeError.ioFailureOf('read', thrown, { path: 'x' }))
        .toBe(thrown);
    }
  });

  test('the message of `methodArgRange()` gives the argument\'s position, and the range', () => {
    const error = FlanRuntimeError.methodArgRange('break', 1, 0n, 255n, 256n);

    expect(error.message)
      .toBe('Argument 1 of `.break()` must be from 0 to 255; got `256`.');
  });

  test.each([
    ['break return', 'Cannot return: its function call has finished.'],
    ['break break', 'Cannot `break`: its loop has finished.'],
    ['break continue', 'Cannot `continue`: its loop has finished.'],
    ['break k', 'Cannot `break`: its block has finished.'],
    ['exit', 'Cannot exit: the program has finished.'],
    [null, 'Cannot `break`: its block has finished.']
  ])('`breakerFinished(%p)` words by the breaker\'s name', (name, message) => {
    expect(FlanRuntimeError.breakerFinished(name).message).toBe(message);
  });

  test('the runtime gives the error the span of where it arose', () => {
    let caught = null;

    try {
      prepare('value[1]')
        .evaluate(coreVat.globalEnvironment.with('value', new FabricInt(1n)));
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FlanRuntimeError);
    expect(caught.cause).toBeInstanceOf(FlanRuntimeError);
    // The call's span is all its text, `value[1]`.
    expect(caught.message).toBe('p@0+8: Cannot index a value of class `Int`.');
  });
});

describe('the engine\'s failure', () => {
  /**
   * Gets the error a stack overflow raises on this engine.
   *
   * @returns {*} The error.
   */
  const overflow = () => {
    const recur = (n) => recur(n + 1) + 1;

    try {
      recur(0);
    } catch (e) {
      return e;
    }

    throw new Error('The stack did not overflow.');
  };

  /**
   * Makes an error of a given name, as an engine raises one.
   *
   * @param {string} name The name.
   * @param {string} message The message.
   * @returns {Error} The error.
   */
  const engineError = (name, message) => {
    const result = new Error(message);

    result.name = name;
    return result;
  };

  test.each([
    ['a stack overflow', overflow, true],
    ['`too much recursion`',
      () => engineError('InternalError', 'too much recursion'), true],
    ['a `RangeError` with a host\'s code',
      () => Object.assign(new RangeError('x'), { code: 'ERR_X' }), false],
    ['a host\'s error', () => new Error('x'), false],
    ['`null`', () => null, false]
  ])('`isEngineError()` of %s is right', (label_unused, make, expected) => {
    expect(FlanRuntimeError.isEngineError(make())).toBe(expected);
  });

  test('is the kind `stackOverflow` for a stack overflow, with no text of the engine\'s', () => {
    const error = FlanRuntimeError.engineFailure(overflow());

    expect(error.problem).toEqual(
      { name: 'EngineFailure', facts: { kind: 'stackOverflow' } });
    expect(error.message).toBe('The engine failed: the stack overflowed.');
  });

  test.each([
    ['RangeError', 'Maximum call stack size exceeded'],
    ['RangeError', 'Maximum call stack size exceeded.'],
    ['InternalError', 'too much recursion']
  ])('takes %s `%s` for a stack overflow', (name, message) => {
    expect(FlanRuntimeError.engineFailure(engineError(name, message))
      .problem?.facts.kind).toBe('stackOverflow');
  });

  test('is the kind `other` for any other failure, with the engine\'s text', () => {
    const error = FlanRuntimeError.engineFailure(
      engineError('RangeError', 'Invalid array length'));

    expect(error.problem?.facts).toEqual(
      { kind: 'other', message: 'RangeError: Invalid array length' });
    expect(error.message)
      .toBe('The engine failed: RangeError: Invalid array length.');
    expect(FlanRuntimeError.engineFailure('oops').message)
      .toBe('The engine failed: oops.');
  });
});
