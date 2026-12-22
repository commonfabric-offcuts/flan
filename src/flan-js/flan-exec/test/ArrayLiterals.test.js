import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FlanRuntimeError } from '@this/error';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { withSpanText } from 'flan-tester/unit/spanText.js';

import { Environment } from '#p/Environment';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Parses the text of an expression, from a source named `test`, and prepares
 * it for evaluation; a runtime error from it says, in its message, what text
 * its span covers (see `withSpanText()`).
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression, as `withSpanText()` wraps it.
 */
const prepare = (text) => withSpanText(text,
  coreVat.prepareExpression(FlanParser.parseExpression(text, 'test')));

/**
 * Makes an environment binding the given names to the values the given FVAL1
 * texts denote, over a vat's standard global environment.
 *
 * @param {object} [bindings] Map from name to FVAL1 text.
 * @returns {Environment} The environment.
 */
const envOf = (bindings = {}) => {
  let env = new Vat(ImportSources.CORE).globalEnvironment;

  for (const [name, text] of Object.entries(bindings)) {
    env = env.with(name, Fval1Parser.parseOne(text));
  }

  return env;
};

/**
 * Evaluates an expression and writes the result as compact FVAL1.
 *
 * @param {string} text The expression.
 * @param {object} [bindings] Map from name to FVAL1 text.
 * @returns {string} The result.
 */
const run = (text, bindings = {}) =>
  Fval1Stringifier.stringify(
    prepare(text).evaluate(envOf(bindings)), Fval1Stringifier.COMPACT);

describe('array literals with expressions in them', () => {
  const bindings = { x: '[1, hole, 2]', n: '2', z: '0', s: '"s"', r: '{}' };

  test.each`
    text                                  | expected
    ${'[(n)]'}                            | ${'[2]'}
    ${'[(n), n]'}                         | ${'[2,2]'}
    ${'[1, (n), hole * 2, 3]'}            | ${'[1,2,hole*2,3]'}
    ${'[hole * (n)]'}                     | ${'[hole*2]'}
    ${'[hole * (z)]'}                     | ${'[]'}
    ${'[1, hole * (z), 2]'}               | ${'[1,2]'}
    ${'[hole, hole * (n), hole]'}         | ${'[hole*4]'}
    ${'[...x]'}                           | ${'[1,hole,2]'}
    ${'[...x, (n), ...x]'}                | ${'[1,hole,2,2,1,hole,2]'}
    ${'[(n), ...[], (n)]'}                | ${'[2,2]'}
    ${'[[(n)], [...x]]'}                  | ${'[[2],[1,hole,2]]'}
    ${'[...s]'}                           | ${'["s"]'}
    ${'[1, ...s, ...r]'}                  | ${'[1,"s"]'}
  `('$text evaluates to $expected', ({ text, expected }) => {
    expect(run(text, bindings)).toBe(expected);
  });

  test('`[...x]` is `x` itself, with nothing copied', () => {
    const env = envOf(bindings);

    expect(prepare('[...x]').evaluate(env)).toBe(env.lookup('x'));
    expect(prepare('[...x, ...[]]').evaluate(env)).toBe(env.lookup('x'));
  });

  test.each`
    text                         | message
    ${'[...n]'}                  | ${'`n`: Cannot convert a value of class `Int` to class `Array`.'}
    ${'[1, ...n]'}               | ${'`n`: Cannot convert a value of class `Int` to class `Array`.'}
    ${'[(n), ...x, ...n]'}       | ${'`n`: Cannot convert a value of class `Int` to class `Array`.'}
    ${'[hole * (s)]'}            | ${'`s`: Argument 1 of `.emptyArray()` must be an `Int`; got a value of class `String`.'}
    ${'[1, hole * ([-1][0])]'}   | ${'`[-1][0]`: Argument 1 of `.emptyArray()` must not be negative; got `-1`.'}
  `('$text fails with: $message', ({ text, message }) => {
    expect(() => run(text, bindings)).toThrow(FlanRuntimeError);
    expect(() => run(text, bindings)).toThrow(message);
  });

  test('a hole count is evaluated as written', () => {
    expect(run('[1, hole * ([n][0])]', bindings)).toBe('[1,hole*2]');
  });
});

describe('errors about a method argument', () => {
  test('say which argument they are about', () => {
    const error = FlanRuntimeError.methodArgClass(
      'concat', 2, 'Array', 'Int');

    expect(error.arg).toStrictEqual({ method: 'concat', index: 2 });
    expect(Object.isFrozen(error.arg)).toBe(true);
    expect(FlanRuntimeError.divisionByZero().arg).toBe(null);
  });

  test('are located at the argument, inside any parentheses', () => {
    expect(() => run('[1].concat([2], (3))'))
      .toThrow('`3`: Argument 2 of `.concat()` must be an `Array`; got a value of class `Int`.');
    expect(() => run('[1].hash(("x"))'))
      .toThrow('`"x"`: Argument 1 of `.hash()` must be a `Symbol`; got a value of class `String`.');
  });

  test('with a spread among the arguments, are located at the argument, or at the spread\'s operand', () => {
    // The call's message is made as it runs, its arguments one expression,
    // of which each argument or spread is a piece.
    expect(() => run('[1].concat([2], ...[[3], 4])'))
      .toThrow('`[[3], 4]`: Argument 3 of `.concat()` must be an `Array`; got a value of class `Int`.');
    expect(() => run('[1].concat(...[[2]], 5)'))
      .toThrow('`5`: Argument 2 of `.concat()` must be an `Array`; got a value of class `Int`.');
    expect(() => run('[1].concat(...[5])'))
      .toThrow('`[5]`: Argument 1 of `.concat()` must be an `Array`; got a value of class `Int`.');
  });

  test('from another method are not this call\'s argument\'s', () => {
    // The inner call's error has its span already, which no outer call
    // replaces.
    expect(() => run('[1].concat([2].concat(3))'))
      .toThrow('`3`: Argument 1 of `.concat()` must be an `Array`; got a value of class `Int`.');
  });
});
