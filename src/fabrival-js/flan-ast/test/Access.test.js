import { FabricArray, FabricInt } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { FreeVariables } from '@this/flan-ast';
import { Environment, FlanRuntime, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Access } from '#x/Access';
import { Literal } from '#x/Literal';
import { Part } from '#x/Part';
import { Spread } from '#x/Spread';

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof FlanRuntime.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  FlanRuntime.prepareExpression(FlanParser.parseExpression(text));

/**
 * Evaluates the text of an expression.
 *
 * @param {string} text The text.
 * @param {Environment} [env] The environment; by default, a vat's standard
 *   global environment.
 * @returns {*} The result.
 */
const evaluate = (text, env = new Vat().globalEnvironment) =>
  prepare(text)
    .evaluate(env);

describe('Access', () => {
  test('a bracket form holds its key as its one argument and throws an argument error for `.name`', () => {
    const access = Access.bracket('[5]', Literal.of(new FabricInt(5n)));

    expect(access.kind).toBe('access');
    expect(access.form).toBe('bracket');
    expect(access.text).toBe('[5]');
    expect(/** @type {Literal} */ (access.key).value.value).toBe(5n);
    expect(access.args).toStrictEqual([access.key]);
    expect(access.argsAreLiterals).toBe(true);
    expect(FreeVariables.of(access)).toStrictEqual([]);
    expect(() => access.name).toThrow(FabrivalArgumentError);
    expect(access.methodName).toBe(Access.BRACKET_METHOD);
    expect(access.methodName).toBe('op []');
    expect(Object.isFrozen(access)).toBe(true);
  });

  test('a bracket form may hold a part as its key', () => {
    const key  = Part.of('bracketKey', 'k', FlanParser.parseExpression('k'));
    const access = Access.bracket('[k]', key);

    expect(access.key).toBe(key);
    expect(access.argsAreLiterals).toBe(false);
    expect(FreeVariables.of(access)).toStrictEqual(['k']);
  });

  test('a getter call holds its name and throws an argument error for `.key` and `.args`', () => {
    const access = Access.getter('.length', 'length');

    expect(access.form).toBe('getter');
    expect(access.name).toBe('length');
    expect(FreeVariables.of(access)).toStrictEqual([]);
    expect(() => access.key).toThrow(FabrivalArgumentError);
    expect(() => access.args).toThrow(FabrivalArgumentError);
  });

  test('a getter call calls the method `get <name>` with no arguments', () => {
    const access = Access.getter('.length', 'length');

    expect(Access.GETTER_PREFIX).toBe('get ');
    expect(access.methodName).toBe('get length');
    expect(access.argsAreLiterals).toBe(true);
    expect(Access.getter('."get x"', 'get x').methodName).toBe('get get x');
  });

  test('throws an argument error for mismatched parts', () => {
    const one = Literal.of(new FabricInt(1n));

    expect(() => new Access('bracket', '[1]', null, null))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('bracket', '[1]', null, []))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('bracket', '[1]', null, [one, one]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('bracket', '[1]', 'x', [one]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('getter', '.x', 'x', [one]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('call', '()', 'op ()', []))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('method', '.f()', null, []))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('other', '', null, null))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a number for a string, on purpose
    expect(() => Access.getter(5, 'x')).toThrow(FabrivalArgumentError);
  });
});

describe('Access.call()', () => {
  test('a call holds its arguments and calls the method `op ()`', () => {
    const one  = Literal.of(new FabricInt(1n));
    const part = Part.of('callArgument', 'k', FlanParser.parseExpression('k'));
    const access = Access.call('(1, k)', [one, part]);

    expect(access.form).toBe('call');
    expect(access.text).toBe('(1, k)');
    expect(() => access.name).toThrow(FabrivalArgumentError);
    expect(access.methodName).toBe(Access.CALL_METHOD);
    expect(access.methodName).toBe('op ()');
    expect(access.args).toStrictEqual([one, part]);
    expect(access.argsAreLiterals).toBe(false);
    expect(access.hasSpread).toBe(false);
    expect(FreeVariables.of(access)).toStrictEqual(['k']);
    expect(() => access.key).toThrow(FabrivalArgumentError);
    expect(Object.isFrozen(access)).toBe(true);
  });

  test('a call may have no arguments, or a spread among them', () => {
    const spread = Spread.of('argument', '...a', FlanParser.parseExpression('a'));

    expect(Access.call('()', []).args).toStrictEqual([]);
    expect(Access.call('()', []).argsAreLiterals).toBe(true);
    expect(Access.call('(...a)', [spread]).hasSpread).toBe(true);
  });

  test('the constructor takes no name for a call, and needs its arguments', () => {
    expect(() => new Access('call', '()', 'f', [])).toThrow(FabrivalArgumentError);
    expect(() => new Access('call', '()', null, null)).toThrow(FabrivalArgumentError);
  });
});

describe('Access.method()', () => {
  test('holds its name and frozen arguments and throws an argument error for `.key`', () => {
    const args = [
      Literal.of(new FabricInt(1n)), Literal.of(new FabricInt(2n))
    ];
    const access = Access.method('.f(1, 2)', 'f', args);

    expect(access.form).toBe('method');
    expect(access.name).toBe('f');
    expect(access.methodName).toBe('f');
    expect(Access.method('."op ()"()', 'op ()', []).methodName).toBe('op ()');
    expect(access.args).toHaveLength(2);
    expect(Object.isFrozen(access.args)).toBe(true);
    expect(access.args).not.toBe(args);
    expect(access.argsAreLiterals).toBe(true);
    expect(() => access.key).toThrow(FabrivalArgumentError);
  });

  test('a bracket form\'s key is not a spread', () => {
    const spread = Spread.of('argument', '...a', FlanParser.parseExpression('a'));

    // @ts-expect-error: a `Spread` for a key, on purpose
    expect(() => Access.bracket('[...a]', spread))
      .toThrow(FabrivalArgumentError);
  });

  test('lists the free variables of its arguments, each once', () => {
    const part = (text) =>
      Part.of('methodArgument', text, FlanParser.parseExpression(text));
    const access = Access.method('.f(a, 1, b.g(a))', 'f',
      [part('a'), Literal.of(new FabricInt(1n)), part('b.g(a)')]);

    expect(access.argsAreLiterals).toBe(false);
    expect(FreeVariables.of(access)).toStrictEqual(['a', 'b']);
    expect(Object.isFrozen(FreeVariables.of(access))).toBe(true);
  });

  test('throws an argument error for non-node arguments and mismatched parts', () => {
    const notValues = [1n];

    // @ts-expect-error: bigints for arguments, on purpose
    expect(() => Access.method('.f(1)', 'f', notValues))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a value, not a `Literal`, for an argument, on purpose
    expect(() => Access.method('.f(1)', 'f', [new FabricInt(1n)]))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for the arguments, on purpose
    expect(() => Access.method('.f()', 'f', null)).toThrow(FabrivalArgumentError);
    expect(() => new Access('getter', '.f', 'f', []))
      .toThrow(FabrivalArgumentError);
  });
});

describe('an access, evaluated', () => {
  test('a bracket form calls its receiver\'s member `_model_op []`', () => {
    expect(evaluate('[5, 6][1]').value).toBe(6n);
    expect(() => evaluate('(1)[0]'))
      .toThrow('Cannot index a value of type `int`.');
  });

  test('a getter call calls its receiver\'s member `_model_get <name>`', () => {
    expect(evaluate('[1, 2, 3].length').value).toBe(3n);
    expect(() => evaluate('(1)."get x"'))
      .toThrow('Cannot get `."get x"` of a value of type `int`.');
  });

  test('a method call calls its receiver\'s member `_model_` and its name', () => {
    expect(evaluate('(1)."op :==:"(1)').value).toBe(true);
    expect(() => evaluate('(1).f()'))
      .toThrow('Cannot call `.f()` on a value of type `int`.');
  });

  test('a call calls its receiver\'s member `_model_op ()`, which checks its own count', () => {
    expect(evaluate('iota.iota.sequence').value).toBe(-1n);
    expect(evaluate('iota."op ()"()').typeName).toBe('iota');
    expect(() => evaluate('(1)()'))
      .toThrow('Cannot call a value of type `int`.');
    // Any count reaches the function, whose own check reports it.
    expect(() => evaluate('iota(1)'))
      .toThrow('Function `iota` takes 0 arguments; got 1.');
  });

  test('checks a method\'s argument count against its arity', () => {
    expect(() => evaluate('(1)."op :==:"()'))
      .toThrow('Method `."op :==:"()` takes 1 argument; got 0.');
    expect(() => evaluate('(1)."op :==:"(1, 2)'))
      .toThrow('Method `."op :==:"()` takes 1 argument; got 2.');
  });

  test('evaluates its arguments in the environment, values as they are', () => {
    const env = Environment.EMPTY.with('a', new FabricInt(2n));

    expect(evaluate('[1, 2, 3][a]', env).value).toBe(3n);
    expect(evaluate('(2)."op :==:"(a)', env).value).toBe(true);
  });

  test('places a spread\'s elements among the arguments, counting them first', () => {
    const env = new Vat().globalEnvironment
      .with('a', /** @type {FabricArray} */ (evaluate('[2, 3]')));

    expect(evaluate('#ident("op :==:")(...a)', env).value).toBe(false);
    expect(evaluate('(1)."op :==:"(...[1])').value).toBe(true);
    expect(() => evaluate('(1)."op :==:"(1, ...a)', env))
      .toThrow('Method `."op :==:"()` takes 1 argument; got 3.');
  });
});
